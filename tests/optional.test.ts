import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import type { App } from 'obsidian'
import type { Config } from '../src/main'
import { Disk } from '../src/local'
import { Engine } from '../src/engine'
import { connect } from '../src/channels'
import { syncPath } from '../src/dav'
import { scopeMatcher } from '../src/health'
import { localPath, validPreference, type OptionalScope } from '../src/optional'
const appearance = '.obsidian/appearance.json',
  hotkeys = '.obsidian/hotkeys.json'
const all = {
  hiddenFiles: true,
  preferenceFiles: ['appearance.json', 'hotkeys.json'],
}
async function lab(t: TestContext) {
  const parent = await fs.mkdtemp(join(tmpdir(), 'ir-opt-'))
  t.after(() => fs.rm(parent, { recursive: true, force: true }))
  const url = join(parent, 'repo')
  await fs.mkdir(url)
  return async (
    id: string,
    options: OptionalScope = {},
    configDir = '.obsidian',
    lazy = false,
  ) => {
    const root = join(parent, id),
      dir = configDir + '/plugins/ink-relay'
    await fs.mkdir(join(root, dir), { recursive: true })
    const read = (p: string) => fs.readFile(join(root, p), 'utf8')
    const write = async (p: string, v: string) => {
      await fs.mkdir(dirname(join(root, p)), { recursive: true })
      await fs.writeFile(join(root, p), v)
    }
    const app = {
      vault: {
        configDir,
        getFiles: () => [],
        getFileByPath: () => null,
        adapter: {
          getBasePath: () => root,
          process: async (p: string, f: (s: string) => string) =>
            write(p, f(await read(p))),
        },
      },
      workspace: { iterateAllLeaves() {}, getLeavesOfType: () => [] },
    } as unknown as App
    const disk = new Disk(
      app,
      dir,
      id,
      [],
      () => true,
      undefined,
      undefined,
      64 * 1048576,
      false,
      [],
      lazy,
      options,
    )
    const engine = new Engine(
      connect({ channel: 'folder', url, ...options } as Config, '', root),
      disk,
      await disk.load(),
    )
    return { engine, disk, write, read, root }
  }
}
test('opt-in cannot enable reserved paths, aliases or malformed preferences', () => {
  for (const p of [
    '.obsidian/plugins/ink-relay/data.json',
    '.obsidian/workspace.json',
    '.OBSIDIAN/hotkeys.json',
    '.alt/plugins/ink-relay/data.json',
    'a/.env.local',
    'a/.git/config',
    '.trash/a.md',
    '.ssh/id_rsa',
    '../a',
    '.abc/../b',
    '.x\\abc',
    '.x/.obsidian/hotkeys.json',
    'WebDAV-Recovery/.file',
  ])
    assert.equal(syncPath(p), false, p)
  for (const dir of ['.git', '..', 'a/b', '.ssh'])
    assert.throws(() => localPath(hotkeys, dir))
  for (const data of [
    '[]',
    'null',
    'bad',
    '{"__proto__":1}',
    ' '.repeat(1048577),
  ])
    assert.throws(() => validPreference(appearance, Buffer.from(data)))
  const match = scopeMatcher(
    '.mine',
    ['docs'],
    ['.mine/hotkeys.json'],
    true,
    all,
  )
  assert.equal(match(appearance), undefined)
  assert.equal(match(hotkeys), 'excluded')
  assert.equal(match('.mine/data.json'), 'config')
  assert.equal(match('docs/.file'), 'notesOnly')
  assert.equal(match('.file'), 'outside')
  assert.equal(match('docs/.file.md'), undefined)
})
test('metadata discovery skips links, credential files and inactive preferences', async (t) => {
  const device = await lab(t),
    a = await device('A', { hiddenFiles: true })
  for (const path of [
    appearance,
    hotkeys,
    '.env',
    '.git/config',
    '.work/log.jsonl',
    '.jsonl',
    '.obsidian/plugins/ink-relay/data.json',
    'WebDAV-Recovery/.private',
  ])
    await a.write(path, '{}')
  await fs.symlink(join(a.root, '.obsidian'), join(a.root, '.link'))
  await fs.link(join(a.root, '.env'), join(a.root, '.linked'))
  await a.disk.refreshExtras()
  assert.deepEqual(a.disk.list().sort(), ['.jsonl', '.work/log.jsonl'])
  await assert.rejects(a.disk.read(appearance))
  const off = await device('A')
  await off.disk.refreshExtras()
  assert.deepEqual(off.disk.list(), [])
})
test('three endpoints, preference mapping, manual adoption, backups, offline opt-out and lazy attachments', async (t) => {
  const device = await lab(t),
    a = await device('A', all),
    b = await device('B', all, '.other', true),
    c = await device('C')
  const local = '.other/appearance.json',
    left = '{"theme":"left"}',
    right = '{"theme":"right"}'
  await a.write(appearance, right)
  await a.write(hotkeys, '{}')
  await a.write('.work/log.jsonl', 'private')
  await a.write('.obsidian/plugins/ink-relay/data.json', 'never')
  await b.write(local, left)
  await a.engine.run()
  assert.deepEqual(a.engine.history.map((v) => v.path).sort(), [
    appearance,
    hotkeys,
    '.work/log.jsonl',
  ])
  await c.engine.run()
  for (const path of [appearance, hotkeys, '.work/log.jsonl'])
    await assert.rejects(c.read(path), { code: 'ENOENT' })
  await b.engine.run()
  assert.equal(await b.read(local), left)
  assert.equal(await b.read('.other/hotkeys.json'), '{}')
  assert(b.engine.deferred.has('.work/log.jsonl'))
  const issue = b.engine.issues.get(appearance)!
  assert.equal(await b.read(issue.copy!), right)
  await b.engine.run(undefined, { path: appearance, issue, adopt: true })
  assert.equal(await b.read(local), right)
  const backup = (await fs.readdir(join(b.root, 'WebDAV-Recovery'))).find((x) =>
    x.startsWith('更新前-'),
  )
  assert.equal(await b.read('WebDAV-Recovery/' + backup), left)
  const disabled = await device('B', {}, '.other')
  await disabled.write(local, left)
  await disabled.engine.run()
  assert.equal(await disabled.read(local), left)
  assert.equal(disabled.engine.history.length, 3)
})
test('first hidden upload after initial sync needs review and preserves bytes', async (t) => {
  const device = await lab(t),
    a = await device('A', all),
    b = await device('B', all)
  await a.write(hotkeys, '{}')
  await a.engine.run()
  a.engine.guard = true
  await a.write('.jsonl', 'one')
  await a.engine.run()
  assert.equal(a.engine.history.length, 1)
  assert(a.engine.preview?.entries.some((x) => x.path === '.jsonl'))
  a.engine.approved = a.engine.preview!.token
  await a.engine.run()
  await b.engine.run()
  assert.equal(await b.read('.jsonl'), 'one')
  await a.write('.jsonl', 'two')
  await a.engine.run()
  await b.engine.run()
  assert.equal(await b.read('.jsonl'), 'one')
  assert.equal(await b.read(b.engine.issues.get('.jsonl')!.copy!), 'two')
})
test('each of seven preferences transfers alone, ignoring injected config files and disabled peers', async (t) => {
  const device = await lab(t)
  const files = [
    'appearance.json',
    'hotkeys.json',
    'daily-notes.json',
    'templates.json',
    'graph.json',
    'bookmarks.json',
    'types.json',
  ]
  const unwanted = [
    'workspace.json',
    'plugins/ink-relay/data.json',
    'community-plugins.json',
    'app.json',
    'core-plugins.json',
    '../notes.md',
  ]
  const a = await device('A', { preferenceFiles: [...files, ...unwanted] })
  for (const f of [...files, ...unwanted])
    await a.write('.obsidian/' + f, JSON.stringify({ file: f }))
  await a.engine.run()
  assert.deepEqual(
    a.engine.history.map((v) => v.path).sort(),
    files.map((f) => '.obsidian/' + f).sort(),
  )
  for (const file of files) {
    const b = await device(
      'B-' + file,
      { preferenceFiles: [file, ...unwanted] },
      '.obsidian-work',
    )
    await b.engine.run()
    assert.deepEqual(
      (await fs.readdir(join(b.root, '.obsidian-work'))).sort(),
      [file, 'plugins'].sort(),
    )
    assert.equal(
      await b.read('.obsidian-work/' + file),
      JSON.stringify({ file }),
    )
  }
})
test('preference changed between comparison and confirmation survives, including across retries', async (t) => {
  const device = await lab(t),
    a = await device('A', all),
    b = await device('B', all)
  await a.write(appearance, '{"theme":"first"}')
  await a.engine.run()
  await b.write(appearance, '{"theme":"local"}')
  await b.engine.run()
  const issue = b.engine.issues.get(appearance)!
  assert(issue.copy)
  const edit = '{"theme":"just edited"}'
  await b.write(appearance, edit)
  await b.engine
    .run(undefined, { path: appearance, issue, adopt: true })
    .catch((e) => assert.match(String(e), /变化/))
  assert.equal(await b.read(appearance), edit)
  await b.engine.run()
  assert.equal(await b.read(appearance), edit)
  assert.equal(b.engine.history.length, 1)
})
test('stalled read-only metadata lookup during discovery retries without losing selected files', async (t) => {
  const device = await lab(t),
    a = await device('A', all)
  await a.write(hotkeys, '{}')
  const stat = fs.stat
  let stalled = false
  t.mock.method(fs, 'stat', (path: string, ...args: []) => {
    if (path === a.root && !stalled) {
      stalled = true
      return new Promise(() => {})
    }
    return stat(path, ...args)
  })
  await a.disk.refreshExtras()
  assert(stalled)
  assert.deepEqual(a.disk.list(), [hotkeys])
})
test('advanced preferences require separate consent and never install plugin code', async (t) => {
  const make = await lab(t)
  const options = {
    advancedFiles: [
      'app.json',
      'core-plugins.json',
      'plugins/demo/main.js',
      'snippets/夜间.css',
      'themes/Light/theme.css',
      'community-plugins.json',
      'plugins/ink-relay/main.js',
    ],
  }
  const a = await make('a', options),
    b = await make('b', options),
    c = await make('c', { hiddenFiles: true })
  for (const name of options.advancedFiles)
    await a.write(
      '.obsidian/' + name,
      name === 'app.json'
        ? '{}'
        : name.endsWith('.json')
          ? '["alpha"]'
          : 'hello',
    )
  await a.engine.run()
  assert.equal(a.engine.history.length, 6)
  await b.engine.run()
  assert.equal(await b.read('.obsidian/app.json'), '{}')
  assert.equal(await b.read('.obsidian/snippets/夜间.css'), 'hello')
  for (const path of [
    'core-plugins.json',
    'community-plugins.json',
    'plugins/demo/main.js',
  ]) {
    await assert.rejects(b.read('.obsidian/' + path))
    assert.ok(b.engine.issues.get('.obsidian/' + path)?.copy)
  }
  await c.engine.run()
  await assert.rejects(c.read('.obsidian/app.json'))
  assert.throws(() =>
    validPreference(
      '.obsidian/plugins/demo/data.json',
      Buffer.from('{"nested":{"api_key":"no"}}'),
    ),
  )
  for (const p of [
    'plugins/ink-relay/main.js',
    'plugins/../main.js',
    'themes/../theme.css',
    'workspace.json',
    'plugins/aaa/cache.json',
  ])
    assert(!syncPath('.obsidian/' + p))
})
test('incremental directory cache discovers in-place edits, additions and removals', async (t) => {
  const a = await (await lab(t))('a', { hiddenFiles: true })
  const { discover } = await import('../src/optional')
  const cache = new Map()
  const scan = () =>
    discover(a.root, '.obsidian', { hiddenFiles: true }, [], () => true, cache)
  await a.write('.x/a', '1')
  const first = await scan()
  assert.equal(first.length, 1)
  const cached = cache.get('.x')
  await a.write('.x/a', 'longer')
  assert.equal((await scan())[0].size, 6)
  assert.equal(cache.get('.x').entries, cached.entries)
  await a.write('.x/b', '2')
  assert.equal((await scan()).length, 2)
  await fs.unlink(join(a.root, '.x/a'))
  assert.deepEqual(
    (await scan()).map((x) => x.path),
    ['.x/b'],
  )
})
