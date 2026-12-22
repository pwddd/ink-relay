import { test, TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promises as fs } from 'node:fs'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { Hub } from '../src/server'
import { SharedText, notePath } from '../src/shared'
import { Engine, State } from '../src/engine'
import { connect } from '../src/channels'
import { hash } from '../src/dav'
import { Archive } from '../src/history'
import { rebuild } from '../src/rebuild'
import { Disk } from '../src/local'
import type { Config } from '../src/main'
async function temp(t: TestContext) {
  const root = await fs.mkdtemp(join(tmpdir(), 'ir110-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return root
}
async function hub(t: TestContext) {
  const h = new Hub(await temp(t)),
    s = h.server()
  s.listen(0, '127.0.0.1')
  await once(s, 'listening')
  t.after(() => {
    s.closeAllConnections()
    s.close()
  })
  const base = 'http://127.0.0.1:' + (s.address() as AddressInfo).port
  const request = async (
    token: string,
    action: string,
    b: unknown = {},
    code = 200,
  ) => {
    const r = await fetch(base + '/' + action, {
      method: 'POST',
      body: JSON.stringify(b),
      headers: { authorization: 'Bearer ' + token },
    })
    assert.equal(r.status, code)
    return (await r.json()) as any
  }
  return { h, request, a: h.issue('A'), b: h.issue('B'), c: h.issue('C') }
}
test('relay rejects stale publication after ABA and revoked device read/write', async (t) => {
  const { h, request, a, b } = await hub(t),
    path = '笔记.md'
  const one = await request(a, 'put', { path, base: null, text: '1' })
  const two = await request(a, 'put', { path, base: one.revision, text: '2' })
  await request(a, 'put', { path, base: two.revision, text: '1' })
  await request(b, 'put', { path, base: one.revision, text: 'lost' }, 409)
  assert.equal((await request(b, 'get', { path })).text, '1')
  assert(h.list().some((d) => d.name === 'B' && d.lastSeen))
  h.revoke('B')
  await request(b, 'list', {}, 401)
  await request(b, 'put', { path, base: null, text: 'denied' }, 401)
  assert.equal((await request(a, 'list')).length, 1)
})
test('three clients concurrent inserts, offline return, duplicate delivery, reconnect and cursor', async (t) => {
  const { request, a, b, c } = await hub(t)
  const path = '你好.md',
    clients = [a, b, c].map((token) => ({ token, s: new SharedText() }))
  const sync = async ({ token, s }: (typeof clients)[number]) => {
    const pkt = { ...s.request(1, '初稿'), path }
    const resp = await request(token, 'room', pkt)
    s.apply(resp)
    return { pkt, resp }
  }
  await Promise.all(clients.map(sync))
  const [x, y, z] = clients
  x.s.edit('甲初稿')
  y.s.edit('初稿乙')
  z.s.edit('初🌲稿')
  const [{ pkt }] = await Promise.all([sync(x), sync(y)])
  await request(a, 'room', pkt)
  await sync(z)
  for (const u of clients) await sync(u)
  for (const u of clients) assert.equal(u.s.value, '甲初🌲稿乙')
  const { resp } = await sync(x)
  assert.equal(resp.peers.length, 2)
  assert.equal(typeof x.s.offset(resp.peers[0].cursor), 'number')
  const cold = { token: a, s: new SharedText() }
  await sync(cold)
  assert.equal(cold.s.value, x.s.value)
})
test('shared paths reject hidden, traversal, recovery and non-notes', () => {
  for (const path of [
    '../x.md',
    '.obsidian/x.md',
    'WebDAV-Recovery/a.md',
    'f.exe',
    'a.excalidraw.md',
    'x\\a.md',
    '/f.md',
  ])
    assert(!notePath(path))
  assert(notePath('学习/第一章.md'))
})
test('local scope includes only selected branches, respects exclusion and Unicode case', () => {
  const disk = new Disk(
    { vault: { adapter: { getBasePath: () => '/tmp' } } } as any,
    '.plugin',
    'x',
    ['A/private'],
    () => true,
    undefined,
    undefined,
    1e6,
    false,
    ['A'],
  )
  assert(disk.allowed('a/public/foo.md'))
  assert(!disk.allowed('A/private/foo.md'))
  assert(!disk.allowed('AB/foo.md'))
})
async function lab(t: TestContext) {
  const root = await temp(t),
    vault = join(root, 'vault'),
    url = join(root, 'repo')
  await fs.mkdir(vault)
  await fs.mkdir(url)
  const make = (dir = url) =>
    connect({ channel: 'folder', url: dir } as Config, '', vault)
  const data = new Map<string, Buffer>()
  let state: State | undefined
  const local = {
    lazy: false,
    list: () => [...data.keys()],
    read: async (p: string) => data.get(p) ?? null,
    create: async (p: string, b: Buffer) => {
      assert(!data.has(p))
      data.set(p, b)
    },
    save: async (s: State) => {
      state = s
    },
  }
  const start = () => new Engine(make(), local as any, state)
  return { root, vault, data, local, make, start, state: () => state }
}
test('lazy attachment has no eager GET, normal notes converge, explicit fetch checks exact bytes', async (t) => {
  const { start, data, make } = await lab(t)
  data.set('a.bin', Buffer.from('binary'))
  data.set('a.md', Buffer.from('txt'))
  await start().run()
  const got = new Map<string, Buffer>()
  const backend = make()
  const calls: string[] = [],
    get = backend.get.bind(backend)
  backend.get = async (id) => {
    calls.push(id)
    return get(id)
  }
  const e = new Engine(backend, {
    lazy: true,
    read: async (p: string) => got.get(p) ?? null,
    list: () => [...got.keys()],
    create: async (p: string, b: Buffer) => {
      got.set(p, b)
    },
    save: async () => {},
  } as any)
  await e.run()
  assert.deepEqual([...got.keys()], ['a.md'])
  assert(e.deferred.has('a.bin'))
  assert(!calls.includes(hash('binary')))
  e.requested.add('a.bin')
  await e.run(new Set())
  assert.equal(got.get('a.bin')?.toString(), 'binary')
  assert.equal(e.deferred.size, 0)
})
test('dry run, stale approval and 31-day offline review do not publish early', async (t) => {
  const { start, data, make, state } = await lab(t)
  const e = start()
  data.set('note.md', Buffer.from('1'))
  await e.run()
  e.guard = true
  e.forcePreview = true
  data.set('note.md', Buffer.from('2'))
  await e.run()
  assert(e.preview)
  assert.equal((await make().audit()).versions.length, 1)
  e.approved = e.preview.token
  data.set('note.md', Buffer.from('3'))
  await e.run()
  assert(e.preview)
  assert.equal((await make().audit()).versions.length, 1)
  e.approved = e.preview.token
  await e.run()
  assert.equal((await make().audit()).versions.length, 2)
  state()!.lastChecked = Date.now() - 31 * 86400000
  const old = start()
  old.guard = true
  await old.run()
  assert.match(old.preview!.reason, /长时间/)
  old.approved = old.preview!.token
  await old.run()
  assert(!old.preview)
})
test('suspicious additions prompt at three, approval bypasses no file verification', async (t) => {
  const { start, data, make } = await lab(t)
  const e = start()
  data.set('a.md', Buffer.from('note'))
  await e.run()
  e.guard = true
  for (let i = 0; i < 3; i++) data.set(i + '.locked', Buffer.from('oops'))
  await e.run()
  assert.match(e.preview!.reason, /疑似/)
  assert.equal((await make().audit()).versions.length, 1)
})
test('disaster rebuild after source deletion, preserves tombstones, refuses corrupt archive', async (t) => {
  const { root, vault, make } = await lab(t),
    dir = join(vault, 'backup')
  const archive = new Archive(dir, 24 * 1048576, 12)
  const big = Buffer.alloc(8388613, 42)
  await archive.capture('one.md', Buffer.from('hello'))
  await archive.absent('one.md')
  await archive.capture('two.md', Buffer.from('world'))
  await archive.capture('big.bin', big, true)
  const target = join(root, 'recovered')
  await fs.mkdir(target)
  await fs.rm(join(root, 'repo'), { recursive: true })
  await assert.rejects(rebuild(archive, vault, vault))
  const result = await rebuild(archive, vault, target)
  assert.equal(result.files, 2)
  const d = make(result.dir),
    index = await d.audit()
  assert(index.versions[1].deleted)
  assert.deepEqual(await d.get(hash(big)), big)
  await fs.writeFile(join(dir, hash('world')), 'bad')
  await assert.rejects(rebuild(archive, vault, target))
  assert.equal((await fs.readdir(target)).length, 1)
})
import { Dav } from '../src/dav'
import { createServer } from 'node:http'
test('UGREEN transient root 423 retries only root creation, persistent lock never reaches data writes', async (t) => {
  let roots = 0,
    probes = 0,
    writes = 0,
    persistent = false
  const s = createServer((req, res) => {
    if (req.method === 'PROPFIND') res.statusCode = 207
    else if (req.method === 'MKCOL' && req.url === '/safe-sync-v1/') {
      roots++
      res.statusCode = persistent || roots <= 2 ? 423 : 405
    } else if (req.method === 'MKCOL') {
      probes++
      res.statusCode = probes === 1 ? 201 : 423
    } else if (req.method === 'DELETE') res.statusCode = 204
    else if (req.method === 'PUT') {
      writes++
      res.statusCode = 201
    } else if (req.url?.endsWith('index.json')) res.statusCode = 404
    else {
      res.setHeader('ETag', '"' + writes + '"')
      res.end(writes === 1 ? 'a' : 'd')
      return
    }
    res.end()
  })
  s.listen(0, '127.0.0.1')
  await once(s, 'listening')
  t.after(() => {
    s.closeAllConnections()
    s.close()
  })
  const url = 'http://127.0.0.1:' + (s.address() as AddressInfo).port + '/'
  const make = () =>
    new Dav(url, 'test', 'x', 5000, true, true, JSON.stringify([url, 'test']))
  await make().test()
  assert.equal(roots, 3)
  assert.equal(probes, 3)
  persistent = true
  await assert.rejects(make().test(), /锁占用/)
  assert.equal(roots, 8)
  assert.equal(probes, 3)
  assert.equal(writes, 2)
})
