import { Dav, hash, Contention } from '../src/dav'
import { generateKey } from '../src/privacy'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
const url = process.env.IR_NAS_BRIDGE!
if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{32}\/$/.test(url))
  throw Error('lab only')
const key = generateKey()
const make = (secret = key) =>
  new Dav(
    url,
    'lab',
    'temp',
    30000,
    true,
    true,
    JSON.stringify([url, 'lab']),
  ).configure(true, secret)
async function run() {
  const a = make(),
    b = make(),
    c = make()
  await a.test()
  const seed = await a.read(false)
  assert.equal(seed.tag, '')
  const big = randomBytes(9 * 1048576 + 19)
  const id = hash(big)
  async function* cut() {
    yield big.subarray(0, 8388608)
    throw Error('intentional interruption')
  }
  await assert.rejects(a.upload(id, big.length, cut()), /intentional/)
  assert.equal((await a.read(false)).tag, '')
  await a.put(big)
  assert(a.stats.reused >= 8388608)
  await a.commit(
    {
      ...seed.index,
      versions: [
        { path: '文档/🧭.bin', time: Date.now(), bytes: big.length, hash: id },
      ],
    },
    '',
  )
  for (const client of [b, c]) assert.deepEqual(await client.get(id, true), big)
  console.log(
    '9MiB+19 encrypted interrupted transfer, resumed, 2 independent downloads byte-equal',
  )
  await assert.rejects(make(generateKey()).test(), /密钥/)
  console.log('wrong key rejected')
  const clients = [a, b, c]
  for (let n = 0; n < 8; n++) {
    const proposed = await Promise.all(
      clients.map(async (d, i) => {
        const { tag, index } = await d.read(true)
        const data = Buffer.from('中文 👋 ' + n + ' ' + i + '\r\n')
        await d.put(data)
        return {
          tag,
          index: {
            ...index,
            versions: [
              ...index.versions,
              { time: Date.now(), path: '并发.md', hash: hash(data) },
            ],
          },
          data,
        }
      }),
    )
    const result = await Promise.allSettled(
      clients.map((d, i) => d.commit(proposed[i].index, proposed[i].tag)),
    )
    assert.equal(result.filter((r) => r.status === 'fulfilled').length, 1)
    for (const r of result)
      if (r.status === 'rejected') assert(r.reason instanceof Contention)
    const next = await make().audit()
    assert.equal(next.versions.length, n + 2)
    const winner = proposed[result.findIndex((r) => r.status === 'fulfilled')]
    assert.deepEqual(next, winner.index)
    for (const { data } of proposed)
      assert.deepEqual(await c.get(hash(data), true), data)
    console.log(
      'round',
      n + 1,
      'exactly one winner; 3 immutable candidate objects intact',
    )
  }
  assert.equal((await make().audit()).versions.length, 9)
  const raw = await fetch(url + 'safe-sync-v1/index.json')
  const content = Buffer.from(await raw.arrayBuffer())
  assert.equal(content.subarray(0, 10).toString(), 'INKRELAY1\0')
  assert(!content.includes('并发.md'))
  console.log('cold audit 9 versions, encrypted head checked')
}
run().catch((e) => {
  console.error(e.stack)
  process.exitCode = 1
})
