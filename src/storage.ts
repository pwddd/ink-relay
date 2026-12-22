import type { Index } from './dav'
export interface StorageBackend {
  readonly policy?: string
  readonly remotePolicy?: string
  readonly segmented?: boolean
  readonly upgrade?: boolean
  read(known: boolean): Promise<{ index: Index; tag: string }>
  commit(index: Index, tag: string): Promise<void>
  upload?(
    id: string,
    size: number,
    stream: AsyncIterable<Buffer>,
  ): Promise<void>
  download?(id: string, size: number): AsyncIterable<Buffer>
  put(data: Buffer): Promise<void>
  get(hash: string, fresh?: boolean): Promise<Buffer>
  audit?(): Promise<Index>
}
export interface PartCache {
  part(hash: string): Promise<Buffer | undefined>
  storePart(hash: string, bytes: Buffer): Promise<void>
}
