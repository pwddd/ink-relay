import { hasExtras, allFiles } from './preferences'
import { promises as fs, constants } from 'node:fs'
import { join, relative, isAbsolute, sep, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Dav, hash, limit } from './dav'
import type { Keys } from './privacy'
import type { Config } from './main'

export type Channel = 'webdav' | 'folder' | 's3'
export type ResponseData = {
  status: number
  data: Buffer
  tag?: string
  date?: string
}
const response = (
  status: number,
  data: Buffer = Buffer.alloc(0),
): ResponseData => ({ status, data, tag: '"' + hash(data) + '"' })
const exists = (e: unknown, code: string) =>
  (e as NodeJS.ErrnoException).code === code
export const related = (a: string, b: string) => {
  function contains(x: string, y: string) {
    const rel = relative(
      x.toLowerCase().normalize(),
      y.toLowerCase().normalize(),
    )
    return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
  }
  return contains(a, b) || contains(b, a)
}
// Only read-only lookups can be issued twice. A late response has no
// continuation that could create, release, or write through a lock.
export async function metadata<T>(lookup: () => Promise<T>, delay = 1200) {
  let retry: ReturnType<typeof setTimeout> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      lookup(),
      new Promise<T>((resolve, reject) => {
        retry = setTimeout(() => {
          Promise.resolve().then(lookup).then(resolve, reject)
        }, delay)
        deadline = setTimeout(
          () => reject(Error('读取同步目录超时，请检查存储连接')),
          delay * 5,
        )
      }),
    ])
  } finally {
    clearTimeout(retry)
    clearTimeout(deadline)
  }
}
// A shared directory must provide exclusive mkdir and atomic same-volume rename.
class Folder {
  private root = ''
  private noLinks = false
  private dev = 0
  private ino = 0
  constructor(
    private base: string,
    private vault: string,
    private suffix = '',
  ) {}
  private async check() {
    if (!this.root) {
      if (!isAbsolute(this.base)) throw Error('请选择知识库之外的绝对路径')
      const dir = await metadata(() => fs.realpath(resolve(this.base)))
      if (related(dir, await metadata(() => fs.realpath(this.vault))))
        throw Error('同步目录与知识库不能互相包含')
      const root = join(dir, 'ink-relay-v2' + this.suffix)
      await fs.mkdir(root, { mode: 0o700 }).catch((e) => {
        if (!exists(e, 'EEXIST')) throw e
      })
      const st = await metadata(() => fs.lstat(root))
      if (
        !st.isDirectory() ||
        (await metadata(() => fs.realpath(root))) !== root
      )
        throw Error('同步目录不能是软链接')
      this.dev = st.dev
      this.ino = st.ino
      this.root = root
    }
    const st = await metadata(() => fs.lstat(this.root))
    if (
      !st.isDirectory() ||
      st.dev !== this.dev ||
      st.ino !== this.ino ||
      (await metadata(() => fs.realpath(this.root))) !== this.root
    )
      throw Error('同步目录已变化')
  }
  async request(
    method: string,
    name: string,
    h: Record<string, string>,
    body?: Buffer,
  ): Promise<ResponseData> {
    await this.check()
    if (!name) return response(405)
    if (
      !/^(index\.json|[a-f0-9]{64}|parts-[a-f0-9]{64}\.json|publish\.lock\/(?:owner\.json)?|probe-[a-f0-9-]{36}\/?)$/.test(
        name,
      )
    )
      throw Error('非法对象名')
    const path = join(this.root, name)
    if (name.startsWith('publish.lock/') && method !== 'MKCOL') {
      const lock = join(this.root, 'publish.lock')
      try {
        if (
          !(await metadata(() => fs.lstat(lock))).isDirectory() ||
          (await metadata(() => fs.realpath(lock))) !== lock
        )
          throw Error('异常提交目录')
      } catch (e) {
        if (method === 'GET' && exists(e, 'ENOENT')) return response(404)
        throw e
      }
      if (method === 'DELETE' && name === 'publish.lock/')
        await fs.unlink(join(lock, 'owner.json')).catch((e) => {
          if (!exists(e, 'ENOENT')) throw e
        })
    }
    if (method === 'MKCOL') {
      try {
        await fs.mkdir(path)
        return response(201)
      } catch (e) {
        if (exists(e, 'EEXIST')) return response(405)
        throw e
      }
    }
    if (method === 'DELETE') {
      if (name.endsWith('/')) await fs.rmdir(path)
      else if (name.startsWith('probe-')) await fs.unlink(path)
      else throw Error('禁止移除历史')
      return response(204)
    }
    const marker = join(this.root, '.creating-' + hash(name))
    const get = async () => {
      try {
        const st = await metadata(() => fs.lstat(path))
        if (!st.isFile() || st.size > limit + 64 || st.nlink !== 1)
          throw Error('同步对象异常')
        const data = await fs.readFile(path, {
          flag: constants.O_RDONLY | constants.O_NOFOLLOW,
        })
        if (this.noLinks) {
          const active = await fs.lstat(marker).then(
            () => true,
            (e) => {
              if (exists(e, 'ENOENT')) return false
              throw e
            },
          )
          if (active || data.length !== st.size)
            throw Error('同步对象正在写入，稍后重新比较')
        }
        return response(200, data)
      } catch (e) {
        if (exists(e, 'ENOENT')) return response(404)
        throw e
      }
    }
    if (method === 'GET') {
      const r = await get()
      return r.status === 200 && r.tag === h['If-None-Match']
        ? response(304)
        : r
    }
    if (method !== 'PUT' || !body) throw Error('不支持的请求')
    const create = h['If-None-Match'] === '*'
    if (!create) {
      const old = await get()
      if (old.status !== 200 || !h['If-Match'] || old.tag !== h['If-Match'])
        return response(412)
    }
    const temp = join(this.root, '.tmp-' + randomUUID())
    const file = await fs.open(temp, 'wx', 0o600)
    try {
      try {
        await file.writeFile(body)
        await file.sync()
      } finally {
        await file.close()
      }
      if (create) {
        if (!this.noLinks)
          try {
            await fs.link(temp, path)
          } catch (e) {
            if (!exists(e, 'ENOTSUP') && !exists(e, 'EOPNOTSUPP')) throw e
            this.noLinks = true
          }
        if (this.noLinks) {
          // Some SMB shares have no hard links. Keep an exclusive claim
          // throughout the copy. COPYFILE_EXCL refuses existing targets,
          // including a writer that does not participate in our claim.
          try {
            await fs.mkdir(marker, { mode: 0o700 })
          } catch (e) {
            if (exists(e, 'EEXIST'))
              throw Error('同步对象正在写入，稍后重新比较')
            throw e
          }
          try {
            await fs.copyFile(temp, path, constants.COPYFILE_EXCL)
            const bytes = await fs.readFile(path, {
              flag: constants.O_RDONLY | constants.O_NOFOLLOW,
            })
            if (!body.equals(bytes)) throw Error('同步对象校验失败')
          } finally {
            await fs.rmdir(marker)
          }
        }
      } else await fs.rename(temp, path)
      return response(create ? 201 : 200)
    } catch (e) {
      if (exists(e, 'EEXIST')) return response(412)
      throw e
    } finally {
      await fs.unlink(temp).catch(() => {})
    }
  }
}
const suffix = (c: Config) =>
  c.deviceGroup?.trim()
    ? '-' + hash(c.deviceGroup.trim().normalize()).slice(0, 24)
    : ''
export const identity = (c: Config) =>
  JSON.stringify(
    c.channel === 'webdav'
      ? [c.url, c.user]
      : c.channel === 'folder'
        ? ['folder', resolve(c.url)]
        : ['s3', c.url, c.user, c.region],
  ) + suffix(c)
export function connect(
  c: Config,
  password: string,
  vault: string,
  keys: Keys = {},
) {
  if (
    c.advancedFiles?.some((f) => /^plugins\/.+\/data.json$/.test(f)) &&
    !c.encrypted
  )
    throw Error('插件数据需要先开启加密')
  const backend = backendFor(c, password, vault).configure(
    !!c.encrypted,
    keys.recovery ?? '',
    keys.session,
  )
  backend.group(suffix(c))
  if (c.lanPath) {
    const env = backend.envelope
    if (!env || !isAbsolute(c.lanPath))
      throw Error('局域网缓存需要加密和绝对路径')
    const cache = new Folder(c.lanPath, vault, '-cache' + suffix(c))
    let pending = 0,
      offline = 0
    backend.lan = {
      async part(id) {
        if (Date.now() < offline) return
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          const result = await Promise.race([
            cache.request('GET', env.name(id), {}),
            new Promise<undefined>((resolve) => {
              timer = setTimeout(() => resolve(undefined), 1000)
            }),
          ])
          if (!result) {
            offline = Date.now() + 60000
            return
          }
          if (result.status === 200) return env.open(id, result.data)
        } catch {
          offline = Date.now() + 60000
        } finally {
          clearTimeout(timer)
        }
      },
      async storePart(id, b) {
        if (pending >= 3 || Date.now() < offline || b.length < 65536) return
        pending++
        try {
          await cache.request(
            'PUT',
            env.name(id),
            { 'If-None-Match': '*' },
            env.seal(id, b),
          )
        } finally {
          pending--
        }
      },
    }
  }
  backend.policy = hash(
    JSON.stringify([
      !!c.smart,
      !!c.notesOnly,
      c.maxMB ?? 64,
      (c.exclude || '')
        .split('\n')
        .map((v) => v.trim())
        .filter(Boolean)
        .sort(),
      !!c.directoryLockMode,
      c.delayHours ?? 24,
      ...(hasExtras(c)
        ? [
            {
              hiddenFiles: c.hiddenFiles === true,
              preferenceFiles: allFiles(c),
            },
          ]
        : []),
      ...((c.include || '').trim()
        ? [
            (c.include || '')
              .split('\n')
              .map((v) => v.trim())
              .filter(Boolean)
              .sort(),
          ]
        : []),
    ]),
  )
  return backend
}
function backendFor(c: Config, password: string, vault: string) {
  if (!c.url || !['webdav', 'folder', 's3'].includes(c.channel))
    throw Error('请填写地址')
  if (c.channel === 'folder')
    return new Dav('https://unused.invalid/', '', '', 60000, false, true, '', {
      folder: new Folder(c.url, vault, suffix(c)),
    })
  if (!password || !c.user) throw Error('请填写地址、账号和密码')
  if (c.channel === 's3') {
    const u = new URL(c.url)
    if (!/^[-a-z0-9]+$/.test(c.region)) throw Error('S3 区域无效')
    if (
      c.virtualHost
        ? !/^\/(?:[\w.-]+\/)*[\w.-]*$/.test(u.pathname)
        : !/^\/[a-z0-9][a-z0-9.-]{1,61}[a-z0-9-](\/[\w.-]+)*\/?$/.test(
            u.pathname,
          )
    )
      throw Error('请填写地址并包含 S3 存储桶、区域和可选的英文目录')
  }
  return new Dav(
    c.url,
    c.user,
    password,
    c.timeout * 1000,
    c.channel === 'webdav' && c.directoryLockMode,
    true,
    c.httpGrant,
    c.channel === 's3' ? { region: c.region } : undefined,
  )
}
export type Transport = {
  folder?: Pick<Folder, 'request'>
  region?: string
  mobile?: boolean
}
