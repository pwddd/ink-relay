import type { App } from 'obsidian'
import type { Config } from './main'
import { copies, key, safe } from './dav'

export async function warnings(app: App, root: string) {
  const found = new Set<string>()
  const known: Record<string, string> = {
    'remotely-save': 'Remotely Save',
    'obsidian-livesync': 'Self-hosted LiveSync',
    'obsidian-git': 'Git',
    'remotely-sync': 'Remotely Sync',
    'syncthing-integration': 'Syncthing',
  }
  if (
    /icloud|mobile documents|onedrive|dropbox|google drive|cloudstorage|坚果云|nutstore/i.test(
      root,
    )
  )
    found.add('Cloud drive')
  const adapter = app.vault.adapter
  for (const p of ['.git', '.stfolder'])
    if (await adapter.exists(p)) found.add(p === '.git' ? 'Git' : 'Syncthing')
  for (const file of ['community-plugins', 'core-plugins']) {
    const path = app.vault.configDir + '/' + file + '.json'
    if (!(await adapter.exists(path))) continue
    const raw = JSON.parse(await adapter.read(path))
    const ids = Array.isArray(raw)
      ? raw
      : Object.keys(raw).filter((k) => raw[k])
    for (const id of ids) if (Object.hasOwn(known, id)) found.add(known[id])
    if (file === 'core-plugins' && ids.includes('sync'))
      found.add('Obsidian Sync')
  }
  return [...found]
}
export function scopeMatcher(
  configDir: string,
  includes: string[],
  excludes: string[],
  notesOnly: boolean,
) {
  const normalize = (paths: string[]) =>
    paths.map((x) => key(x.trim().replace(/\/+$/, ''))).filter(Boolean)
  const only = normalize(includes),
    omit = normalize(excludes),
    config = key(configDir || '')
  return (
    path: string,
  ):
    | 'config'
    | 'recovery'
    | 'hidden'
    | 'unsafe'
    | 'excluded'
    | 'outside'
    | 'notesOnly'
    | undefined => {
    const name = key(path)
    const matches = (rule: string) =>
      name === rule || name.startsWith(rule + '/')
    if (config && matches(config)) return 'config'
    if (matches(key(copies))) return 'recovery'
    if (path.split('/').some((s) => s.startsWith('.'))) return 'hidden'
    if (!safe(path)) return 'unsafe'
    if (omit.some(matches)) return 'excluded'
    if (only.length && !only.some(matches)) return 'outside'
    if (notesOnly && !name.endsWith('.md')) return 'notesOnly'
    return undefined
  }
}

export function coverage(app: App, c: Config) {
  const match = scopeMatcher(
    app.vault.configDir,
    (c.include || '').split('\n'),
    (c.exclude || '').split('\n'),
    c.notesOnly,
  )
  const skipped: string[] = []
  const files = app.vault.getFiles().map((f) => {
    const reason =
      match(f.path) ??
      (f.stat.size > c.maxMB * 1048576 ? ('size' as const) : undefined)
    if (reason) skipped.push(f.path)
    return { path: f.path, size: f.stat.size, reason }
  })
  return { included: files.length - skipped.length, skipped, files }
}
