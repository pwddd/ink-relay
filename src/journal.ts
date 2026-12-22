import manifest from '../manifest.json'
import type { Index, Version } from './dav'
import { hash, validHash } from './dav'
const pageSize = 512
export const partSize = 8 * 1024 * 1024,
  maxFile = 256 * 1024 * 1024
export function parse(data: Buffer) {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data))
}
// The small mutable head contains only the unfinished page and hashes of sealed pages.
export class Journal {
  private cache = new Map<string, Version[]>()
  private keys: string[] = []
  async encode(
    index: Index,
    put: (bytes: Buffer) => Promise<void>,
    policy?: string,
  ) {
    const pages: string[] = []
    const n = index.versions.length - (index.versions.length % pageSize)
    for (let i = 0; i < n; i += pageSize) {
      const known = this.keys[i / pageSize],
        prior = this.cache.get(known)
      if (prior && prior.every((v, j) => index.versions[i + j] === v)) {
        pages.push(known)
        continue
      }
      const rows = index.versions.slice(i, i + pageSize)
      const data = Buffer.from(JSON.stringify(rows))
      const id = hash(data)
      if (this.keys[i / pageSize] !== id) await put(data)
      pages.push(id)
    }
    return Buffer.from(
      JSON.stringify({
        format: 2,
        minReader: 2,
        writer: manifest.version,
        policy,
        id: index.id,
        pages,
        tail: index.versions.slice(n),
      }),
    )
  }
  header(data: Buffer) {
    const head = parse(data)
    if (!head || typeof head !== 'object') throw Error('远端索引格式异常')
    if (
      'minReader' in head &&
      (!Number.isSafeInteger(head.minReader) || head.minReader > 2)
    )
      throw Error('索引需要更高版本，请更新所有设备')
    if (head.format === undefined) return head
    if (
      head.format !== 2 ||
      typeof head.id !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(head.id) ||
      !Array.isArray(head.pages) ||
      head.pages.length > 20000 ||
      !head.pages.every(validHash) ||
      !Array.isArray(head.tail) ||
      head.tail.length >= pageSize ||
      head.versions
    )
      throw Error('索引分段异常')
    return head
  }
  async decode(
    data: Buffer,
    get: (id: string) => Promise<Buffer>,
  ): Promise<Index> {
    const head = this.header(data)
    if (head.format === undefined) return head
    const versions: Version[] = [],
      next = new Map<string, Version[]>()
    const queue = head.pages.values()
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (const id of queue) {
          if (!validHash(id)) throw Error('索引分段异常')
          let rows = this.cache.get(id)
          if (!rows) {
            const b = await get(id)
            if (hash(b) !== id) throw Error('索引分段校验失败')
            rows = parse(b)
          }
          if (!Array.isArray(rows) || rows.length !== pageSize)
            throw Error('索引分段不完整')
          next.set(id, rows)
        }
      }),
    )
    for (const id of head.pages) versions.push(...next.get(id)!)
    this.cache = next
    this.keys = head.pages
    return { id: head.id, versions: versions.concat(head.tail) }
  }
}

// Async iterators may split reads at arbitrary boundaries.
export async function* blocksOf(input: AsyncIterable<Buffer>) {
  let buf: Buffer | undefined,
    used = 0
  for await (const b of input) {
    let offset = 0
    while (offset < b.length) {
      if (!used && offset === 0 && b.length === partSize) {
        yield b
        break
      }
      buf ??= Buffer.allocUnsafe(partSize)
      const n = Math.min(partSize - used, b.length - offset)
      b.copy(buf, used, offset, offset + n)
      used += n
      offset += n
      if (used === partSize) {
        yield buf
        buf = undefined
        used = 0
      }
    }
  }
  if (buf && used) yield buf.subarray(0, used)
}
