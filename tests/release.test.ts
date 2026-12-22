import { test, TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promises as fs } from 'node:fs'
import { Archive } from '../src/history'
import { Disk } from '../src/local'
import { connect, identity } from '../src/channels'
import { Engine } from '../src/engine'
import { hash } from '../src/dav'
import { Journal } from '../src/journal'
import { coverage, warnings } from '../src/health'
import type { App } from 'obsidian'
import type { Config } from '../src/main'
import { plan, Risk } from '../src/safety'

async function lab(t: TestContext) {
  const root = await fs.mkdtemp(join(tmpdir(), 'ir08-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const dir = join(root, 'remote')
  await fs.mkdir(dir)
  const config = { channel: 'folder', url: dir } as Config
  async function make(name: string) {
    const path = join(root, name)
    await fs.mkdir(join(path, '.plugin'), { recursive: true })
    const files = await fs.readdir(path)
    const sizes = new Map<string, number>()
    for (const f of files) sizes.set(f, (await fs.stat(join(path, f))).size)
    const app = {
      vault: {
        adapter: { getBasePath: () => path },
        getFiles: () => [...sizes.keys()].map((path) => ({ path })),
        getFileByPath: (path: string) => ({
          path,
          stat: { size: sizes.get(path) },
        }),
        process: async (file: { path: string }, fn: (s: string) => string) => {
          const target = join(path, file.path)
          await fs.writeFile(target, fn(await fs.readFile(target, 'utf8')))
        },
      },
      workspace: { getLeavesOfType: () => [], iterateAllLeaves: () => {} },
    } as unknown as App
    const disk = new Disk(
      app,
      '.plugin',
      identity(config),
      [],
      () => true,
      () => false,
      () => false,
      256 * 1048576,
    )
    const archive = (disk.archive = new Archive(
      join(path, '.plugin', 'history'),
      83886080,
      2,
    ))
    const storage = connect(config, '', path)
    storage.parts = disk
    const engine = new Engine(storage, disk, await disk.load())
    const write = async (p: string, b: Buffer | string) => {
      await fs.writeFile(join(path, p), b)
      sizes.set(p, Buffer.byteLength(b))
    }
    return { disk, archive, storage, engine, write, path }
  }
  return { root, make, dir }
}
test('offline restore survives loss of remote and local originals, outputs are independent', async (t) => {
  const { make, dir } = await lab(t)
  const a = await make('A'),
    b = await make('B')
  await a.write('file.md', 'first')
  await a.engine.run()
  await b.engine.run()
  await a.write('file.md', 'second')
  await a.engine.run()
  await b.engine.run()
  await fs.rm(dir, { recursive: true })
  await fs.unlink(join(b.path, 'file.md'))
  const c = await make('B')
  const { rows } = await c.archive.list()
  assert.equal(rows.length, 2)
  const out = await c.archive.restore(c.disk, [rows[1]])
  assert.equal(await fs.readFile(join(c.path, out, 'file.md'), 'utf8'), 'first')
  await assert.rejects(fs.stat(join(c.path, 'file.md')))
  assert.notEqual(await c.archive.restore(c.disk, [rows[0]]), out)
})
test('history: dedup, manual pruning keeps shared bytes and corrupt versions fail closed', async (t) => {
  const { make } = await lab(t)
  const { archive, disk, path } = await make('A')
  for (const p of ['a.md', 'b.md']) await archive.capture(p, Buffer.from('0'))
  for (const v of ['1', '2', '2']) await archive.capture('a.md', Buffer.from(v))
  const before = await archive.list()
  assert.equal(before.bytes, 3)
  assert.equal(before.rows.length, 4)
  await archive.prune()
  assert.equal((await archive.list()).rows.length, 3)
  await assert.rejects(archive.restore(disk, [before.rows[3]]))
  const retained = before.rows[2]
  await archive.restore(disk, [retained])
  await fs.writeFile(join(path, '.plugin', 'history', retained.id), 'z')
  await assert.rejects(archive.restore(disk, [retained]), /校验/)
})
test('archive cap blocks destructive edits if old copy cannot be secured', async (t) => {
  const { make } = await lab(t)
  const { disk, archive, write } = await make('A')
  archive.quota = 1
  await write('a.md', 'old')
  await assert.rejects(
    disk.replace('a.md', Buffer.from('old'), Buffer.from('new')),
    /空间不足/,
  )
  assert.equal((await disk.read('a.md'))?.toString(), 'old')
})
test('folder: three clients with concurrent writes, local baseline restart and offline edit', async (t) => {
  const { make } = await lab(t)
  const [a, b, c] = await Promise.all(['A', 'B', 'C'].map(make))
  await a.write('a.md', 'first')
  await a.engine.run()
  await b.engine.run()
  await c.engine.run()
  await a.write('a.md', 'alice')
  await b.write('a.md', 'bob')
  await c.write('a.md', 'offline')
  await Promise.all([a.engine.run(), b.engine.run()])
  const reboot = await make('C')
  await reboot.engine.run()
  assert.equal((await reboot.disk.read('a.md'))?.toString(), 'offline')
  assert(reboot.engine.issues.get('a.md')?.remote)
  assert.equal([a, b].filter((x) => x.engine.issues.has('a.md')).length, 1)
})
test(
  'streaming 256 MiB boundary, incremental fingerprint, no whole payload read',
  { timeout: 120000 },
  async (t) => {
    const { make } = await lab(t)
    const a = await make('A'),
      b = await make('B')
    const name = 'big.bin'
    const f = await fs.open(join(a.path, name), 'w')
    for (let i = 0; i < 32; i++) await f.writeFile(Buffer.alloc(8388608, i % 3))
    await f.close()
    const x = await make('A')
    x.disk.read = async () => {
      throw Error('whole-file read')
    }
    x.engine.guard = true
    await x.engine.run()
    assert.equal(x.engine.preview?.entries[0]?.action, '上传')
    x.engine.approved = x.engine.preview!.token
    await x.engine.run()
    assert.equal(x.engine.history[0]?.bytes, 268435456)
    b.storage.get = async () => {
      throw Error('whole download')
    }
    await b.engine.run()
    assert.equal((await b.disk.fingerprint(name)).id, x.engine.history[0].hash)
    await x.engine.run()
    assert.equal(x.engine.issues.size, 0)
  },
)
test('streaming interruption, simultaneous local creation and corrupted input never replace local content', async (t) => {
  const { make } = await lab(t)
  const { disk, write, path } = await make('A')
  const piece = Buffer.from('xx')
  async function* fail() {
    yield piece
    throw Error('stop')
  }
  async function* race() {
    yield piece
    await write('a.bin', 'mine')
  }
  async function* wrong() {
    yield Buffer.from('yy')
  }
  await assert.rejects(disk.receive('a.bin', hash(piece), 2, fail()), /stop/)
  await assert.rejects(disk.receive('a.bin', hash(piece), 2, wrong()), /校验/)
  await assert.rejects(disk.receive('a.bin', hash(piece), 2, race()), /EEXIST/)
  assert.equal((await disk.read('a.bin'))?.toString(), 'mine')
  assert.equal(
    (await fs.readdir(path)).filter((f) => f.startsWith('.sync-')).length,
    0,
  )
})
test('persistent sealed pages on restart, damaged cache repaired, audit bypasses cache', async (t) => {
  const { make, dir } = await lab(t)
  const a = await make('A')
  const v = await a.storage.read(false)
  const versions = Array.from({ length: 512 }, (_, i) => ({
    path: i + '.md',
    time: i,
    hash: hash('same'),
  }))
  await a.storage.commit({ ...v.index, versions }, '')
  const page = hash(JSON.stringify(versions))
  const b = await make('A')
  await b.storage.read(true)
  assert(b.storage.stats.reused > 0)
  await fs.writeFile(join(b.path, '.plugin', 'parts', page), 'bad')
  const c = await make('A')
  await c.storage.read(true)
  assert.equal(hash((await c.disk.part(page))!), page)
  await fs.writeFile(join(dir, 'ink-relay-v2', page), 'bad')
  await assert.rejects(c.storage.audit(), /校验/)
})
test('future protocol blocked before any page fetch', async () => {
  await assert.rejects(
    new Journal().decode(Buffer.from('{"format":2,"minReader":3}'), async () =>
      Buffer.alloc(0),
    ),
    /更高版本/,
  )
})
test('progressive removals over multiple rounds, duplicate observations and expiry', async () => {
  const base = new Map(
    Array.from({ length: 100 }, (_, i) => [i + '.md', hash('old')]),
  )
  const remote = new Map(
    [...base].map(([path, h]) => [path, { hash: h, path, time: 1 }]),
  )
  const seen: Risk[] = []
  const disk = { read: async () => null } as unknown as Disk
  const run = (i: number, at: number) =>
    plan(
      new Set([i + '.md']),
      disk,
      base,
      remote,
      false,
      false,
      '',
      new Map(),
      new Map(),
      seen,
      at,
    )
  for (let i = 0; i < 9; i++) {
    assert(!(await run(i, 1000 + i)))
    assert(!(await run(i, 1000 + i)))
  }
  assert.equal(seen.length, 9)
  assert.match((await run(9, 1100))!.reason, /近期/)
  assert(!(await run(10, 86402000)))
  assert.equal(seen.length, 1)
})
test('detect sync tools and scope without modifying files', async () => {
  const app = {
    vault: {
      configDir: '.obsidian',
      adapter: {
        exists: async () => true,
        read: async (p: string) =>
          p.includes('core')
            ? '{"sync":true}'
            : '["remotely-save","ink-relay"]',
      },
      getFiles: () =>
        ['a.md', 'b.pdf', 'private/x.md', '.hidden'].map((path) => ({
          path,
          stat: { size: 2 },
        })),
    },
  } as unknown as App
  const tools = await warnings(app, '/OneDrive/vault')
  assert.deepEqual(tools, [
    'Cloud drive',
    'Git',
    'Syncthing',
    'Remotely Save',
    'Obsidian Sync',
  ])
  assert.equal(
    coverage(app, { exclude: 'private', notesOnly: true, maxMB: 1 } as Config)
      .included,
    1,
  )
})

test('five-minute safeguard survives restart and blocks the tenth removal before commit', async (t) => {
  const { make } = await lab(t)
  let a = await make('A')
  for (let i = 0; i < 45; i++) await a.write(i + '.md', 'old')
  await a.engine.run()
  for (let i = 0; i < 10; i++) {
    if (i === 5) a = await make('A')
    a.engine.smart = a.engine.guard = true
    const path = i + '.md'
    await fs.unlink(join(a.path, path))
    a.engine.noteRemoval(path)
    await a.engine.run(new Set([path]))
    if (i < 9) assert(!a.engine.preview)
  }
  assert.match(a.engine.preview!.reason, /近期/)
  assert.equal(a.engine.history.filter((v) => v.deleted).length, 9)
  a.engine.approved = a.engine.preview!.token
  await a.engine.run()
  if (a.engine.preview) {
    a.engine.approved = a.engine.preview.token
    await a.engine.run()
  }
  assert.equal(a.engine.history.filter((v) => v.deleted).length, 10)
})
test('history audit can be canceled and run again without changing files', async (t) => {
  const { make } = await lab(t),
    a = await make('A')
  await a.write('a.md', 'A')
  await a.write('b.md', 'B')
  await a.engine.run()
  const ctrl = new AbortController()
  await assert.rejects(
    a.engine.audit(ctrl.signal, () => ctrl.abort()),
    /abort/i,
  )
  assert.deepEqual(await a.engine.audit(), { objects: 2, drift: 0 })
})
test('folder transport refuses linked destinations and refuses missing index after restart', async (t) => {
  const { dir, root, make } = await lab(t)
  const a = await make('A')
  await fs.symlink(root, join(dir, 'ink-relay-v2'))
  await assert.rejects(a.engine.run(), /软链接/)
  await fs.unlink(join(dir, 'ink-relay-v2'))
  await a.write('a.md', 'a')
  await a.engine.run()
  await fs.unlink(join(dir, 'ink-relay-v2', 'index.json'))
  const b = await make('A')
  await assert.rejects(b.engine.run(), /404/)
  assert.equal((await b.disk.read('a.md'))?.toString(), 'a')
})
test('attachment stream changes before publish never advance history', async (t) => {
  const { make } = await lab(t),
    a = await make('A')
  const data = Buffer.alloc(8388609, 9)
  await a.write('a.bin', data)
  const chunks = a.disk.chunks.bind(a.disk)
  let passes = 0
  a.disk.chunks = async function* (p) {
    if (++passes === 2) {
      data[0]++
      await a.write(p, data)
    }
    yield* chunks(p)
  }
  await a.engine.run()
  assert.equal(a.engine.history.length, 0)
  assert.match(a.engine.issues.get('a.bin')!.message, /变化/)
})
test('archive rejects corrupted metadata without replacing originals on restart', async (t) => {
  const { make } = await lab(t)
  const a = await make('A')
  await a.write('a.md', 'old')
  await a.engine.run()
  await fs.writeFile(
    join(a.path, '.plugin', 'history', 'revisions.gz'),
    'broken',
  )
  const b = await make('A')
  await assert.rejects(b.archive.list())
  await assert.rejects(
    b.disk.replace('a.md', Buffer.from('old'), Buffer.from('new')),
  )
  assert.equal((await b.disk.read('a.md'))?.toString(), 'old')
})
test('frequent autosaves of one note do not trip the distinct-path limit', async () => {
  const records: Risk[] = []
  const base = new Map([['active.md', hash('first')]])
  const remote = new Map([
    ['active.md', { path: 'active.md', hash: hash('first'), time: 1 }],
  ])
  for (let i = 0; i < 110; i++) {
    const disk = {
      read: async () => Buffer.from('typing' + i),
    } as unknown as Disk
    assert(
      !(await plan(
        new Set(['active.md']),
        disk,
        base,
        remote,
        false,
        false,
        '',
        new Map(),
        new Map(),
        records,
      )),
    )
  }
  assert.equal(records.length, 1)
})

test(
  'ten thousand distinct on-disk notes with local archive, restart and isolated change',
  { timeout: 240000 },
  async (t) => {
    const { make } = await lab(t)
    const a = await make('A')
    const paths = Array.from({ length: 10000 }, (_, i) => 'note-' + i + '.md')
    const queue = paths.values()
    await Promise.all(
      Array.from({ length: 12 }, async () => {
        for (const p of queue) await a.write(p, '# ' + p + '\n\n独立样本\n')
      }),
    )
    a.engine.guard = true
    const start = performance.now()
    await a.engine.run()
    assert.equal(a.engine.preview?.entries.length, 10000)
    const preview = performance.now()
    a.engine.approved = a.engine.preview!.token
    await a.engine.run()
    const synced = performance.now()
    assert.equal(a.engine.issues.size, 0)
    assert.equal(a.engine.history.length, 10000)
    assert.equal((await a.archive.list()).rows.length, 10000)
    const b = await make('A')
    b.engine.guard = true
    await b.engine.run()
    const restart = performance.now()
    assert(b.storage.stats.reused > 0)
    await b.write(paths[123], 'edited')
    await b.engine.run(new Set([paths[123]]))
    assert.equal(b.engine.history.length, 10001)
    assert.equal(b.engine.issues.size, 0)
    console.log(
      '10k real disk preview, sync, cold restart, dirty ms',
      [
        preview - start,
        synced - preview,
        restart - synced,
        performance.now() - restart,
      ].map(Math.round),
    )
  },
)
test('pruning refuses to discard older versions when the latest copy is damaged', async (t) => {
  const { make } = await lab(t)
  const { archive, path } = await make('A')
  archive.keep = 1
  await archive.capture('note.md', Buffer.from('first'))
  await archive.capture('note.md', Buffer.from('second'))
  const before = await archive.list()
  await fs.writeFile(
    join(path, '.plugin', 'history', before.rows[0].id),
    'broken',
  )
  await assert.rejects(archive.prune(), /校验/)
  assert.equal((await archive.list()).rows.length, 2)
  assert.equal(
    await fs.readFile(
      join(path, '.plugin', 'history', before.rows[1].id),
      'utf8',
    ),
    'first',
  )
})
test('WebDAV identity stays stable and prior format two heads retain every version', async () => {
  const url = 'https://example.test/vault/',
    user = 'old'
  assert.equal(
    identity({ url, user, channel: 'webdav' } as Config),
    JSON.stringify([url, user]),
  )
  const original = {
    id: 'a'.repeat(36),
    format: 2,
    pages: [],
    tail: [{ path: 'old.md', hash: hash('first'), time: 1 }],
  }
  const journal = new Journal()
  const index = await journal.decode(
    Buffer.from(JSON.stringify(original)),
    async () => {
      throw Error('unexpected fetch')
    },
  )
  assert.deepEqual(index.versions, original.tail)
  const next = JSON.parse(
    (await journal.encode(index, async () => {})).toString(),
  )
  assert.equal(next.format, 2)
  assert.equal(next.minReader, 2)
  assert.equal(next.writer, require('../manifest.json').version)
  assert.deepEqual(next.tail, original.tail)
})
