import { metadata } from './channels'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { copies, key, safe, syncPath, preference } from './dav'

import {
  hasExtras,
  selected,
  prefPath,
  type OptionalScope,
} from './preferences'
export { hasExtras, type OptionalScope }
export const hidden = (p: string) => p.split('/').some((s) => s.startsWith('.'))
export function localPath(p: string, configDir: string) {
  if (!preference(p)) return p
  if (
    !configDir ||
    configDir.includes('/') ||
    (!/^\.obsidian/i.test(configDir) && !syncPath(configDir)) ||
    !safe(configDir.replace(/^\./, 'config-')) ||
    ['.', '..'].includes(configDir)
  )
    throw Error('配置目录无效')
  return configDir + '/' + p.slice('.obsidian/'.length)
}
export function chosen(p: string, o: OptionalScope) {
  return selected(o).some((file) => prefPath(file) === p)
}
export function validPreference(p: string, b: Buffer) {
  if (!preference(p)) return
  if (b.length > 1048576) throw Error('偏好设置超过 1 MiB')
  const obj = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(b),
    (k, v) => {
      if (k === '__proto__') throw Error('偏好设置格式异常')
      return v
    },
  )
  if (!obj || typeof obj !== 'object' || Array.isArray(obj))
    throw Error('偏好设置格式异常')
}
export type ExtraFile = { path: string; size: number; stamp: string }
// Only inspect metadata. Never recurse into a configuration tree, links or mounts.
export async function discover(
  root: string,
  configDir: string,
  o: OptionalScope,
  excludes: string[],
  active = () => true,
) {
  const files: ExtraFile[] = []
  if (!hasExtras(o)) return files
  const dev = (await metadata(() => fs.stat(root))).dev
  const omit = excludes
    .map((x) => key(x.trim().replace(/\/+$/, '')))
    .filter(Boolean)
  const excluded = (p: string) =>
    omit.some((x) => key(p) === x || key(p).startsWith(x + '/'))
  const stat = async (p: string) =>
    metadata(() => fs.lstat(join(root, p))).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return undefined
    })
  const visit = async (path: string, actual = path) => {
    const s = await stat(actual)
    if (s?.isFile() && s.nlink === 1 && s.dev === dev)
      files.push({
        path,
        size: s.size,
        stamp: [s.size, s.mtimeMs, s.ctimeMs, s.ino].join(':'),
      })
  }
  for (const file of selected(o)) {
    const p = prefPath(file)
    const physical = localPath(p, configDir)
    const dir = await stat(configDir)
    if (dir && (!dir.isDirectory() || dir.dev !== dev))
      throw Error('配置目录不能是软链接或外部挂载')
    if (dir) await visit(p, physical)
  }
  if (o.hiddenFiles !== true) return files
  const queue = ['']
  while (queue.length) {
    if (!active()) throw Error('同步已暂停')
    const parent = queue.pop()!
    const entries = await metadata(() =>
      fs.readdir(join(root, parent), { withFileTypes: true }),
    ).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return []
    })
    for (const entry of entries) {
      const p = parent ? parent + '/' + entry.name : entry.name
      if (
        entry.isSymbolicLink() ||
        key(p) === key(configDir) ||
        key(p) === key(copies) ||
        !syncPath(p)
      )
        continue
      if (entry.isDirectory()) {
        if (excluded(p)) continue
        const d = await stat(p)
        if (d?.isDirectory() && d.dev === dev) queue.push(p)
      } else if (entry.isFile() && hidden(p)) await visit(p)
    }
  }
  return files
}
