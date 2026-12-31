import {
  discover,
  hasExtras,
  localPath,
  validPreference,
  type OptionalScope,
  type ExtraFile,
} from './optional'
import { preference } from './dav'
import { scopeMatcher } from './health'
import { plainNote } from './safety'
import { setTimeout as expire } from 'node:timers'
import type { App, FileSystemAdapter, MarkdownView } from 'obsidian'
import { promises as fs, constants } from 'node:fs'
import { join, dirname, basename, extname } from 'node:path'
import { partSize } from './journal'
import type { Archive } from './history'
import { randomUUID, createHash } from 'node:crypto'
import { copies, hash, limit, syncPath as safe, key } from './dav'
import { Local, State } from './engine'

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'
async function atomic(path: string, data: Buffer, exclusive: boolean) {
  const temp = join(dirname(path), '.sync-' + randomUUID())
  const file = await fs.open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(data)
      await file.sync()
    } finally {
      await file.close()
    }
    if (exclusive) await fs.link(temp, path)
    else await fs.rename(temp, path)
  } finally {
    await fs.unlink(temp).catch(() => {})
  }
}
export class Disk implements Local {
  // Obsidian emits editor-change when it reloads a file we just replaced.
  // Filter only exact echoes. Any different buffer still activates protection.
  private incoming = new Map<string, { digest: string; until: number }>()
  isEcho(p: string, read: () => string) {
    const entry = this.incoming.get(p)
    if (!entry) return false
    if (entry.until >= Date.now() && hash(read()) === entry.digest) return true
    this.incoming.delete(p)
    return false
  }
  private scope: ReturnType<typeof scopeMatcher>
  private root: string
  private stateFile: string
  constructor(
    private app: App,
    dir: string,
    identity: string,
    private exclusions: string[],
    private active: () => boolean,
    public recent: (p: string) => boolean = () => false,
    private typing: (p: string) => boolean = () => false,
    private maxBytes = limit,
    notesOnly = false,
    includes: string[] = [],
    public lazy = false,
    private options: OptionalScope = {},
  ) {
    this.scope = scopeMatcher(
      app.vault.configDir,
      includes,
      exclusions,
      notesOnly,
      options,
    )
    this.root = (app.vault.adapter as FileSystemAdapter).getBasePath()
    this.stateFile = join(this.root, dir, 'state-' + hash(identity) + '.json')
  }
  private async cacheDir() {
    this.check()
    const dir = join(dirname(this.stateFile), 'parts')
    await fs.mkdir(dir, { recursive: true })
    if (!(await fs.lstat(dir)).isDirectory()) throw Error('缓存目录异常')
    return dir
  }
  async part(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw Error('分块名称异常')
    const path = join(await this.cacheDir(), id)
    try {
      const st = await fs.lstat(path)
      if (!st.isFile() || st.size > 8 * 1024 * 1024) return
      return await fs.readFile(path, {
        flag: constants.O_RDONLY | constants.O_NOFOLLOW,
      })
    } catch (e) {
      if (!missing(e)) throw e
    }
  }
  private cacheRoom = 0
  private trimming?: Promise<void>
  async storePart(id: string, b: Buffer) {
    if (hash(b) !== id) throw Error('分块校验失败')
    await atomic(join(await this.cacheDir(), id), b, false)
    this.cacheRoom -= b.length
    if (this.cacheRoom < 0) {
      if (!this.trimming)
        this.trimming = this.trimParts().finally(() => {
          this.trimming = undefined
        })
      await this.trimming
    }
  }
  private async trimParts() {
    const dir = await this.cacheDir()
    const files = []
    let total = 0
    for (const k of await fs.readdir(dir)) {
      if (!/^[a-f0-9]{64}$/.test(k)) continue
      const path = join(dir, k),
        st = await fs.lstat(path).catch(() => null)
      if (!st?.isFile()) continue
      files.push({ path, at: st.mtimeMs, size: st.size })
      total += st.size
    }
    for (const f of files.sort((a, b) => a.at - b.at)) {
      if (
        total <= 512 * 1048576 &&
        (files.length < 32 || total <= 480 * 1048576)
      )
        break
      await fs.unlink(f.path).catch((e) => {
        if (!missing(e)) throw e
      })
      total -= f.size
    }
    this.cacheRoom = 512 * 1048576 - total
  }
  async cacheSize(clear = false) {
    const dir = await this.cacheDir()
    let size = 0
    for (const k of await fs.readdir(dir)) {
      if (!/^[a-f0-9]{64}$/.test(k)) continue
      const file = join(dir, k),
        st = await fs.lstat(file)
      if (!st.isFile()) continue
      size += st.size
      if (clear) await fs.unlink(file)
    }
    this.cacheRoom = clear ? 512 * 1048576 : 512 * 1048576 - size
    return size
  }
  async exportFile(group: string, p: string, data: Buffer) {
    if (!safe(p) || !safe(group) || !this.allowed(p)) throw Error('路径已排除')
    const path =
      copies +
      '/' +
      group +
      '/' +
      (preference(p) ? '配置副本/' + p.slice(10) : p)
    await atomic(await this.path(path, true, true), data, true)
    return path
  }
  private protectedView(p: string, includeMarkdown: boolean) {
    const ws = this.app.workspace
    let found = false
    ws.iterateAllLeaves((leaf) => {
      if (found) return
      const view = leaf.view as MarkdownView
      // Read-only panes follow the active note even when no editor is open.
      const type = view.getViewType()
      if (['backlink', 'outgoing-link', 'outline', 'localgraph'].includes(type))
        return
      const path = view.file?.path ?? leaf.getViewState().state?.file
      if (
        typeof path === 'string' &&
        key(path) === key(p) &&
        (includeMarkdown ||
          type !== 'markdown' ||
          typeof view.getMode !== 'function')
      )
        found = true
    })
    return found
  }
  async identity(p: string) {
    const st = await fs.lstat(await this.path(p), { bigint: true })
    if (!st.isFile() || st.nlink !== 1n) throw Error('文件身份异常')
    return [st.dev, st.ino, st.birthtimeNs, st.ctimeNs, st.mtimeNs].join('-')
  }
  async release(p: string, b: Buffer, id: string) {
    const dest = await this.moveAside(p, b, id)
    return (await this.app.vault.adapter.trashSystem?.(dest).catch(() => false))
      ? '系统废纸篓'
      : dest
  }
  async recycle(p: string, expected: Buffer, identity?: string) {
    if (!plainNote(p)) throw Error('已保留本机文件，请核对后手动移除')
    await this.archive?.capture(p, expected, true)
    return this.moveAside(p, expected, identity)
  }
  private async moveAside(p: string, expected: Buffer, identity?: string) {
    const src = await this.path(p)
    const group = '回收站-' + randomUUID()
    const dest = copies + '/' + group + '/' + p
    const to = await this.path(dest, true, true)
    if (
      !expected.equals((await this.read(p)) ?? Buffer.alloc(0)) ||
      this.recent(p) ||
      this.typing(p) ||
      this.protectedView(p, true)
    )
      throw Error('编辑中，请关闭该笔记后重试')
    this.check()
    if (identity && identity !== (await this.identity(p)))
      throw Error('回收前文件发生变化，已保留原件')
    this.check()
    await fs.rename(src, to)
    const meta = await fs.lstat(to)
    if (
      !meta.isFile() ||
      meta.nlink !== 1 ||
      meta.size !== expected.length ||
      !expected.equals(
        await fs.readFile(to, {
          flag: constants.O_RDONLY | constants.O_NOFOLLOW,
        }),
      )
    ) {
      if (meta.isFile())
        await fs
          .link(to, src)
          .then(() => fs.unlink(to))
          .catch(() => {})
      throw Error('移动时文件变化，请核对原件和回收站 ' + dest)
    }
    await this.archive?.absent(p)
    return dest
  }
  async load(): Promise<State | undefined> {
    try {
      const s = JSON.parse(await fs.readFile(this.stateFile, 'utf8'))
      if (!s) throw Error('无效同步记录')
      return s
    } catch (e) {
      if (!missing(e)) throw e
    }
  }
  async save(s: State) {
    this.check()
    await atomic(this.stateFile, Buffer.from(JSON.stringify(s)), false)
  }
  private check() {
    if (!this.active()) throw Error('同步已暂停')
  }
  allowed(p: string) {
    return !this.scope(p)
  }
  private extraFiles = new Map<string, ExtraFile>()
  private dirs: import('./optional').DirectoryCache = new Map()
  private lastExtra = 0
  async refreshExtras(dirty?: Set<string>) {
    if (
      !hasExtras(this.options) ||
      (dirty && Date.now() - this.lastExtra < 15000)
    )
      return
    if (!dirty) this.dirs.clear()
    const files = await discover(
      this.root,
      this.app.vault.configDir,
      this.options,
      this.exclusions,
      this.active,
      this.dirs,
    )
    this.check()
    const next = new Map(
      files.filter((f) => this.allowed(f.path)).map((f) => [f.path, f]),
    )
    if (dirty) {
      for (const [p, f] of next)
        if (this.extraFiles.get(p)?.stamp !== f.stamp) dirty.add(p)
      for (const p of this.extraFiles.keys()) if (!next.has(p)) dirty.add(p)
    }
    this.extraFiles = next
    this.lastExtra = Date.now()
  }
  size(path: string) {
    if (this.extraFiles.has(path)) return this.extraFiles.get(path)!.size
    return this.app.vault.getFileByPath(path)?.stat?.size ?? 0
  }
  list() {
    return this.app.vault
      .getFiles()
      .map((f) => f.path)
      .filter((p) => this.allowed(p) && !this.extraFiles.has(p))
      .concat([...this.extraFiles.keys()])
  }
  private async path(p: string, create = false, recovery = false) {
    this.check()
    if (
      !this.allowed(p) &&
      !(
        recovery &&
        p.startsWith(copies + '/') &&
        safe(p.slice(copies.length + 1))
      )
    )
      throw Error('路径已排除')
    if (!recovery) p = localPath(p, this.app.vault.configDir)
    let dir = this.root
    const device = (await fs.stat(dir)).dev
    for (const part of p.split('/').slice(0, -1)) {
      dir = join(dir, part)
      if (create)
        await fs.mkdir(dir).catch((e) => {
          if (e.code !== 'EEXIST') throw e
        })
      const st = await fs.lstat(dir)
      if (!st.isDirectory() || st.dev !== device)
        throw Error('跳过软链接或外部挂载')
    }
    return join(this.root, p)
  }
  archive?: Archive
  async *chunks(p: string) {
    if (preference(p)) throw Error('偏好设置超过 1 MiB')
    const path = await this.path(p)
    const st = await fs.lstat(path)
    if (!st.isFile() || st.nlink !== 1 || st.size > this.maxBytes)
      throw Error('跳过特殊文件、硬链接或大文件')
    const f = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      for (let offset = 0; offset < st.size; offset += partSize) {
        this.check()
        const b = Buffer.allocUnsafe(Math.min(partSize, st.size - offset))
        let done = 0
        while (done < b.length) {
          const n = (await f.read(b, done, b.length - done, offset + done))
            .bytesRead
          if (!n) throw Error('读取时文件变化')
          done += n
        }
        yield b
      }
      const end = await fs.lstat(path)
      if (
        end.ino !== st.ino ||
        end.size !== st.size ||
        end.mtimeMs !== st.mtimeMs ||
        (await f.stat()).ino !== st.ino
      )
        throw Error('读取时文件变化')
    } finally {
      await f.close()
    }
  }
  // Preview-only checkpoint. Never used for upload, restore, audit or local writes.
  private scanned?: Map<
    string,
    { stamp: string; length: number; id: string; at: number }
  >
  private unflushed = 0
  async scan(p: string) {
    const file = this.stateFile + '.scan'
    if (!this.scanned) {
      this.scanned = new Map()
      try {
        const st = await fs.lstat(file)
        if (st.isFile() && st.size <= 4 * 1048576 && st.nlink === 1) {
          const rows = JSON.parse(
            (
              await fs.readFile(file, {
                flag: constants.O_RDONLY | constants.O_NOFOLLOW,
              })
            ).toString(),
          )
          if (Array.isArray(rows)) this.scanned = new Map(rows)
        }
      } catch {
        /* Optional accelerator. Always rebuild on a cache miss. */
      }
    }
    const key = hash(p),
      stamp = await this.identity(p)
    const prev = this.scanned.get(key)
    const age = Date.now() - (prev?.at || 0)
    if (
      prev?.stamp === stamp &&
      age >= 0 &&
      age < 600000 &&
      Number.isSafeInteger(prev.length) &&
      prev.length <= this.maxBytes &&
      /^[a-f0-9]{64}$/.test(prev.id)
    )
      return prev
    const record = { stamp, ...(await this.fingerprint(p)), at: Date.now() }
    if (stamp !== (await this.identity(p))) throw Error('文件发生变化')
    this.scanned.set(key, record)
    if (this.scanned.size > 8192)
      this.scanned.delete(this.scanned.keys().next().value!)
    if (++this.unflushed >= 16) await this.flushScan()
    return record
  }
  async flushScan() {
    if (!this.scanned || !this.unflushed) return
    this.check()
    await atomic(
      this.stateFile + '.scan',
      Buffer.from(JSON.stringify([...this.scanned])),
      false,
    ).catch(() => {})
    this.unflushed = 0
  }
  async fingerprint(p: string) {
    const h = createHash('sha256')
    let length = 0
    for await (const b of this.chunks(p)) {
      length += b.length
      h.update(b)
    }
    return { length, id: h.digest('hex') }
  }
  async receive(
    p: string,
    id: string,
    size: number,
    chunks: AsyncIterable<Buffer>,
    recovery = false,
  ) {
    if (preference(p)) throw Error('偏好设置超过 1 MiB')
    if (size > this.maxBytes) throw Error('跳过大文件')
    const target = await this.path(p, true, recovery),
      tmp = join(dirname(target), '.sync-' + randomUUID())
    const f = await fs.open(tmp, 'wx', 0o600),
      h = createHash('sha256')
    let n = 0
    try {
      try {
        for await (const b of chunks) {
          this.check()
          n += b.length
          if (n > size) throw Error('分块大小异常')
          h.update(b)
          await f.writeFile(b)
        }
        if (n !== size || h.digest('hex') !== id)
          throw Error('远端文件校验失败')
        await f.sync()
      } finally {
        await f.close()
      }
      this.check()
      await fs.link(tmp, target)
    } finally {
      await fs.unlink(tmp).catch(() => {})
    }
    if (!recovery) {
      if ((await this.fingerprint(p)).id !== id)
        throw Error('本地新文件校验失败')
      await this.archive?.captureStream(p, id, size, this.chunks(p))
    }
  }
  async read(p: string) {
    try {
      const path = await this.path(p)
      const st = await fs.lstat(path)
      if (preference(p) && st.size > 1048576) throw Error('偏好设置超过 1 MiB')
      if (!st.isFile() || st.size > this.maxBytes || st.nlink !== 1)
        throw Error('跳过特殊文件、硬链接或大文件')
      const f = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const data = await f.readFile()
        const after = await f.stat()
        if (
          st.ino !== after.ino ||
          st.mtimeMs !== after.mtimeMs ||
          data.length !== st.size
        )
          throw Error('读取时文件变化')
        validPreference(p, data)
        return data
      } finally {
        await f.close()
      }
    } catch (e) {
      if (missing(e)) return null
      throw e
    }
  }
  async create(p: string, data: Buffer) {
    validPreference(p, data)
    if (data.length > this.maxBytes) throw Error('跳过大文件')
    const path = await this.path(p, true)
    this.check()
    await atomic(path, data, true)
    if (hash(await fs.readFile(path)) !== hash(data))
      throw Error('本地新文件校验失败')
    await this.archive?.capture(p, data)
  }
  async copy(p: string, data: Buffer, kind: string) {
    if (data.length > this.maxBytes) throw Error('跳过大文件')
    const ext = extname(p).slice(0, 15)
    const name = basename(p, ext).slice(0, 32)
    const rel =
      copies +
      '/' +
      kind +
      '-' +
      name +
      '-' +
      hash(p).slice(0, 12) +
      '-' +
      hash(data).slice(0, 20) +
      ext
    const path = await this.path(rel, true, true)
    try {
      await atomic(path, data, true)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      if (
        !(await fs.lstat(path)).isFile() ||
        hash(await fs.readFile(path)) !== hash(data)
      )
        throw Error('已有副本被修改，请先移走 ' + rel)
    }
    return rel
  }
  async readBackup(p: string) {
    if (!p.startsWith(copies + '/合并前-') || p.split('/').length !== 2)
      throw Error('撤销路径不正确')
    const path = await this.path(p, false, true)
    const f = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const st = await f.stat()
      if (!st.isFile() || st.size > limit || st.nlink !== 1)
        throw Error('撤销副本无效')
      return await f.readFile()
    } finally {
      await f.close()
    }
  }
  private unsaved(p: string, current: string) {
    return this.app.workspace.getLeavesOfType('markdown').some((l) => {
      const view = l.view as MarkdownView
      return (
        view.file?.path === p &&
        view.getMode() === 'source' &&
        view.editor.getValue() !== current
      )
    })
  }
  assertSaved(p: string, data: Buffer) {
    if (
      this.typing(p) ||
      this.unsaved(p, data.toString()) ||
      this.protectedView(p, false)
    )
      throw Error('编辑中，请保存后重试')
  }
  async replace(p: string, old: Buffer, data: Buffer, explicit = false) {
    if (data.length > this.maxBytes) throw Error('跳过大文件')
    if (preference(p) && explicit) {
      validPreference(p, data)
      await this.path(p)
      await this.archive?.capture(p, old, true)
      await this.copy(p, old, '更新前')
      if (!(await this.read(p))?.equals(old))
        throw Error('偏好已变化，请重新检查')
      await this.app.vault.adapter.process(
        localPath(p, this.app.vault.configDir),
        (current) => {
          this.check()
          if (!Buffer.from(current).equals(old))
            throw Error('偏好已变化，请重新检查')
          return data.toString('utf8')
        },
      )
      if (!(await this.read(p))?.equals(data))
        throw Error('写入后内容变化，已保留旧版')
      await this.archive?.capture(p, data)
      return
    }
    if (!plainNote(p)) throw Error('仅允许替换普通 Markdown 笔记')
    const file = this.app.vault.getFileByPath(p)
    if (!file) throw Error('等待 Obsidian 识别文件')
    const text = data.toString('utf8')
    if (
      !Buffer.from(text).equals(data) ||
      !Buffer.from(old.toString()).equals(old)
    )
      throw Error('非 UTF-8 笔记')
    await this.archive?.capture(p, old, true)
    await this.copy(p, old, '更新前')
    await this.path(p)
    await this.app.vault.process(file, (current) => {
      this.check()
      if (
        (!explicit && this.recent(p)) ||
        this.typing(p) ||
        file.path !== p ||
        !Buffer.from(current).equals(old) ||
        this.unsaved(p, current) ||
        this.protectedView(p, false)
      )
        throw Error('编辑中，请保存后重试')
      const entry = { digest: hash(data), until: Date.now() + 5000 }
      this.incoming.set(p, entry)
      expire(() => {
        if (this.incoming.get(p) === entry) this.incoming.delete(p)
      }, 5000).unref?.()
      return text
    })
    const result = await this.read(p)
    if (!result || !result.equals(data))
      throw Error('写入后内容变化，已保留旧版')
    await this.archive?.capture(p, data)
  }
}
