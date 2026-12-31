import { blocksOf } from './journal'
import { promises as fs, constants } from 'node:fs'
import { join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { gzip, gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import { syncPath as safe, hash, validHash } from './dav'
import { maxFile, partSize } from './journal'
import type { Disk } from './local'
const pack = promisify(gzip),
  unpack = promisify(gunzip)
export type Revision = {
  path: string
  time: number
  id: string
  size: number
  removed?: true
  blocks?: string[]
}
const bytesOf = (r: Revision) => (r.removed ? [] : (r.blocks ?? [r.id]))
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'
async function read(path: string, max: number) {
  const st = await fs.lstat(path)
  if (!st.isFile() || st.nlink !== 1 || st.size > max)
    throw Error('本机历史对象异常')
  return fs.readFile(path, { flag: constants.O_RDONLY | constants.O_NOFOLLOW })
}
async function save(dir: string, name: string, bytes: Buffer) {
  const tmp = join(dir, '.' + randomUUID())
  const f = await fs.open(tmp, 'wx', 0o600)
  try {
    try {
      await f.writeFile(bytes)
      await f.sync()
    } finally {
      await f.close()
    }
    await fs.rename(tmp, join(dir, name))
  } finally {
    await fs.unlink(tmp).catch(() => {})
  }
}
// One writer per vault. Only this module touches the local archive.
export class Archive {
  private rows: Revision[] = []
  private latest = new Map<string, string>()
  private loaded = false
  private dirty = false
  private tail = Promise.resolve()
  private used = 0
  private sizes = new Map<string, number>()
  warning = ''
  constructor(
    private dir: string,
    public quota: number,
    public keep: number,
  ) {}
  private async serial<T>(fn: () => Promise<T>) {
    const job = this.tail.then(async () => {
      await fs.mkdir(this.dir, { mode: 0o700 }).catch((e) => {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      })
      if (!(await fs.lstat(this.dir)).isDirectory())
        throw Error('本机历史目录异常')
      if (!this.loaded) {
        try {
          const data = await read(join(this.dir, 'revisions.gz'), 64 * 1048576)
          const rows = JSON.parse(
            (await unpack(data, { maxOutputLength: 256 * 1048576 })).toString(),
          )
          if (
            !Array.isArray(rows) ||
            rows.some(
              (r) =>
                !r ||
                !safe(r.path) ||
                !validHash(r.id) ||
                (r.removed !== undefined && r.removed !== true) ||
                (r.blocks !== undefined &&
                  (!Array.isArray(r.blocks) ||
                    r.blocks.length !== Math.ceil(r.size / partSize) ||
                    !r.blocks.every(validHash))) ||
                !Number.isSafeInteger(r.time) ||
                !Number.isSafeInteger(r.size) ||
                r.size < 0 ||
                r.size > maxFile,
            )
          )
            throw Error('本机历史损坏')
          this.rows = rows
        } catch (e) {
          if (!missing(e)) throw e
        }
        for (const r of this.rows)
          if (r.removed) this.latest.delete(r.path)
          else this.latest.set(r.path, r.id)
        for (const id of await fs.readdir(this.dir))
          if (validHash(id)) {
            const st = await fs.lstat(join(this.dir, id))
            if (st.isFile()) {
              this.used += st.size
              this.sizes.set(id, st.size)
            }
          }
        this.loaded = true
      }
      return fn()
    })
    this.tail = job.then(
      () => {},
      () => {},
    )
    return job
  }
  private async flush() {
    if (!this.dirty) return
    const data = Buffer.from(JSON.stringify(this.rows))
    if (data.length > 256 * 1048576) throw Error('本机历史记录已满')
    const compressed = await pack(data)
    if (compressed.length > 64 * 1048576) throw Error('本机历史记录已满')
    await save(this.dir, 'revisions.gz', compressed)
    this.dirty = false
  }
  private notify() {
    if (this.used >= this.quota * 0.8)
      this.warning =
        this.used >= this.quota
          ? '本机历史已满，请先导出或增加容量。'
          : this.used >= this.quota * 0.9
            ? '本机历史已用超过 90%'
            : '本机历史已用超过 80%'
  }
  async absent(path: string) {
    if (!safe(path)) return

    await this.serial(async () => {
      if (!this.latest.delete(path)) return
      this.rows.push({
        path,
        id: hash(''),
        size: 0,
        time: Date.now(),
        removed: true,
      })
      this.dirty = true
    })
  }
  at(row: Revision, prefix = '') {
    const n = this.rows.indexOf(row)
    if (n < 0) throw Error('历史已变化，请重新预览')
    const files = new Map<string, Revision>()
    for (let i = 0; i <= n; i++) {
      const r = this.rows[i]
      if (prefix && !r.path.startsWith(prefix + '/')) continue
      if (r.removed) files.delete(r.path)
      else files.set(r.path, r)
    }
    return [...files.values()]
  }
  async captureStream(
    path: string,
    id: string,
    size: number,
    chunks: AsyncIterable<Buffer>,
  ) {
    if (!safe(path) || !validHash(id) || size > maxFile || size <= partSize)
      throw Error('本机历史路径或大小异常')
    await this.serial(async () => {
      if (this.latest.get(path) === id) return
      const h = createHash('sha256'),
        blocks: string[] = [],
        added: string[] = []
      let length = 0
      try {
        for await (const b of blocksOf(chunks)) {
          if (b.length !== Math.min(size - length, partSize))
            throw Error('归档时文件变化')
          length += b.length
          h.update(b)
          const key = hash(b)
          blocks.push(key)
          if (!this.sizes.has(key)) {
            if (this.used + b.length > this.quota) {
              this.warning =
                '本机历史空间不足，部分版本未归档。请导出历史或增加容量。'
              return
            }
            await save(this.dir, key, b)
            this.sizes.set(key, b.length)
            this.used += b.length
            added.push(key)
          }
        }
        if (length !== size || h.digest('hex') !== id)
          throw Error('归档时文件变化')
        this.rows.push({ path, id, size, blocks, time: Date.now() })
        this.latest.set(path, id)
        this.dirty = true
        this.notify()
        added.length = 0
      } finally {
        for (const key of added) {
          await fs.unlink(join(this.dir, key))
          this.used -= this.sizes.get(key)!
          this.sizes.delete(key)
        }
      }
    })
  }
  private async checkRecords(rows: Revision[], signal?: AbortSignal) {
    const checked = new Set<string>()
    for (const r of rows) {
      signal?.throwIfAborted()
      if (r.removed) continue
      if (!r.blocks && checked.has(r.id) && this.sizes.get(r.id) === r.size)
        continue
      const h = createHash('sha256')
      let size = 0
      for (const k of bytesOf(r)) {
        signal?.throwIfAborted()
        const b = await read(join(this.dir, k), r.blocks ? partSize : maxFile)
        if (hash(b) !== k) throw Error('本机历史校验失败')
        size += b.length
        h.update(b)
        checked.add(k)
      }
      if (size !== r.size || h.digest('hex') !== r.id)
        throw Error('本机历史校验失败')
    }
    return checked
  }
  async verify(signal?: AbortSignal) {
    return this.serial(async () => {
      const ids = await this.checkRecords(this.rows, signal)
      return {
        objects: ids.size,
        versions: this.rows.length,
        unreferenced: [...this.sizes.keys()].filter((id) => !ids.has(id))
          .length,
      }
    })
  }
  async capture(path: string, data: Buffer, flush = false) {
    if (!safe(path) || data.length > maxFile)
      throw Error('本机历史路径或大小异常')
    const id = hash(data)
    if (data.length > partSize) {
      async function* parts() {
        for (let i = 0; i < data.length; i += partSize)
          yield data.subarray(i, i + partSize)
      }
      await this.captureStream(path, id, data.length, parts())
      if (flush) {
        await this.serial(async () => {
          const r = this.rows
            .slice()
            .reverse()
            .find((r) => r.path === path)
          if (!r || r.removed || r.id !== id) throw Error('本机历史空间不足')
          for (const k of bytesOf(r))
            if (hash(await read(join(this.dir, k), maxFile)) !== k)
              throw Error('本机历史校验失败')
          await this.flush()
        })
      }
      return
    }

    await this.serial(async () => {
      if (
        flush &&
        this.sizes.has(id) &&
        hash(await read(join(this.dir, id), maxFile)) !== id
      )
        throw Error('本机历史校验失败')
      if (this.latest.get(path) === id && flush && !this.sizes.has(id))
        throw Error('本机历史对象缺失，请先检查本机历史')
      if (this.latest.get(path) !== id) {
        if (!this.sizes.has(id)) {
          if (this.used + data.length > this.quota) {
            this.warning =
              '本机历史空间不足，部分版本未归档。请导出历史或增加容量。'
            if (flush) throw Error(this.warning)
            return
          }
          await save(this.dir, id, data)
          this.sizes.set(id, data.length)
          this.used += data.length
          this.notify()
        }
        this.rows.push({ path, id, size: data.length, time: Date.now() })
        this.latest.set(path, id)
        this.dirty = true
      }
      if (flush) await this.flush()
    })
  }
  async checkpoint() {
    await this.serial(() => this.flush())
  }
  async list() {
    return this.serial(async () => {
      await this.flush()
      return { rows: this.rows.slice().reverse(), bytes: this.used }
    })
  }
  async quarantine() {
    return this.serial(async () => {
      const live = await this.checkRecords(this.rows)
      await this.flush()
      const folder = 'unreferenced-' + randomUUID()
      let bytes = 0,
        count = 0
      for (const [id, size] of this.sizes) {
        if (live.has(id)) continue
        const path = join(this.dir, id)
        if (hash(await read(path, maxFile)) !== id)
          throw Error('未引用对象校验失败，已保留')
        if (!count) await fs.mkdir(join(this.dir, folder), { mode: 0o700 })
        await fs.rename(path, join(this.dir, folder, id))
        this.sizes.delete(id)
        this.used -= size
        count++
        bytes += size
      }
      return { count, bytes, folder }
    })
  }
  async prune() {
    return this.serial(async () => {
      const counts = new Map<string, number>()
      const next = this.rows
        .slice()
        .reverse()
        .filter((r) => {
          if (r.removed) return true
          const n = (counts.get(r.path) ?? 0) + 1
          counts.set(r.path, n)
          return n <= Math.max(1, this.keep)
        })
        .reverse()
      // Do not discard older fallbacks if a retained copy has been damaged.
      const live = new Set(next.flatMap(bytesOf))
      if (next.length < this.rows.length) {
        await this.checkRecords(next).catch(() => {
          throw Error('本机历史校验失败，已取消清理')
        })
      }
      const prior = this.rows
      this.rows = next
      this.dirty = true
      try {
        await this.flush()
      } catch (e) {
        this.rows = prior
        this.dirty = true
        throw e
      }
      for (const id of new Set(prior.flatMap(bytesOf)))
        if (!live.has(id)) {
          await fs.unlink(join(this.dir, id)).catch((e) => {
            if (!missing(e)) throw e
          })
          this.used -= this.sizes.get(id) ?? 0
          this.sizes.delete(id)
        }
      this.warning = ''
      this.notify()
    })
  }
  async contents(row: Revision) {
    if (
      row.removed ||
      !safe(row.path) ||
      !validHash(row.id) ||
      row.size > maxFile
    )
      throw Error('本机历史异常')
    return this.serial(async () => {
      const chunks: Buffer[] = []
      for (const id of bytesOf(row)) {
        if (!validHash(id)) throw Error('本机历史异常')
        const b = await read(
          join(this.dir, id),
          row.blocks ? partSize : maxFile,
        )
        if (hash(b) !== id) throw Error('本机历史校验失败')
        chunks.push(b)
      }
      const data = Buffer.concat(chunks)
      if (data.length !== row.size || hash(data) !== row.id)
        throw Error('本机历史校验失败')
      return data
    })
  }
  async restore(disk: Disk, rows: Revision[]) {
    return this.serial(async () => {
      const group = 'Local-' + randomUUID()
      const known = new Set(this.rows)
      for (const r of rows) {
        if (r.removed || !known.has(r) || !validHash(r.id))
          throw Error('历史已变化，请重新预览')
        if (r.blocks) {
          const dir = this.dir,
            blocks = r.blocks
          async function* stream() {
            for (const k of blocks) {
              const b = await read(join(dir, k), partSize)
              if (hash(b) !== k) throw Error('本机历史校验失败')
              yield b
            }
          }
          await disk.receive(
            'WebDAV-Recovery/' + group + '/' + r.path,
            r.id,
            r.size,
            stream(),
            true,
          )
          continue
        }
        const data = await read(join(this.dir, r.id), maxFile)
        if (hash(data) !== r.id || data.length !== r.size)
          throw Error('本机历史校验失败')
        await disk.exportFile(group, r.path, data)
      }
      return 'WebDAV-Recovery/' + group
    })
  }
}
