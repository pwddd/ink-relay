import { test, TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { connect } from '../src/channels'
import { hash } from '../src/dav'
import { Envelope, generateKey, persistCredentials } from '../src/privacy'
import { partSize } from '../src/journal'
import type { Config } from '../src/main'
import { Engine } from '../src/engine'

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(join(tmpdir(), 'ink-fix-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const url = join(root, 'remote'),
    vault = join(root, 'vault')
  await Promise.all([url, vault].map((s) => fs.mkdir(s)))
  const key = generateKey()
  const make = (recovery = key, extra: Partial<Config> = {}) => {
    const client = connect(
      { channel: 'folder', url, encrypted: !!recovery, ...extra } as Config,
      '',
      vault,
      { recovery },
    )
    client.owner = 'abc123'
    return client
  }
  const body = Buffer.from('私有正文-73927')
  const publish = async (recovery = key) => {
    const d = make(recovery)
    await d.test()
    const { index } = await d.read(false)
    await d.put(body)
    index.versions.push({ time: 1, hash: hash(body), path: '秘密笔记.md' })
    await d.commit(index, '')
    return index
  }
  return { make, key, body, publish, dir: join(url, 'ink-relay-v2') }
}
test('encrypted cold reader sees exact files, stored bytes hide paths, content and raw hash', async (t) => {
  const { dir, make, publish, body } = await fixture(t)
  const index = await publish()
  const b = make()
  assert.deepEqual(await b.audit(), index)
  assert.deepEqual(await b.get(hash(body)), body)
  for (const f of await fs.readdir(dir)) {
    assert.notEqual(f, hash(body))
    const raw = await fs.readFile(join(dir, f))
    for (const v of [body, '秘密笔记.md', hash(body)]) assert(!raw.includes(v))
  }
})
test('wrong and absent keys stop before modification of encrypted head', async (t) => {
  const { dir, make, publish } = await fixture(t)
  await publish()
  const file = join(dir, 'index.json'),
    before = await fs.readFile(file)
  await assert.rejects(make(generateKey()).test(), /恢复密钥/)
  await assert.rejects(make('').read(false), /远端已加密/)
  assert.deepEqual(await fs.readFile(file), before)
})
test('plain destination refuses implicit encryption migration', async (t) => {
  const { make, publish } = await fixture(t)
  const index = await publish('')
  await assert.rejects(make().test(), /加密设置/)
  assert.deepEqual(await make('').audit(), index)
})
test('encrypted block manifest and pages reopen after restart and reject damaged content', async (t) => {
  const { make, dir, key } = await fixture(t)
  const a = make(),
    { index } = await a.read(false)
  const buf = Buffer.alloc(partSize + 57, 31),
    id = hash(buf)
  await a.put(buf)
  for (let i = 0; i < 513; i++)
    index.versions.push({
      time: 1,
      path: i + '.bin',
      hash: id,
      bytes: buf.length,
    })
  await a.commit(index, '')
  const b = make()
  assert.deepEqual(await b.audit(), index)
  assert.deepEqual(await b.get(id), buf)
  const name = join(
    dir,
    new Envelope(key).name(hash(buf.subarray(0, partSize))),
  )
  const raw = await fs.readFile(name)
  raw[raw.length - 1] ^= 1
  await fs.writeFile(name, raw)
  await assert.rejects(make().get(id), /校验失败/)
})
test('wrong object context rejected, randomized bytes, malformed keys refused', () => {
  const e = new Envelope(generateKey()),
    b = Buffer.from('a'),
    raw = e.seal('index.json', b)
  assert.notDeepEqual(e.seal('index.json', b), raw)
  assert.throws(() => e.open('lock', raw))
  assert.throws(() => new Envelope('x'))
})
test('diagnosis distinguishes previous, landed and unknown commits without unlocking', async (t) => {
  const { make, dir, publish } = await fixture(t)
  await publish('')
  const a = make(''),
    lock = join(dir, 'publish.lock')
  await fs.mkdir(lock)
  const digest = hash(await fs.readFile(join(dir, 'index.json')))
  for (const [parent, target, expected] of [
    [digest, hash('x'), 'parent'],
    ['', digest, 'published'],
    ['', hash('y'), 'unknown'],
  ]) {
    const file = join(lock, 'owner.json'),
      raw = JSON.stringify({ parent, target })
    await fs.writeFile(file, raw)
    assert.equal(await a.diagnoseLock(), expected)
    assert.equal(await fs.readFile(file, 'utf8'), raw)
  }
})
test('credential rotation rolls back failed persistence and only clears owned references after save', async () => {
  const map = new Map<string, string>(),
    store = {
      setSecret: (id: string, v: string) => {
        map.set(id, v)
      },
    }
  const original = {
    secret: 'ink-relay-11111111-2222-3333-4444-555555555555',
    tokenRef: 'unrelated',
  } as Config
  map.set(original.secret, 'old')
  map.set('unrelated', 'other')
  await assert.rejects(
    persistCredentials(
      store,
      original,
      { ...original },
      { secret: 'temporary' },
      async () => {
        throw Error('disk')
      },
    ),
  )
  assert(![...map.values()].includes('temporary'))
  assert.equal(map.get(original.secret), 'old')
  const next = { ...original }
  await persistCredentials(
    store,
    original,
    next,
    { secret: 'new', tokenRef: '' },
    async () => {
      assert.equal(map.get(original.secret), 'old')
    },
  )
  assert.equal(map.get(original.secret), '')
  assert.equal(map.get('unrelated'), 'other')
  assert.equal(map.get(next.secret), 'new')
})
test('virtual-host addressing keeps prefix and signs session token on loopback', async (t) => {
  const headers: string[] = [],
    paths: string[] = [],
    auth: string[] = []
  const server = createServer((req, res) => {
    paths.push(req.url!)
    headers.push(String(req.headers['x-amz-security-token']))
    auth.push(req.headers.authorization!)
    res.writeHead(404)
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const url =
    'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/p/'
  const c = {
    channel: 's3',
    region: 'us-east-1',
    virtualHost: true,
    url,
    user: 'temporary',
    timeout: 5,
    httpGrant: JSON.stringify([url, 'temporary']),
  } as Config
  const d = connect(c, 'local', '', { session: 'test-session' })
  await assert.rejects(d.audit())
  assert.deepEqual(paths, ['/p/safe-sync-v1/index.json'])
  assert.deepEqual(headers, ['test-session'])
  assert.match(auth[0], /SignedHeaders=[^,]*x-amz-security-token/i)
})
test('different selection policy requires approval once and persists it across restart', async (t) => {
  const { make, publish, body, key } = await fixture(t)
  await publish()
  let state: any
  const disk: any = {
    list: () => ['秘密笔记.md'],
    read: async () => body,
    save: async (s: any) => {
      state = s
    },
  }
  const start = () => {
    const engine = new Engine(make(key, { notesOnly: true }), disk, state)
    engine.guard = true
    return engine
  }
  const e = start()
  await e.run()
  assert.match(e.preview!.reason, /范围/)
  e.approved = e.preview!.token
  await e.run()
  assert(state?.policyAck)
  const restart = start()
  await restart.run()
  assert(!restart.preview)
})
import { Archive } from '../src/history'
import { gunzipSync, gzipSync } from 'node:zlib'
test('archive preserves queued deletion and same-content re-creation, even before first write completes', async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'ir-queue-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const a = new Archive(dir, 1048576, 4)
  const bytes = Buffer.from('same')
  await Promise.all([
    a.capture('a.md', bytes),
    a.absent('a.md'),
    a.capture('a.md', bytes),
    a.checkpoint(),
  ])
  const reopened = new Archive(dir, 1048576, 4)
  const { rows } = await reopened.list()
  assert.deepEqual(
    rows.map((r) => !!r.removed),
    [false, true, false],
  )
  assert.equal(reopened.at(rows[1]).length, 0)
  assert.equal(reopened.at(rows[0])[0].id, hash(bytes))
})
test('archive verifies block order, cancellation and refuses pruning when retained blocks are reordered', async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'ir-order-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const start = () => new Archive(dir, 4 * partSize, 1)
  const a = start()
  await a.capture('a.bin', Buffer.from('old'))
  await a.capture(
    'a.bin',
    Buffer.concat([Buffer.alloc(partSize, 1), Buffer.alloc(partSize, 2)]),
    true,
  )
  const c = new AbortController()
  c.abort()
  await assert.rejects(a.verify(c.signal), /abort/i)
  const file = join(dir, 'revisions.gz')
  const rows = JSON.parse(gunzipSync(await fs.readFile(file)).toString())
  rows[1].blocks.reverse()
  const bytes = gzipSync(JSON.stringify(rows))
  await fs.writeFile(file, bytes)
  const b = start()
  await assert.rejects(b.verify(), /校验失败/)
  await assert.rejects(b.prune(), /取消清理/)
  assert.deepEqual(await fs.readFile(file), bytes)
  assert.equal((await fs.readFile(join(dir, hash('old')))).toString(), 'old')
})
import { metadata } from '../src/channels'
test('delayed read-only validation retries once, ignores stale completion and never hides errors', async () => {
  let calls = 0
  let complete!: (value: number) => void
  const delayed = new Promise<number>((resolve) => {
    complete = resolve
  })
  const result = await metadata(async () => (++calls === 1 ? delayed : 42), 10)
  assert.equal(result, 42)
  assert.equal(calls, 2)
  complete(1)
  await assert.rejects(
    metadata(async () => {
      throw Error('denied')
    }, 10),
    /denied/,
  )
  await assert.rejects(
    metadata(() => new Promise(() => {}), 10),
    /超时/,
  )
})
