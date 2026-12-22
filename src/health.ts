import type { App } from 'obsidian'
import type { Config } from './main'
import { key, safe } from './dav'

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
export function coverage(app: App, c: Config) {
  const includes = (c.include || '')
    .split('\n')
    .map((x) => key(x.trim().replace(/\/+$/, '')))
    .filter(Boolean)
  const exclusions = c.exclude
    .split('\n')
    .map((x) => key(x.trim().replace(/\/+$/, '')))
    .filter(Boolean)
  const skipped: string[] = []
  let included = 0
  for (const f of app.vault.getFiles()) {
    const name = key(f.path)
    if (
      !safe(f.path) ||
      (app.vault.configDir &&
        name.startsWith(key(app.vault.configDir) + '/')) ||
      (includes.length > 0 &&
        !includes.some((x) => name === x || name.startsWith(x + '/'))) ||
      (c.notesOnly && !name.endsWith('.md')) ||
      f.stat.size > c.maxMB * 1048576 ||
      exclusions.some((x) => name === x || name.startsWith(x + '/'))
    )
      skipped.push(f.path)
    else included++
  }
  return { included, skipped }
}
