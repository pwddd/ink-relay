import { promises as fs } from 'node:fs'
import { join, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { connect, related } from './channels'
import type { Config } from './main'
import { hash, heads, type Version } from './dav'
import type { Archive } from './history'

// Recover into a new target only. Never "repair" a possibly live remote.
export async function rebuild(archive: Archive, vault: string, parent: string) {
  if (!isAbsolute(parent)) throw Error('请指定库外的绝对路径')
  const root = await fs.realpath(parent)
  if (related(root, await fs.realpath(vault)))
    throw Error('同步目录与知识库不能互相包含')
  const { rows } = await archive.list()
  if (!rows.length) throw Error('本机历史为空')
  await archive.verify()
  const dir = await fs.mkdtemp(join(root, 'InkRelay-Restore-'))
  const d = connect({ channel: 'folder', url: dir } as Config, '', vault)
  try {
    const start = await d.read(false)
    if (start.tag) throw Error('恢复目录已被使用')
    const versions: Version[] = [],
      latest = new Map<string, Version>()
    const done = new Set<string>()
    for (const row of rows.reverse()) {
      const path = row.path
      const old = latest.get(path)
      if (row.removed && !old) continue
      if (!row.removed && !done.has(row.id)) {
        const b = await archive.contents(row)
        await d.put(b)
        if (hash(await d.get(row.id, true)) !== row.id)
          throw Error('恢复对象校验失败')
        done.add(row.id)
      }
      const v: Version = row.removed
        ? { ...old!, deleted: true, time: row.time }
        : {
            hash: row.id,
            bytes: row.size,
            time: row.time,
            path,
            fileId: old?.fileId ?? hash(randomUUID()),
          }
      versions.push(v)
      if (row.removed) latest.delete(path)
      else latest.set(path, v)
    }
    const index = { ...start.index, versions }
    heads(index)
    await d.commit(index, '')
    const next = await d.audit()
    if (JSON.stringify(next) !== JSON.stringify(index))
      throw Error('重建索引校验失败')
    return { dir, files: latest.size, versions: versions.length }
  } finally {
    d.close()
  }
}
