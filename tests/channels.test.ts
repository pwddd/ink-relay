import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer, AddressInfo } from 'node:net'
import { once } from 'node:events'
import { sign } from 'aws4'
import { connect } from '../src/channels'
import { hash, Contention } from '../src/dav'
import type { Config } from '../src/main'
import { randomUUID } from 'node:crypto'

async function roundtrip(c: Config, vault: string) {
  const make = () => connect(c, 'localtest', vault)
  const a = make(),
    b = make()
  await a.test()
  const text = Buffer.from('hello')
  await a.put(text)
  const init = await a.read(false)
  const v = { path: '中文.md', time: 1, hash: hash(text) }
  await a.commit({ ...init.index, versions: [v] }, '')
  const x = await a.read(true),
    y = await b.read(true)
  assert.deepEqual(await b.get(v.hash), text)
  const race = await Promise.allSettled(
    [a, b].map((d, i) =>
      d.commit(
        { ...x.index, versions: [v, { ...v, path: i + '.md' }] },
        i ? y.tag : x.tag,
      ),
    ),
  )
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1)
  assert(
    race.some((r) => r.status === 'rejected' && r.reason instanceof Contention),
  )
  assert.equal((await make().audit()).versions.length, 2)
  const data = Buffer.alloc(8388633, 7)
  await b.put(data)
  assert.deepEqual(await a.get(hash(data)), data)
  await a.read(true)
  await a.read(true)
  assert(a.stats.skipped > 0)
}
test('folder backend: isolation, locks, conditional writes, contention and chunks', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'ink-folder-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const vault = join(root, 'vault'),
    url = join(root, 'repo')
  for (const dir of [vault, url, join(vault, 'nested')]) await fs.mkdir(dir)
  const c = { channel: 'folder', url } as Config
  for (const location of [vault, root, join(vault, 'nested'), 'relative'])
    await assert.rejects(connect({ ...c, url: location }, '', vault).test())
  await roundtrip(c, vault)
})
test(
  'local S3 emulator: probe, stale writer, 304, independently verified multipart data',
  { timeout: 90000 },
  async (t) => {
    const server = createServer().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = (server.address() as AddressInfo).port
    server.close()
    await once(server, 'close')
    const child = spawn(
      'uv',
      [
        'tool',
        'run',
        '--from',
        'moto[server]==5.1.22',
        'moto_server',
        '-H',
        '127.0.0.1',
        '-p',
        String(port),
      ],
      { stdio: 'ignore' },
    )
    t.after(() => {
      child.kill()
    })
    const host = '127.0.0.1:' + port,
      base = 'http://' + host
    for (let i = 0; i < 150; i++) {
      if (child.exitCode !== null) throw Error('local S3 simulator failed')
      if (await fetch(base).catch(() => null)) break
      await new Promise((r) => setTimeout(r, 100))
    }
    const path = '/ink-' + randomUUID(),
      region = 'us-east-1',
      user = 'test'
    const headers = sign(
      { host, path, method: 'PUT', region, service: 's3' },
      { accessKeyId: user, secretAccessKey: 'localtest' },
    ).headers
    assert.equal(
      (
        await fetch(base + path, {
          method: 'PUT',
          headers: headers as Record<string, string>,
        })
      ).status,
      200,
    )
    const url = base + path + '/private'
    await roundtrip(
      {
        channel: 's3',
        url,
        user,
        region,
        timeout: 15,
        httpGrant: JSON.stringify([url, user]),
      } as Config,
      '',
    )
  },
)
