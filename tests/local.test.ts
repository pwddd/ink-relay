import { test, TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { App } from 'obsidian'
import { Disk } from '../src/local'
import { hash } from '../src/dav'

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(join(tmpdir(), 'sync-test-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(join(root, '.plugin'))
  const app = {
    vault: {
      adapter: { getBasePath: () => root },
      getFileByPath: (path: string) => ({ path }),
      process: async (
        { path }: { path: string },
        fn: (s: string) => string,
      ) => {
        const file = join(root, path)
        await fs.writeFile(file, fn(await fs.readFile(file, 'utf8')))
      },
    },
    workspace: { getLeavesOfType: () => [], iterateAllLeaves: () => {} },
  } as unknown as App
  return {
    root,
    app,
    disk: new Disk(app, '.plugin', 'id', ['private'], () => true),
  }
}
test('exclusive creation, no symlink traversal or exclusion bypass, atomic restart state', async (t) => {
  const { disk, root } = await fixture(t)
  const data = Buffer.from('hello')
  await disk.create('a/b.md', data)
  await assert.rejects(disk.create('a/b.md', Buffer.from('changed')), /EEXIST/)
  assert.deepEqual(await disk.read('a/b.md'), data)
  await fs.symlink(join(root, 'a'), join(root, 'other'))
  await assert.rejects(disk.create('other/x.md', data))
  await assert.rejects(disk.read('other/b.md'))
  await assert.rejects(disk.create('private/x.md', data))
  await assert.rejects(disk.create('../x.md', data))
  const state = { id: 'test', count: 0, digest: hash('[]'), base: [] }
  await disk.save(state)
  assert.deepEqual(await disk.load(), state)
})
test('edit during download survives, pre-update and modified recovery copies retained', async (t) => {
  const { disk, root } = await fixture(t)
  const old = Buffer.from('old'),
    update = Buffer.from('new')
  await disk.create('a.md', old)
  await fs.writeFile(join(root, 'a.md'), 'typing')
  await assert.rejects(disk.replace('a.md', old, update), /编辑中/)
  assert.equal((await disk.read('a.md'))?.toString(), 'typing')
  const rel = await disk.copy('a.md', old, '更新前')
  await fs.writeFile(join(root, rel), 'edited')
  await assert.rejects(disk.copy('a.md', old, '更新前'), /修改/)
  assert.equal(await fs.readFile(join(root, rel), 'utf8'), 'edited')
  await disk.replace('a.md', Buffer.from('typing'), update)
  assert.deepEqual(await disk.read('a.md'), update)
})
test('unsaved editor buffers veto both manual and automatic replacement', async (t) => {
  const { disk, app } = await fixture(t)
  const old = Buffer.from('saved')
  await disk.create('a.md', old)
  Object.assign(app.workspace, {
    getLeavesOfType: () => [
      {
        view: {
          file: { path: 'a.md' },
          getMode: () => 'source',
          editor: { getValue: () => 'unsaved' },
        },
      },
    ],
  })
  for (const explicit of [true, false])
    await assert.rejects(
      disk.replace('a.md', old, Buffer.from('remote'), explicit),
      /编辑中/,
    )
  assert.throws(() => disk.assertSaved('a.md', old), /编辑中/)
  assert.deepEqual(await disk.read('a.md'), old)
})
test('zero bytes, binary content, maximum-size guard and case-insensitive exclusions', async (t) => {
  const { disk, root } = await fixture(t)
  for (const data of [Buffer.alloc(0), Buffer.from([0, 255, 254, 128, 1])]) {
    const p = data.length + '.bin'
    await disk.create(p, data)
    assert.deepEqual(await disk.read(p), data)
  }
  await fs.writeFile(join(root, 'large.bin'), '')
  await fs.truncate(join(root, 'large.bin'), 64 * 1024 * 1024 + 1)
  await assert.rejects(disk.read('large.bin'), /大文件/)
  await assert.rejects(disk.create('PRIVATE/x.md', Buffer.from('no')), /排除/)
})
test('remote refresh does not masquerade as user input, subsequent typing still counts', async (t) => {
  const { disk } = await fixture(t)
  await disk.create('passive.md', Buffer.from('previous'))
  await disk.replace(
    'passive.md',
    Buffer.from('previous'),
    Buffer.from('remote'),
  )
  assert(disk.isEcho('passive.md', () => 'remote'))
  assert(!disk.isEcho('passive.md', () => 'remote!'))
  assert(!disk.isEcho('passive.md', () => 'remote'))
})
test('backup read is restricted to merge originals, notes-only and byte limits apply', async (t) => {
  const { app, disk } = await fixture(t)
  const data = Buffer.from('old')
  const name = await disk.copy('p.md', data, '合并前')
  assert.deepEqual(await disk.readBackup(name), data)
  await assert.rejects(disk.readBackup('../x.md'))
  await assert.rejects(disk.readBackup(await disk.copy('p.md', data, '更新前')))
  const narrow = new Disk(
    app,
    '.plugin',
    'id',
    [],
    () => true,
    undefined,
    undefined,
    2,
    true,
  )
  assert(!narrow.allowed('a.pdf'))
  assert(narrow.allowed('A.MD'))
  await assert.rejects(narrow.create('a.md', data))
})

test('recycling moves the exact original into an excluded folder and snapshot export is exclusive', async (t) => {
  const { disk, root } = await fixture(t)
  const data = Buffer.from('preserve me')
  await disk.create('note.md', data)
  await assert.rejects(disk.recycle('note.md', Buffer.from('stale')))
  const dest = await disk.recycle('note.md', data)
  assert(!disk.allowed(dest))
  assert.equal(await disk.read('note.md'), null)
  assert.deepEqual(await fs.readFile(join(root, dest)), data)
  const rel = await disk.exportFile('snapshot', 'sub/n.md', data)
  await assert.rejects(
    disk.exportFile('snapshot', 'sub/n.md', Buffer.from('later')),
  )
  assert.deepEqual(await fs.readFile(join(root, rel)), data)
})
test('downloaded part persists across restarts and clear leaves unrelated data alone', async (t) => {
  const { disk, root, app } = await fixture(t),
    b = Buffer.from('chunk')
  await disk.storePart(hash(b), b)
  const path = join(root, '.plugin/parts/keep.txt')
  await fs.writeFile(path, 'keep')
  const restart = new Disk(app, '.plugin', 'id', [], () => true)
  assert.deepEqual(await restart.part(hash(b)), b)
  assert.equal(await restart.cacheSize(true), b.length)
  assert.equal(await restart.part(hash(b)), undefined)
  assert.equal(await fs.readFile(path, 'utf8'), 'keep')
})

test('keep open third-party views and deferred tabs safe until closed', async (t) => {
  const { disk, app } = await fixture(t)
  const original = Buffer.from('local')
  await disk.create('a.md', original)
  for (const leaf of [
    { view: { file: { path: 'a.md' }, getViewType: () => 'drawing' } },
    {
      view: { getViewType: () => 'deferred' },
      getViewState: () => ({ state: { file: 'A.md' } }),
    },
  ]) {
    Object.assign(app.workspace, {
      iterateAllLeaves: (fn: Function) => fn(leaf),
    })
    await assert.rejects(disk.recycle('a.md', original), /编辑中/)
    await assert.rejects(
      disk.replace('a.md', original, Buffer.from('new'), true),
      /编辑中/,
    )
    assert.deepEqual(await disk.read('a.md'), original)
  }
  Object.assign(app.workspace, { iterateAllLeaves: () => {} })
  await disk.recycle('a.md', original)
  assert.equal(await disk.read('a.md'), null)
})
test('even closed non-note files resist direct replacement and recycling', async (t) => {
  const { disk } = await fixture(t)
  const original = Buffer.from('old')
  for (const path of [
    'a.canvas',
    'b.base',
    'c.pdf',
    'd.Excalidraw.md',
    'e.png',
  ]) {
    await disk.create(path, original)
    await assert.rejects(
      disk.replace(path, original, Buffer.from('new')),
      /Markdown/,
    )
    await assert.rejects(disk.recycle(path, original), /手动移除/)
    assert.deepEqual(await disk.read(path), original)
  }
})

test('read-only backlinks follow a note without blocking changes', async (t) => {
  const { disk, app } = await fixture(t)
  const original = Buffer.from('local'),
    next = Buffer.from('new')
  await disk.create('a.md', original)
  Object.assign(app.workspace, {
    iterateAllLeaves: (fn: Function) =>
      fn({ view: { file: { path: 'a.md' }, getViewType: () => 'backlink' } }),
  })
  await disk.replace('a.md', original, next)
  await disk.recycle('a.md', next)
  assert.equal(await disk.read('a.md'), null)
})
