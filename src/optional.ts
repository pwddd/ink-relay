import { metadata } from './channels'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { copies, key, safe, syncPath, preference } from './dav'

import {
  hasExtras,
  allFiles,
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
  return allFiles(o).some((file) => prefPath(file) === p)
}
export function validPreference(p: string, b: Buffer) {
  if (!preference(p)) return
  if (b.length > 1048576) throw Error('偏好设置超过 1 MiB')
  if (/\.(css|js)$/.test(p)) {
    new TextDecoder('utf-8', { fatal: true }).decode(b)
    return
  }
  const obj = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(b),
    (k, v) => {
      if (
        /\/plugins\/.*\/data.json$/.test(p) &&
        /password|token|secret|credential|api.?key|private.?key|cookie|authorization|passphrase|access.?key|密码|密钥/i.test(
          k,
        )
      )
        throw Error('插件配置可能含有凭据，已阻止同步')
      if (k === '__proto__') throw Error('偏好设置格式异常')
      return v
    },
  )
  if (
    /\/(core|community)-plugins\.json$/.test(p) &&
    Array.isArray(obj) &&
    obj.every((x) => typeof x === 'string')
  )
    return
  if (!obj || typeof obj !== 'object' || Array.isArray(obj))
    throw Error('偏好设置格式异常')
}
export type ExtraFile = { path: string; size: number; stamp: string }
// Only inspect metadata. Never recurse into a configuration tree, links or mounts.
export type DirectoryCache = Map<
  string,
  { stamp: string; entries: import('node:fs').Dirent[] }
>
export async function discover(
  root: string,
  configDir: string,
  o: OptionalScope,
  excludes: string[],
  active = () => true,
  cache?: DirectoryCache,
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
  for (const file of allFiles(o)) {
    const p = prefPath(file)
    const physical = localPath(p, configDir)
    const dir = await stat(configDir)
    if (dir && (!dir.isDirectory() || dir.dev !== dev))
      throw Error('配置目录不能是软链接或外部挂载')
    if (dir) {
      let path = configDir
      for (const part of file.split('/').slice(0, -1)) {
        path += '/' + part
        const parent = await stat(path)
        if (!parent) break
        if (!parent.isDirectory() || parent.dev !== dev)
          throw Error('配置子目录不能是软链接或外部挂载')
      }
      await visit(p, physical)
    }
  }
  if (o.hiddenFiles !== true) return files
  const queue = ['']
  while (queue.length) {
    if (!active()) throw Error('同步已暂停')
    const parent = queue.pop()!
    const current = await stat(parent)
    if (!current?.isDirectory() || current.dev !== dev) continue
    const stamp = [current.ino, current.ctimeMs, current.mtimeMs].join(':')
    const prior = cache?.get(parent)
    const entries =
      prior?.stamp === stamp
        ? prior.entries
        : await metadata(() =>
            fs.readdir(join(root, parent), { withFileTypes: true }),
          ).catch((e) => {
            if (e.code !== 'ENOENT') throw e
            return []
          })
    cache?.set(parent, { stamp, entries })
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
