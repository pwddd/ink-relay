import { test, TestContext } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { AddressInfo } from 'node:net'
import { Dav, hash, safe } from '../src/dav'
import { Engine, Local, State } from '../src/engine'

class Memory implements Local {
  recent = (_p: string) => false
  files = new Map<string, string>()
  copies: string[] = []
  lists = 0
  reads = 0
  state?: State
  list() {
    this.lists++
    return [...this.files.keys()]
  }
  async read(p: string) {
    this.reads++
    return this.files.has(p) ? Buffer.from(this.files.get(p)!) : null
  }
  async create(p: string, b: Buffer) {
    assert(!this.files.has(p))
    this.files.set(p, b.toString())
  }
  async replace(p: string, old: Buffer, b: Buffer) {
    if (this.files.get(p) !== old.toString()) throw Error('changed')
    this.copies.push(old.toString())
    this.files.set(p, b.toString())
  }
  backups = new Map<string, Buffer>()
  async readBackup(name: string) {
    return this.backups.get(name)!
  }
  async copy(p: string, b: Buffer, kind?: string) {
    if (kind === '合并前') {
      this.backups.set(p, b)
    }
    this.copies.push(b.toString())
    return p
  }
  bin = new Map<string, Buffer>()
  async recycle(p: string, expected: Buffer) {
    assert.deepEqual(await this.read(p), expected)
    this.bin.set(p, expected)
    this.files.delete(p)
    return 'WebDAV-Recovery/回收站-test/' + p
  }
  async exportFile(group: string, p: string, b: Buffer) {
    this.bin.set(group + '/' + p, b)
    return group + '/' + p
  }
  async save(s: State) {
    this.state = s
  }
}
const path = '中文/测试.md'
async function setup(t: TestContext, modern = false) {
  const files = new Map<string, Buffer>()
  const flags = {
    unsafe: false,
    offline: false,
    race: false,
    gets: 0,
    delay: 0,
    before: async (method: string, name: string): Promise<number | void> => {},
    dropCommit: false,
    weak: false,
  }
  const dirs = new Set<string>()
  const server = http.createServer(async (req, res) => {
    const name = req.url!.split('safe-sync-v1/')[1]
    const bytes: Buffer[] = []
    for await (const b of req) bytes.push(b)
    if (flags.delay) await new Promise((r) => setTimeout(r, flags.delay))
    const fail = await flags.before(req.method!, name)
    if (fail) {
      res.writeHead(fail)
      res.end()
      return
    }
    const prev = files.get(name)
    const tag = prev ? '"' + hash(prev) + '"' : undefined
    const send = (code: number, b?: Buffer) => {
      res.writeHead(code)
      res.end(b)
    }
    if (flags.offline) return send(503)
    switch (req.method) {
      case 'MKCOL':
        if (!name || dirs.has(name)) return send(405)
        dirs.add(name)
        return send(201)
      case 'DELETE':
        assert(name.startsWith('probe-') || name === 'publish.lock/')
        dirs.delete(name)
        files.delete(name)
        return send(204)
      case 'GET':
        flags.gets++
        if (!prev) return send(404)
        res.setHeader('ETag', (flags.weak ? 'W/' : '') + tag!)
        if (req.headers['if-none-match'] === tag) return send(304)
        return send(200, prev)
      case 'PUT':
        if (flags.race && name === 'index.json') {
          return send(412)
        }
        if (
          !flags.unsafe &&
          ((req.headers['if-match'] && req.headers['if-match'] !== tag) ||
            (req.headers['if-none-match'] === '*' && prev))
        )
          return send(412)
        files.set(name, Buffer.concat(bytes))
        if (flags.dropCommit && name === 'index.json') {
          flags.dropCommit = false
          res.destroy()
          return
        }
        return send(prev ? 204 : 201)
      default:
        return send(400)
    }
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const device = (
    disk = new Memory(),
    timeout = 60000,
    compatibility = modern,
    segmented = modern,
  ) => {
    const url =
      'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/dav'
    const dav = new Dav(
      url,
      'a',
      'b',
      timeout,
      compatibility,
      segmented,
      JSON.stringify([url, 'a']),
    )
    return { dav, disk, engine: new Engine(dav, disk, disk.state) }
  }
  const a = device(),
    b = device()
  a.disk.files.set(path, 'original')
  return { a, b, device, files, flags, dirs }
}
test('initial sync, idle 304, one dirty path, remote update and historical copy', async (t) => {
  const { a, b, flags } = await setup(t)
  a.disk.files.set('empty.txt', '')
  await a.engine.run()
  await b.engine.run()
  assert.deepEqual(b.disk.files, a.disk.files)
  const reads = b.disk.reads,
    gets = flags.gets
  await b.engine.run(new Set())
  assert.equal(flags.gets, gets + 1)
  assert.equal(b.disk.reads, reads)
  a.disk.files.set(path, 'new')
  await a.engine.run(new Set([path]))
  await b.engine.run(new Set())
  assert.equal(b.disk.lists, 1)
  assert.equal(b.disk.reads, reads + 1)
  assert.equal(b.disk.files.get(path), 'new')
  await b.engine.restore(b.engine.history.find((v) => v.path === path)!)
  assert.deepEqual(b.disk.copies, ['original', 'original'])
})
test('divergent edits preserve both copies, stale choices refused, explicit resolution', async (t) => {
  const { a, b } = await setup(t)
  await a.engine.run()
  await b.engine.run()
  a.disk.files.set(path, 'left')
  b.disk.files.set(path, 'right')
  await a.engine.run()
  await b.engine.run()
  assert.deepEqual(b.disk.copies, ['left', 'right'])
  assert.equal(b.disk.files.get(path), 'right')
  const issue = b.engine.issues.get(path)!
  b.disk.files.set(path, 'merged')
  await b.engine.run(new Set(), { path, issue })
  assert.match(b.engine.issues.get(path)!.message, /变化/)
  await b.engine.run()
  await b.engine.run(new Set(), { path, issue: b.engine.issues.get(path)! })
  await a.engine.run()
  assert.equal(a.disk.files.get(path), 'merged')
  assert.equal(a.engine.history.length, 3)
})
test('local deletion survives restart, remote edit retained, rename creates new path', async (t) => {
  const { a, b, device } = await setup(t)
  await a.engine.run()
  await b.engine.run()
  b.disk.files.delete(path)
  b.disk.files.set('new.md', 'original')
  await b.engine.run()
  a.disk.files.set(path, 'remote')
  await a.engine.run()
  const restart = device(b.disk)
  await restart.engine.run()
  assert(!b.disk.files.has(path))
  assert.deepEqual(b.disk.copies, ['remote'])
  assert.equal(a.disk.files.get('new.md'), 'original')
  assert.equal(a.disk.files.get(path), 'remote')
})
test('network failure and rejected commit do not advance baseline', async (t) => {
  const { a, b, flags } = await setup(t)
  await a.engine.run()
  a.disk.files.set(path, 'offline')
  flags.offline = true
  await assert.rejects(a.engine.run(), /503/)
  flags.offline = false
  flags.race = true
  await assert.rejects(a.engine.run(), /重新比较/)
  assert.equal(a.disk.state?.count, 1)
  flags.race = false
  await a.engine.run()
  await b.engine.run()
  assert.equal(b.disk.files.get(path), 'offline')
})
test('corruption, rollback and missing index fail closed', async (t) => {
  const { a, b, files } = await setup(t)
  await a.engine.run()
  await b.engine.run()
  const old = files.get('index.json')!
  a.disk.files.set(path, 'new')
  await a.engine.run()
  files.set(hash('new'), Buffer.from('bad'))
  await b.engine.run()
  assert.equal(b.disk.files.get(path), 'original')
  assert.match(b.engine.issues.get(path)!.message, /校验/)
  files.set('index.json', old)
  await assert.rejects(b.engine.run(), /回滚/)
  files.delete('index.json')
  await assert.rejects(a.engine.run(), /404/)
})
test('unsafe server blocked before upload', async (t) => {
  const { a, files, flags } = await setup(t)
  flags.unsafe = true
  await assert.rejects(a.engine.run())
  assert.equal(files.size, 0)
})
test('first sync disagreement and binary replacement never overwrite', async (t) => {
  const { a, b } = await setup(t)
  a.disk.files.set('image.png', 'old')
  b.disk.files.set(path, 'mine')
  await a.engine.run()
  await b.engine.run()
  a.disk.files.set('image.png', 'new')
  await a.engine.run()
  await b.engine.run()
  assert.equal(b.disk.files.get(path), 'mine')
  assert.equal(b.disk.files.get('image.png'), 'old')
  assert.equal(b.engine.issues.size, 2)
})
test('unsafe paths excluded', () => {
  for (const p of [
    '/root',
    '..',
    'a/../b',
    '.obsidian/x',
    'a\\b',
    'C:/b',
    'webdav-recovery/a',
    'a//b',
    'aux.md',
  ])
    assert(!safe(p))
})
test('concurrent writers use real conditional PUT and converge to one pending conflict', async (t) => {
  const { a, b } = await setup(t)
  await a.engine.run()
  await b.engine.run()
  a.disk.files.set(path, 'a')
  b.disk.files.set(path, 'b')
  const results = await Promise.allSettled([a.engine.run(), b.engine.run()])
  for (const r of results)
    if (r.status === 'rejected') assert.match(String(r.reason), /重新比较/)
  await a.engine.run()
  await b.engine.run()
  assert.equal(a.engine.issues.size + b.engine.issues.size, 1)
  assert.equal(a.engine.history.length, 2)
  assert.equal(a.disk.files.get(path), 'a')
  assert.equal(b.disk.files.get(path), 'b')
})
test('10k paths: no local enumeration on incremental pass, exactly one content read', async (t) => {
  const { a } = await setup(t)
  for (let i = 0; i < 9999; i++) a.disk.files.set(i + '.md', 'original')
  await a.engine.run()
  assert.equal(a.engine.history.length, 10000)
  a.disk.files.set(path, 'changed')
  await a.engine.run(new Set([path]))
  assert.equal(a.disk.reads, 10001)
  assert.equal(a.disk.lists, 1)
  assert.equal(a.engine.history.length, 10001)
})

test('four simultaneous first uploads with independent paths and network delay', async (t) => {
  const { a, b, device, flags, dirs } = await setup(t)
  const clients = [a, b, device(), device()]
  flags.delay = 8
  for (const [i, c] of clients.entries())
    c.disk.files.set(i + '.md', 'value-' + i)
  await Promise.all(clients.map((c) => c.engine.run()))
  await Promise.all(clients.map((c) => c.engine.run(new Set())))
  for (const c of clients) {
    assert.equal(c.engine.history.length, 5)
    assert.equal(c.engine.issues.size, 0)
    for (let i = 0; i < 4; i++)
      assert.equal(c.disk.files.get(i + '.md'), 'value-' + i)
  }
  assert.equal(dirs.size, 0)
})
test('three simultaneous creates at same path, different bytes, preserve losers through restart', async (t) => {
  const { a, b, device } = await setup(t)
  const clients = [a, b, device()]
  for (const [i, c] of clients.entries()) c.disk.files.set(path, String(i))
  await Promise.all(clients.map((c) => c.engine.run()))
  const restarted = clients.map((c) => device(c.disk))
  await Promise.all(restarted.map((c) => c.engine.run()))
  assert.equal(
    restarted.reduce((n, c) => n + c.engine.issues.size, 0),
    2,
  )
  for (const [i, c] of restarted.entries()) {
    assert.equal(c.disk.files.get(path), String(i))
    assert.equal(c.engine.history.length, 1)
    if (c.engine.issues.size) assert(c.disk.copies.includes(String(i)))
  }
})
test('identical simultaneous modifications create only one new history entry', async (t) => {
  const { a, b } = await setup(t)
  await a.engine.run()
  await b.engine.run()
  for (const c of [a, b]) c.disk.files.set(path, 'same')
  await Promise.all([a.engine.run(), b.engine.run()])
  for (const c of [a, b]) {
    assert.equal(c.engine.issues.size, 0)
    assert.equal(c.engine.history.length, 2)
  }
})
test('delayed download racing a local edit, new file and deletion', async (t) => {
  const { a, b, flags } = await setup(t)
  a.disk.files.set('delete.md', 'old')
  await a.engine.run()
  await b.engine.run()
  a.disk.files.set(path, 'incoming')
  a.disk.files.set('new.md', 'incoming')
  a.disk.files.set('delete.md', 'incoming')
  await a.engine.run()
  let changed = false
  flags.before = async (m, n) => {
    if (!changed && m === 'GET' && n === hash('incoming')) {
      changed = true
      b.disk.files.set(path, 'typing')
      b.disk.files.set('new.md', 'created')
      b.disk.files.delete('delete.md')
    }
    if (n === hash('incoming')) await new Promise((r) => setTimeout(r, 50))
  }
  await b.engine.run()
  await b.engine.run()
  assert.equal(b.disk.files.get(path), 'typing')
  assert.equal(b.disk.files.get('new.md'), 'created')
  assert(!b.disk.files.has('delete.md'))
  assert.equal(b.engine.issues.size, 3)
  assert(b.disk.copies.includes('incoming'))
})
test('upload in flight followed by another edit preserves both committed snapshots', async (t) => {
  const { a, b, flags } = await setup(t)
  await a.engine.run()
  a.disk.files.set(path, 'first')
  flags.before = async (m, n) => {
    if (m === 'PUT' && n === hash('first')) a.disk.files.set(path, 'second')
  }
  await a.engine.run(new Set([path]))
  await a.engine.run(new Set([path]))
  await b.engine.run()
  assert.deepEqual(
    b.engine.history.map((v) => v.hash),
    ['original', 'first', 'second'].map(hash),
  )
  assert.equal(b.disk.files.get(path), 'second')
})
test('rename vs edit and delete vs delete, including fresh device', async (t) => {
  const { a, b, device } = await setup(t)
  a.disk.files.set('gone.md', 'keep')
  await a.engine.run()
  await b.engine.run()
  a.disk.files.delete(path)
  a.disk.files.set('moved.md', 'original')
  b.disk.files.set(path, 'edited')
  for (const c of [a, b]) c.disk.files.delete('gone.md')
  await Promise.all([a.engine.run(), b.engine.run()])
  await Promise.all([a.engine.run(), b.engine.run()])
  assert(!a.disk.files.has(path))
  assert(a.disk.copies.includes('edited'))
  assert.equal(b.disk.files.get(path), 'edited')
  const c = device()
  await c.engine.run()
  for (const d of [a, b, c])
    assert.equal(d.disk.files.get('moved.md'), 'original')
  assert.equal(c.disk.files.get('gone.md'), 'keep')
  for (const d of [a, b]) assert(!d.disk.files.has('gone.md'))
})
test('lost PUT response after persistence: exact readback, no duplicate or stale lock', async (t) => {
  const { a, b, flags, dirs } = await setup(t)
  await a.engine.run()
  flags.dropCommit = true
  a.disk.files.set(path, 'durable')
  await a.engine.run()
  await a.engine.run()
  await b.engine.run()
  assert.equal(b.engine.history.length, 2)
  assert.equal(b.disk.files.get(path), 'durable')
  assert(!dirs.has('publish.lock/'))
})
test('timeout before publish leaves baseline intact, network recovery resumes', async (t) => {
  const { a, device, flags } = await setup(t)
  await a.engine.run()
  const c = device(new Memory(), 120)
  await c.engine.run()
  c.disk.files.set(path, 'offline')
  flags.delay = 240
  await assert.rejects(c.engine.run(), /超时/)
  assert.equal(c.disk.state?.count, 1)
  flags.delay = 0
  await c.engine.run()
  await a.engine.run()
  assert.equal(a.disk.files.get(path), 'offline')
})
test('late PUT after client timeout retains lock and blocks unsafe overwrite', async (t) => {
  const { a, device, flags, dirs, files } = await setup(t)
  await a.engine.run()
  const c = device(new Memory(), 120)
  await c.engine.run()
  c.disk.files.set(path, 'late')
  flags.before = async (m, n) => {
    if (m === 'PUT' && n === 'index.json')
      await new Promise((r) => setTimeout(r, 260))
  }
  await assert.rejects(c.engine.run(), /结果未知/)
  assert(dirs.has('publish.lock/'))
  assert.equal(c.disk.state?.count, 1)
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(
    JSON.parse(files.get('index.json')!.toString()).versions.at(-1).hash,
    hash('late'),
  )
  await c.engine.run()
  assert.equal(c.disk.state?.count, 2)
  assert(dirs.has('publish.lock/'))
})
test('one failed object with HTTP 507 does not block successful paths', async (t) => {
  const { a, b, flags } = await setup(t)
  flags.before = async (m, n) => {
    if (m === 'PUT' && n === hash('full')) return 507
  }
  a.disk.files.set('pending.md', 'full')
  await a.engine.run()
  await b.engine.run()
  assert.match(a.engine.issues.get('pending.md')!.message, /507/)
  assert(!b.disk.files.has('pending.md'))
  assert.equal(b.disk.files.get(path), 'original')
  flags.before = async () => {}
  await a.engine.run()
  await b.engine.run()
  assert.equal(b.disk.files.get('pending.md'), 'full')
})
test('weak ETag, malformed index, duplicate case and traversal fail closed', async (t) => {
  const { a, b, files, flags } = await setup(t)
  flags.weak = true
  await assert.rejects(a.engine.run(), /强 ETag/)
  flags.weak = false
  await a.engine.run()
  const index = JSON.parse(files.get('index.json')!.toString())
  for (const bad of [
    '{',
    ...['../bad.md', path.toUpperCase()].map((p) =>
      JSON.stringify({
        ...index,
        versions: [...index.versions, { ...index.versions[0], path: p }],
      }),
    ),
  ]) {
    files.set('index.json', Buffer.from(bad))
    await assert.rejects(b.engine.run())
    assert.equal(b.disk.files.size, 0)
  }
})
test('100 ms per request, warmed end-to-end publish and pull', async (t) => {
  const { a, b, flags } = await setup(t)
  await a.engine.run()
  await b.engine.run()
  flags.delay = 100
  const start = performance.now()
  a.disk.files.set(path, 'over WAN')
  await a.engine.run(new Set([path]))
  const sent = performance.now()
  await b.engine.run(new Set())
  t.diagnostic(
    'publish ' +
      Math.round(sent - start) +
      ' ms, pull ' +
      Math.round(performance.now() - sent) +
      ' ms',
  )
  assert.equal(b.disk.files.get(path), 'over WAN')
})
test('gateway 504 during publish keeps lock and old baseline', async (t) => {
  const { a, flags, dirs } = await setup(t)
  await a.engine.run()
  flags.before = async (m, n) => {
    if (m === 'PUT' && n === 'index.json') return 504
  }
  a.disk.files.set(path, 'uncertain')
  await assert.rejects(a.engine.run(), /结果未知/)
  assert(dirs.has('publish.lock/'))
  assert.equal(a.disk.state?.count, 1)
})
test('newer remote version invalidates an earlier manual choice', async (t) => {
  const { a, b } = await setup(t)
  await a.engine.run()
  await b.engine.run()
  a.disk.files.set(path, 'left')
  b.disk.files.set(path, 'right')
  await a.engine.run()
  await b.engine.run()
  const issue = b.engine.issues.get(path)!
  a.disk.files.set(path, 'later')
  await a.engine.run()
  await b.engine.run(new Set(), { path, issue })
  assert.match(b.engine.issues.get(path)!.message, /变化/)
  assert.equal(b.engine.history.at(-1)?.hash, hash('later'))
  assert.equal(b.disk.files.get(path), 'right')
})
test('local state write failure after publish and restart does not duplicate history', async (t) => {
  const { a, device } = await setup(t)
  await a.engine.run()
  const save = a.disk.save.bind(a.disk)
  a.disk.save = async () => {
    throw Error('disk full')
  }
  a.disk.files.set(path, 'saved remotely')
  await assert.rejects(a.engine.run(), /disk full/)
  a.disk.save = save
  const restart = device(a.disk)
  await restart.engine.run()
  assert.equal(restart.engine.history.length, 2)
  assert.equal(restart.disk.state?.count, 2)
  assert.equal(restart.engine.issues.size, 0)
})
test('jitter stress: 3 devices, 12 rounds, 36 independent revisions plus 12 shared conflicts', async (t) => {
  const { a, b, device, flags, files } = await setup(t)
  const clients = [a, b, device()]
  await a.engine.run()
  await Promise.all(clients.map((c) => c.engine.run()))
  let seed = 43
  flags.before = async () => {
    seed = (seed * 16807) % 2147483647
    await new Promise((r) => setTimeout(r, seed % 6))
  }
  for (let n = 0; n < 12; n++) {
    const shared = 'shared-' + n + '.md'
    await Promise.all(
      clients.map(async (c, i) => {
        const own = 'only-' + i + '.md'
        c.disk.files.set(own, 'value-' + i + '-' + n)
        c.disk.files.set(shared, 'writer-' + i)
        await c.engine.run(new Set([own, shared]))
      }),
    )
    await Promise.all(clients.map((c) => c.engine.run(new Set())))
    assert.equal(clients.filter((c) => c.engine.issues.has(shared)).length, 2)
    for (const [i, c] of clients.entries()) {
      assert.equal(c.disk.files.get(shared), 'writer-' + i)
      for (let j = 0; j < 3; j++)
        assert.equal(
          c.disk.files.get('only-' + j + '.md'),
          'value-' + j + '-' + n,
        )
    }
  }
  for (const c of clients) {
    assert.equal(c.engine.history.length, 49)
    for (const v of c.engine.history)
      assert.equal(hash(files.get(v.hash)!), v.hash)
  }
})
test('A just finished, B edits A’s new revision: hold persists until explicit adoption', async (t) => {
  const { a, b, device } = await setup(t)
  await a.engine.run()
  await b.engine.run()
  a.disk.files.set(path, 'A finished')
  a.disk.recent = () => true
  await a.engine.run()
  await b.engine.run()
  assert.equal(b.disk.files.get(path), 'A finished')
  b.disk.files.set(path, 'B follows')
  await b.engine.run()
  await a.engine.run(new Set())
  assert.equal(a.disk.files.get(path), 'A finished')
  assert.match(a.engine.issues.get(path)!.message, /暂停更新/)
  a.disk.recent = () => false
  const again = device(a.disk)
  await again.engine.run()
  assert.equal(a.disk.files.get(path), 'A finished')
  const issue = again.engine.issues.get(path)!
  await again.engine.run(new Set(), { path, issue, adopt: true })
  assert.equal(a.disk.files.get(path), 'B follows')
  assert(a.disk.copies.includes('A finished'))
  assert.equal(again.engine.issues.size, 0)
  assert.deepEqual(again.disk.state?.held, [])
})
test('accept remote during simultaneous local edit refuses stale approval', async (t) => {
  const { a, b } = await setup(t)
  await a.engine.run()
  await b.engine.run()
  a.disk.files.set(path, 'first')
  b.disk.files.set(path, 'second')
  await a.engine.run()
  await b.engine.run()
  const issue = b.engine.issues.get(path)!
  b.disk.files.set(path, 'typing now')
  await b.engine.run(new Set(), { path, issue, adopt: true })
  assert.equal(b.disk.files.get(path), 'typing now')
  assert.match(b.engine.issues.get(path)!.message, /变化/)
})
test('manual publish cancelled if note changes while conflict object uploads', async (t) => {
  const { a, b, flags } = await setup(t)
  await a.engine.run()
  await b.engine.run()
  a.disk.files.set(path, 'remote')
  b.disk.files.set(path, 'mine')
  await a.engine.run()
  await b.engine.run()
  const issue = b.engine.issues.get(path)!
  flags.before = async (m, n) => {
    if (m === 'PUT' && n === hash('mine')) b.disk.files.set(path, 'typing')
  }
  await b.engine.run(new Set(), { path, issue })
  assert.match(b.engine.issues.get(path)!.message, /发布前/)
  assert.equal(b.engine.history.at(-1)?.hash, hash('remote'))
  assert.equal(b.disk.files.get(path), 'typing')
})
for (const modern of [false, true])
  test(
    (modern ? 'v2 compatibility' : 'v1') +
      ' operation matrix: 8x8 existing, 3x3 new',
    async (t) => {
      const { a, b, device, files, flags } = await setup(t, modern)
      flags.unsafe = modern
      a.disk.files.clear()
      const operations = [
        'keep',
        'alpha',
        'beta',
        'delete',
        'move-x',
        'move-y',
        'empty',
        'recreate',
      ]
      const rows: { p: string; left: string; right: string }[] = []
      for (const left of operations)
        for (const right of operations) {
          const p = left + '-' + right + '/old.md'
          a.disk.files.set(p, 'base')
          rows.push({ p, left, right })
        }
      await a.engine.run()
      await b.engine.run()
      const edit = (d: Memory, p: string, op: string) => {
        if (op === 'keep') return
        d.files.delete(p)
        if (op === 'delete') return
        if (op.startsWith('move'))
          d.files.set(p.replace('old.md', op + '.md'), 'base')
        else d.files.set(p, op === 'empty' ? '' : op)
      }
      for (const { p, left, right } of rows) {
        edit(a.disk, p, left)
        edit(b.disk, p, right)
      }
      for (const left of ['keep', 'alpha', 'beta'])
        for (const right of ['keep', 'alpha', 'beta']) {
          const p = 'create/' + left + '-' + right + '.md'
          edit(a.disk, p, left)
          edit(b.disk, p, right)
        }
      const beforeA = new Map(a.disk.files),
        beforeB = new Map(b.disk.files)
      await Promise.all([a.engine.run(), b.engine.run()])
      await Promise.all([a.engine.run(), b.engine.run()])
      const c = device()
      await c.engine.run()
      for (const { p, left, right } of rows) {
        const versions = c.engine.history.filter((v) => v.path === p)
        assert.equal(versions[0].hash, hash('base'), p)
        const edits = [left, right].filter(
          (x) => !['keep', 'move-x', 'move-y', 'delete', 'empty'].includes(x),
        )
        assert.equal(versions.length, edits.length ? 2 : 1, p)
        for (const [d, before] of [
          [a, beforeA],
          [b, beforeB],
        ] as const) {
          const own = before.get(p)
          if (own !== 'base') assert.equal(d.disk.files.get(p), own, p)
          else assert.equal(d.disk.files.get(p), c.disk.files.get(p), p)
          if (
            own !== undefined &&
            own !== 'base' &&
            own !== c.disk.files.get(p)
          )
            assert(d.engine.issues.get(p)?.remote, p)
        }
        for (const name of ['move-x', 'move-y'])
          if ([left, right].includes(name)) {
            for (const d of [a, b, c])
              assert.equal(
                d.disk.files.get(p.replace('old.md', name + '.md')),
                'base',
              )
          }
      }
      for (const left of ['keep', 'alpha', 'beta'])
        for (const right of ['keep', 'alpha', 'beta']) {
          const p = 'create/' + left + '-' + right + '.md'
          const expected = [left, right].filter((s) => s !== 'keep')
          const remote = c.disk.files.get(p)
          if (!expected.length) assert.equal(remote, undefined)
          else assert(expected.includes(remote!))
          assert.equal(a.disk.files.get(p), beforeA.get(p) ?? remote)
          assert.equal(b.disk.files.get(p), beforeB.get(p) ?? remote)
          assert.equal(
            Number(a.engine.issues.has(p)) + Number(b.engine.issues.has(p)),
            new Set(expected).size === 2 ? 1 : 0,
          )
        }
      for (const v of c.engine.history)
        assert.equal(hash(files.get(v.hash)!), v.hash)
    },
  )
test('move onto independently created destination, file vs directory, case and Unicode alias', async (t) => {
  const { a, b } = await setup(t)
  await a.engine.run()
  await b.engine.run()
  a.disk.files.delete(path)
  a.disk.files.set('target.md', 'original')
  b.disk.files.set('target.md', 'other')
  await b.engine.run()
  await a.engine.run()
  assert.equal(a.disk.files.get('target.md'), 'original')
  assert.equal(b.disk.files.get('target.md'), 'other')
  assert(a.engine.issues.get('target.md')?.remote)
  for (const p of [
    'file',
    'file/note.md',
    'Case.md',
    'case.md',
    'café.md',
    'cafe\u0301.md',
  ])
    a.disk.files.set(p, p)
  await a.engine.run()
  for (const p of [
    'file',
    'file/note.md',
    'Case.md',
    'case.md',
    'café.md',
    'cafe\u0301.md',
  ]) {
    assert(a.engine.issues.has(p), p)
    assert(!a.engine.history.some((v) => v.path === p))
  }
})
test('zero-byte truncation needs confirmation on both sender and recipient', async (t) => {
  const { a, b } = await setup(t)
  await a.engine.run()
  await b.engine.run()
  a.disk.files.set(path, '')
  await a.engine.run()
  assert.equal(a.engine.history.length, 1)
  assert.match(a.engine.issues.get(path)!.message, /空文件/)
  await a.engine.run(new Set(), { path, issue: a.engine.issues.get(path)! })
  await b.engine.run()
  assert.equal(b.disk.files.get(path), 'original')
  assert.match(b.engine.issues.get(path)!.message, /空文件/)
  await b.engine.run(new Set(), {
    path,
    issue: b.engine.issues.get(path)!,
    adopt: true,
  })
  assert.equal(b.disk.files.get(path), '')
  assert(b.disk.copies.includes('original'))
})
test('NAS compatibility: ignores HTTP preconditions, exclusive directory and verified index backups protect competing writers', async (t) => {
  const { flags, files, device } = await setup(t)
  flags.unsafe = true
  const [a, b, c] = [1, 2, 3].map(() => device(new Memory(), 60000, true))
  a.disk.files.set(path, 'base')
  await a.engine.run()
  const original = files.get('index.json')!
  await Promise.all([b.engine.run(), c.engine.run()])
  for (const [i, d] of [a, b, c].entries()) d.disk.files.set(path, String(i))
  await Promise.all([a, b, c].map((d) => d.engine.run()))
  await Promise.all([a, b, c].map((d) => d.engine.run()))
  assert.deepEqual(files.get(hash(original)), original)
  assert.equal([a, b, c].filter((d) => d.engine.issues.has(path)).length, 2)
  for (const [i, d] of [a, b, c].entries()) {
    assert.equal(d.disk.files.get(path), String(i))
    assert.equal(d.engine.history.length, 2)
  }
})
test('NAS compatibility refuses corrupted immutable objects and failed backup', async (t) => {
  const { flags, files, device, dirs } = await setup(t)
  flags.unsafe = true
  const a = device(new Memory(), 60000, true)
  a.disk.files.set(path, 'old')
  await a.engine.run()
  const old = files.get('index.json')!
  files.set(hash('next'), Buffer.from('corrupted'))
  a.disk.files.set(path, 'next')
  await a.engine.run()
  assert.match(a.engine.issues.get(path)!.message, /拒绝覆盖/)
  assert.deepEqual(files.get('index.json'), old)
  files.delete(hash('next'))
  flags.before = async (m, n) => {
    if (m === 'PUT' && n === hash(old)) return 507
  }
  await assert.rejects(a.engine.run(), /507/)
  assert.deepEqual(files.get('index.json'), old)
  assert(!dirs.has('publish.lock/'))
})
test('NAS compatibility refuses a server that permits multiple lock creators', async (t) => {
  const { flags, device, files } = await setup(t)
  flags.before = async (m, n) => {
    if (m === 'MKCOL' && n.startsWith('probe-')) return 201
  }
  await assert.rejects(device(new Memory(), 60000, true).engine.run(), /独占/)
  assert.equal(files.size, 0)
})
test('separate paragraphs, metadata, newline and same-length edits preserve both divergent copies', async (t) => {
  const { a, b } = await setup(t)
  const pairs = [
    ['one\nTWO', 'ONE\ntwo'],
    ['---\na: 1\n---', '---\na: 2\n---'],
    ['line\r\n', 'line\n'],
    ['abc', 'xyz'],
  ]
  for (const [i] of pairs.entries()) a.disk.files.set(i + '.md', 'one\ntwo')
  await a.engine.run()
  await b.engine.run()
  for (const [i, [x, y]] of pairs.entries()) {
    a.disk.files.set(i + '.md', x)
    b.disk.files.set(i + '.md', y)
  }
  await a.engine.run()
  await b.engine.run()
  for (const [i, [x, y]] of pairs.entries()) {
    assert.equal(b.disk.files.get(i + '.md'), y)
    assert(b.engine.issues.has(i + '.md'))
    assert(b.disk.copies.includes(x))
    assert(b.disk.copies.includes(y))
  }
})
test('delete before publish, loss of local checkpoint, undo and nonempty truncation recovery', async (t) => {
  const { a, b, device } = await setup(t)
  a.disk.files.set('ephemeral.md', 'never committed')
  a.disk.files.delete('ephemeral.md')
  await a.engine.run()
  await b.engine.run()
  assert(!b.disk.files.has('ephemeral.md'))
  b.disk.files.delete(path)
  await b.engine.run()
  assert(!b.disk.files.has(path))
  b.disk.state = undefined
  const fresh = device(b.disk)
  await fresh.engine.run()
  assert.equal(b.disk.files.get(path), 'original')
  a.disk.files.set(path, 'draft')
  a.disk.files.set(path, 'original')
  await a.engine.run()
  assert.equal(a.engine.history.length, 1)
  a.disk.files.set(path, 'o')
  await a.engine.run()
  await fresh.engine.run()
  assert.equal(b.disk.files.get(path), 'o')
  await fresh.engine.restore(fresh.engine.history[0])
  assert(b.disk.copies.includes('original'))
})
test('simultaneous manual conflict resolution invalidates the losing choice', async (t) => {
  const { a, b, device } = await setup(t)
  const c = device()
  await a.engine.run()
  await b.engine.run()
  await c.engine.run()
  for (const [i, d] of [a, b, c].entries()) d.disk.files.set(path, 'edit' + i)
  await a.engine.run()
  await b.engine.run()
  await c.engine.run()
  await Promise.all(
    [b, c].map((d) =>
      d.engine.run(new Set(), { path, issue: d.engine.issues.get(path)! }),
    ),
  )
  await a.engine.run()
  assert.equal(a.engine.history.length, 3)
  assert.equal([b, c].filter((d) => d.engine.issues.has(path)).length, 1)
  assert.equal(b.disk.files.get(path), 'edit1')
  assert.equal(c.disk.files.get(path), 'edit2')
})
test('unauthorized or rate-limited index fetch does not erase local edits', async (t) => {
  const { a, flags } = await setup(t)
  await a.engine.run()
  a.disk.files.set(path, 'unpublished')
  for (const code of [401, 403, 429]) {
    flags.before = async (m, n) => {
      if (n === 'index.json') return code
    }
    await assert.rejects(a.engine.run(), new RegExp(String(code)))
    assert.equal(a.disk.state?.count, 1)
    assert.equal(a.disk.files.get(path), 'unpublished')
  }
  flags.before = async () => {}
  await a.engine.run()
  assert.equal(a.engine.history.length, 2)
})
test('stale publication lock and out-of-band index replacement block writes', async (t) => {
  const { a, files, dirs } = await setup(t)
  await a.engine.run()
  const prior = files.get('index.json')!
  a.disk.files.set(path, 'private branch')
  dirs.add('publish.lock/')
  await assert.rejects(a.engine.run(), /锁占用/)
  assert(dirs.has('publish.lock/'))
  assert.deepEqual(files.get('index.json'), prior)
  dirs.delete('publish.lock/')
  const index = JSON.parse(prior.toString())
  index.id = '00000000-0000-0000-0000-000000000000'
  files.set('index.json', Buffer.from(JSON.stringify(index)))
  await assert.rejects(a.engine.run(), /替换/)
  assert.equal(a.disk.files.get(path), 'private branch')
})
test('missing blob never replaces current file and can be retried', async (t) => {
  const { a, b, files } = await setup(t)
  await a.engine.run()
  await b.engine.run()
  a.disk.files.set(path, 'latest')
  await a.engine.run()
  files.delete(hash('latest'))
  await b.engine.run()
  assert.equal(b.disk.files.get(path), 'original')
  assert.match(b.engine.issues.get(path)!.message, /404/)
  files.set(hash('latest'), Buffer.from('latest'))
  await b.engine.run()
  assert.equal(b.disk.files.get(path), 'latest')
})
test('bulk folder rename and same-content copies keep prior history and old remote names', async (t) => {
  const { a, b } = await setup(t)
  for (let i = 0; i < 32; i++)
    a.disk.files.set('before/' + i + '.md', 'duplicate')
  await a.engine.run()
  await b.engine.run()
  for (let i = 0; i < 32; i++) {
    a.disk.files.delete('before/' + i + '.md')
    a.disk.files.set('after/' + i + '.md', 'duplicate')
  }
  await a.engine.run()
  await b.engine.run()
  assert.equal(b.engine.history.length, 65)
  for (let i = 0; i < 32; i++) {
    assert.equal(b.disk.files.get('before/' + i + '.md'), 'duplicate')
    assert.equal(b.disk.files.get('after/' + i + '.md'), 'duplicate')
  }
})

const baseText = '第一段\n\n第二段',
  left = '我的修改\n\n第二段',
  right = '第一段\n\n另一台修改',
  joined = '我的修改\n\n另一台修改'
async function divided(t: TestContext) {
  const fixture = await setup(t)
  const { a, b } = fixture
  a.disk.files.set(path, baseText)
  await a.engine.run()
  await b.engine.run()
  a.disk.files.set(path, right)
  a.engine.device = '书房'
  await a.engine.run()
  b.disk.files.set(path, left)
  return fixture
}
test('explicit comparison, proposed merge and durable undo across restarts', async (t) => {
  const { b, device } = await divided(t)
  await b.engine.run()
  const issue = b.engine.issues.get(path)!
  assert.equal(b.engine.history.at(-1)?.device, '书房')
  const preview = await b.engine.inspect(path, issue)
  assert.equal(preview.proposed, joined)
  await b.engine.run(undefined, { path, issue, merged: preview.proposed })
  assert.equal(b.disk.files.get(path), joined)
  assert(b.disk.copies.includes(right) && b.disk.copies.includes(left))
  const c = device(b.disk),
    undo = c.engine.undo[0]
  await c.engine.run(undefined, {
    path,
    issue: { message: '', local: undo.after, remote: undo.after },
    undo,
  })
  assert.equal(c.disk.files.get(path), left)
  assert.equal(c.engine.undo.length, 0)
  const d = device()
  await d.engine.run()
  assert.equal(d.disk.files.get(path), left)
  const alt = await d.engine.restoreNote(
    d.engine.history.find((v) => v.hash === hash(joined))!,
  )
  assert.equal(d.disk.files.get(alt), joined)
  assert.equal(d.disk.files.get(path), left)
})
test('automatic merge opt-in, undo refused after a later local change', async (t) => {
  const { b } = await divided(t)
  b.engine.autoMerge = true
  await b.engine.run()
  assert.equal(b.disk.files.get(path), joined)
  const undo = b.engine.undo[0]
  b.disk.files.set(path, '新的修改')
  await b.engine.run(undefined, {
    path,
    issue: { message: '', local: undo.after, remote: undo.after },
    undo,
  })
  assert.equal(b.disk.files.get(path), '新的修改')
  assert(b.engine.issues.has(path))
})
test('tampered backup prevents undo', async (t) => {
  const { b } = await divided(t)
  b.engine.autoMerge = true
  await b.engine.run()
  const undo = b.engine.undo[0]
  b.disk.backups.set(undo.backup, Buffer.from('changed'))
  await b.engine.run(undefined, {
    path,
    issue: { message: '', local: undo.after, remote: undo.after },
    undo,
  })
  assert.equal(b.disk.files.get(path), joined)
  assert.match(b.engine.issues.get(path)!.message, /副本发生变化/)
})
test('keep both publishes two separate notes to third device', async (t) => {
  const { b, device } = await divided(t)
  await b.engine.run()
  await b.engine.run(undefined, {
    path,
    issue: b.engine.issues.get(path)!,
    both: true,
  })
  const d = device()
  await d.engine.run()
  assert.deepEqual(d.disk.files, b.disk.files)
  assert.equal(d.disk.files.get(path), left)
  assert.deepEqual([...d.disk.files.values()].sort(), [left, right].sort())
})
test('active edits suppress automatic merge and preserve originals', async (t) => {
  const { b } = await divided(t)
  b.engine.autoMerge = true
  b.disk.recent = () => true
  await b.engine.run()
  assert.equal(b.disk.files.get(path), left)
  assert.equal(b.engine.issues.get(path)?.remote, hash(right))
})
test('backup failure cannot mutate the working file or publish a merge', async (t) => {
  const { b } = await divided(t)
  b.engine.autoMerge = true
  b.disk.copy = async () => {
    throw Error('ENOSPC')
  }
  await b.engine.run()
  assert.equal(b.disk.files.get(path), left)
  assert.equal(b.engine.history.at(-1)?.hash, hash(right))
  assert.match(b.engine.issues.get(path)!.message, /ENOSPC/)
})
test('race during merge keeps both originals and a persisted recovery record', async (t) => {
  const { b, flags } = await divided(t)
  b.engine.autoMerge = true
  flags.race = true
  await b.engine.run().catch(() => {})
  assert(b.disk.copies.includes(right) && b.disk.copies.includes(left))
  assert.equal(b.disk.state?.undo?.[0]?.after, hash(joined))
  assert.equal(b.disk.files.get(path), joined)
  assert(b.engine.issues.has(path))
})
test('manual merge retries transient contention exactly once without duplicating undo', async (t) => {
  const { b, flags } = await divided(t)
  await b.engine.run()
  let count = 0
  flags.before = async (m, n) => {
    if (m === 'PUT' && n === 'index.json' && ++count === 1) return 412
  }
  await b.engine.run(new Set(), {
    path,
    issue: b.engine.issues.get(path)!,
    merged: joined,
  })
  assert.equal(count, 2)
  assert.equal(b.engine.undo.length, 1)
  assert.equal(b.engine.history.at(-1)?.hash, hash(joined))
  assert.equal(b.engine.issues.size, 0)
})
test('old state without undo and device metadata still synchronizes', async (t) => {
  const { a, device } = await setup(t)
  await a.engine.run()
  delete a.disk.state!.undo
  delete a.disk.state!.held
  const b = device(a.disk)
  await b.engine.run()
  assert(b.engine.synced(path, hash('original')))
  assert.equal(b.engine.undo.length, 0)
})

test('preview, stale confirmation and bulk removal circuit breaker', async (t) => {
  const { device, files } = await setup(t),
    a = device(undefined, 60000, false, true)
  a.engine.guard = true
  for (let i = 0; i < 15; i++) a.disk.files.set(i + '.md', 'old')
  await a.engine.run()
  assert.equal(a.engine.preview?.entries.length, 15)
  assert.equal(files.size, 0)
  a.engine.approved = a.engine.preview!.token
  a.disk.files.set('0.md', 'updated')
  await a.engine.run()
  assert.equal(files.size, 0)
  a.engine.approved = a.engine.preview!.token
  await a.engine.run()
  assert.equal(a.engine.history.length, 15)
  a.engine.smart = true
  for (let i = 0; i < 12; i++) {
    a.engine.noteRemoval(i + '.md')
    a.disk.files.delete(i + '.md')
  }
  await a.engine.run()
  assert.match(a.engine.preview!.reason, /批量/)
  assert.equal(a.engine.history.length, 15)
  a.engine.approved = a.engine.preview!.token
  await a.engine.run()
  assert.equal(a.engine.history.filter((x) => x.deleted).length, 12)
})
test('migrates legacy under lock, keeps prior index and pages are immutable', async (t) => {
  const { a, files, device } = await setup(t)
  for (let i = 0; i < 520; i++) a.disk.files.set('p' + i + '.md', 'common')
  await a.engine.run()
  const before = files.get('index.json')!
  const b = device(a.disk, 60000, true, true)
  b.engine.guard = true
  await b.engine.run()
  assert.match(b.engine.preview!.reason, /升级/)
  assert.deepEqual(files.get('index.json'), before)
  b.engine.approved = b.engine.preview!.token
  await b.engine.run()
  assert.deepEqual(files.get(hash(before)), before)
  const head = JSON.parse(files.get('index.json')!.toString())
  assert.equal(head.pages.length, 1)
  assert.equal(head.tail.length, 9)
  assert(!head.versions)
  const c = device(undefined, 60000, false, true)
  await c.engine.run()
  b.disk.files.set('q.md', 'next')
  await b.engine.run(new Set(['q.md']))
  await c.engine.run(new Set())
  assert.equal(c.disk.files.get('q.md'), 'next')
  assert.equal(
    JSON.parse(files.get('index.json')!.toString()).pages[0],
    head.pages[0],
  )
  files.set(head.pages[0], Buffer.from('corrupt'))
  await assert.rejects(c.engine.audit(), /校验/)
  await assert.rejects(
    device(undefined, 60000, false, true).engine.run(),
    /校验/,
  )
})
test('delayed deletion preserves offline edits, first sync never resurrects, safety mode retains', async (t) => {
  const { device } = await setup(t)
  const [a, b, c, d] = Array.from({ length: 4 }, () =>
    device(undefined, 60000, false, true),
  )
  a.disk.files.set(path, 'old')
  await a.engine.run()
  for (const x of [b, c, d]) await x.engine.run()
  a.engine.smart = b.engine.smart = c.engine.smart = true
  a.disk.files.delete(path)
  await a.engine.run()
  assert(!a.engine.history.at(-1)?.deleted)
  a.engine.noteRemoval(path)
  await a.engine.run()
  assert(a.engine.history.at(-1)?.deleted)
  c.disk.files.set(path, 'unsynced')
  await b.engine.run()
  assert.equal(b.disk.files.get(path), 'old')
  b.engine.delay = 0
  await b.engine.run()
  assert(!b.disk.files.has(path))
  assert.equal(b.disk.bin.get(path)?.toString(), 'old')
  c.engine.delay = 0
  await c.engine.run()
  assert.equal(c.disk.files.get(path), 'unsynced')
  assert(c.engine.issues.get(path)?.tombstone)
  await d.engine.run()
  assert.equal(d.disk.files.get(path), 'old')
  const f = device(undefined, 60000, false, true)
  await f.engine.run()
  assert(!f.disk.files.has(path))
})
test('move links file identity, waits for target then recycles original, restore snapshot', async (t) => {
  const { device } = await setup(t),
    a = device(undefined, 60000, false, true),
    b = device(undefined, 60000, false, true)
  a.engine.smart = b.engine.smart = true
  b.engine.delay = 0
  a.disk.files.set(path, 'before')
  await a.engine.run()
  await b.engine.run()
  a.engine.noteRemoval(path, 'to.md')
  a.disk.files.delete(path)
  a.disk.files.set('to.md', 'after')
  await a.engine.run()
  assert.equal(a.engine.history.at(-1)?.movedTo, 'to.md')
  assert.equal(a.engine.history.at(-2)?.fileId, a.engine.history[0].fileId)
  await b.engine.run()
  await b.engine.run()
  assert.equal(b.disk.files.get('to.md'), 'after')
  assert(!b.disk.files.has(path))
  const snap = a.engine.snapshots[0],
    r = await a.engine.recover(snap)
  assert.equal(a.disk.bin.get(r.group + '/' + path)?.toString(), 'before')
  assert.equal(a.disk.files.get('to.md'), 'after')
})
test('multi-part resumes after server failure and refuses a damaged piece', async (t) => {
  const { device, files, flags } = await setup(t),
    a = device(undefined, 60000, false, true)
  const part = 8 * 1024 * 1024,
    b = Buffer.alloc(part + 103, 65)
  b[part] = 66
  const first = hash(b.subarray(0, part)),
    second = hash(b.subarray(part)),
    id = hash(b)
  let uploads = 0
  flags.before = async (m, n) => {
    if (m === 'PUT' && n === first) uploads++
    if (m === 'PUT' && n === second) return 503
  }
  await assert.rejects(a.dav.put(b), /503/)
  assert(!files.has('parts-' + id + '.json'))
  flags.before = async (m, n) => {
    if (m === 'PUT' && n === first) uploads++
  }
  await a.dav.put(b)
  assert.equal(uploads, 1)
  assert.equal(a.dav.stats.reused, part)
  const cache = new Map<string, Buffer>()
  a.dav.parts = {
    async part(k) {
      return cache.get(k)
    },
    async storePart(k, v) {
      cache.set(k, v)
    },
  }
  flags.before = async (m, n) => {
    if (m === 'GET' && n === second) return 503
  }
  await assert.rejects(a.dav.get(id), /503/)
  assert(cache.has(first))
  flags.before = async () => {}
  assert.deepEqual(await a.dav.get(id), b)
  assert.equal(a.dav.stats.reused, 2 * part)
  files.set(first, Buffer.from('damaged'))
  await assert.rejects(a.dav.get(id, true), /校验/)
})
test(
  '100k guarded initial paths, 304 and one dirty path',
  { timeout: 60000 },
  async (t) => {
    const { device } = await setup(t),
      a = device(undefined, 60000, false, true)
    a.engine.guard = true
    for (let i = 0; i < 100000; i++)
      a.disk.files.set('large/' + i + '.md', 'repeat')
    const start = performance.now()
    await a.engine.run()
    const preview = performance.now()
    a.engine.approved = a.engine.preview!.token
    await a.engine.run()
    const first = performance.now(),
      reads = a.disk.reads
    await a.engine.run(new Set())
    const idle = performance.now()
    assert.equal(a.disk.reads, reads)
    a.disk.files.set('large/0.md', 'change')
    await a.engine.run(new Set(['large/0.md']))
    assert.equal(a.engine.history.length, 100001)
    assert.equal(a.disk.reads - reads, 2)
    console.log(
      '100k preview, sync, idle, dirty ms',
      [
        preview - start,
        first - preview,
        idle - first,
        performance.now() - idle,
      ].map(Math.round),
    )
  },
)
test('identical recreation after remote deletion is never silently trashed', async (t) => {
  const { device } = await setup(t),
    a = device(undefined, 60000, false, true),
    b = device(undefined, 60000, false, true)
  a.engine.smart = b.engine.smart = true
  b.engine.delay = 0
  a.disk.files.set(path, 'old')
  await a.engine.run()
  await b.engine.run()
  a.disk.files.delete(path)
  a.engine.noteRemoval(path)
  await a.engine.run()
  await b.engine.run()
  const restart = device(b.disk, 60000, false, true)
  restart.engine.smart = true
  restart.engine.delay = 0
  restart.disk.files.set(path, 'old')
  await restart.engine.run()
  assert.equal(restart.disk.files.get(path), 'old')
  assert.equal(restart.engine.issues.get(path)?.tombstone, true)
})
test('interrupted transfer yields to active note, retries same chunks and preserves other versions', async (t) => {
  const { device } = await setup(t),
    a = device(undefined, 60000, false, true)
  let n = 0
  a.dav.urgent = () => ++n === 2
  a.disk.files.set('large.txt', 'x'.repeat(8 * 1048576 + 2))
  a.disk.files.set(path, 'urgent')
  await a.engine.run()
  assert.deepEqual(
    a.engine.history.map((x) => x.path),
    [path],
  )
  assert.equal(a.engine.retries[0][0], 'large.txt')
  await a.engine.run(new Set(['large.txt']))
  assert.equal(a.dav.stats.reused, 8 * 1048576)
  assert.equal(a.engine.history.length, 2)
})
test('3 simultaneous truncations and 5 drastic reductions wait for explicit review', async (t) => {
  const { device } = await setup(t),
    a = device(undefined, 60000, false, true)
  for (let i = 0; i < 5; i++) a.disk.files.set(i + '.md', 'long'.repeat(300))
  await a.engine.run()
  a.engine.guard = true
  for (let i = 0; i < 5; i++) a.disk.files.set(i + '.md', 'a')
  await a.engine.run()
  assert(a.engine.preview)
  assert.equal(a.engine.history.length, 5)
  for (let i = 0; i < 3; i++) a.disk.files.set(i + '.md', '')
  await a.engine.run()
  assert.equal(
    a.engine.preview.entries.filter((x) => x.action.includes('空文件')).length,
    3,
  )
})
test('snapshot retention does not discard remote objects', async (t) => {
  const { device } = await setup(t),
    a = device(undefined, 60000, false, true)
  a.engine.retention = 2
  for (let n = 0; n < 5; n++) {
    a.disk.files.set(path, 'item' + n)
    await a.engine.run()
  }
  assert.equal(a.engine.snapshots.length, 2)
  assert.equal(a.engine.space.old, 4)
  assert.equal(a.engine.space.oldBytes, 20)
  assert.equal((await a.engine.audit()).objects, 5)
})

test('HTTP requires matching explicit consent before any request, HTTPS keeps normal validation', () => {
  const url = 'http://127.0.0.1:9999/vault/'
  const grant = JSON.stringify([url, 'u'])
  const connect = (address: string, user: string, allow?: string) =>
    new Dav(address, user, 'pw', 1000, false, true, allow)
  for (const [address, user, allow] of [
    [url, 'u', ''],
    [url, 'other', grant],
    [url + 'other', 'u', grant],
    ['HTTP://localhost/', 'u', ''],
    [url.replace('9999', '8999'), 'u', grant],
  ]) {
    assert.throws(() => connect(address, user, allow), /HTTP 未授权/)
  }
  connect(url, 'u', grant).close()
  connect('https://example.org/', 'u').close()
  assert.throws(() => connect('https://u:pw@example.org/', 'u'), /无凭据/)
})
test('smart removal retains attachments, Canvas, Bases and Excalidraw on the receiver', async (t) => {
  const { device } = await setup(t)
  const a = device(undefined, 60000, false, true),
    b = device(undefined, 60000, false, true)
  a.engine.smart = b.engine.smart = true
  b.engine.delay = 0
  const paths = [
    'board.canvas',
    'db.base',
    'ink.excalidraw.md',
    'photo.jpg',
    'note.pdf',
  ]
  for (const p of paths) a.disk.files.set(p, 'contents')
  await a.engine.run()
  await b.engine.run()
  for (const p of paths) {
    a.disk.files.delete(p)
    a.engine.noteRemoval(p)
  }
  await a.engine.run()
  await b.engine.run()
  for (const p of paths) {
    assert(a.engine.history.some((v) => v.path === p && v.deleted))
    assert.equal(b.disk.files.get(p), 'contents')
    assert.match(b.engine.issues.get(p)?.message ?? '', /手动移除/)
  }
  assert.equal(b.disk.bin.size, 0)
})
