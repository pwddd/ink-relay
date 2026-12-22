import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { candidates } from '../src/presence'
test('server clock expiry excludes crashed, self and unrelated files', () => {
  const now = Date.parse('2026-01-01T10:00:00Z')
  const self = randomUUID() + '.json',
    peer = randomUUID() + '.json'
  const row = (name: string, age: number) =>
    `<d:response><d:href>/remote/live/${name}</d:href><d:propstat><d:prop><d:getlastmodified>${new Date(now - age).toUTCString()}</d:getlastmodified></d:prop></d:propstat></d:response>`
  const xml = `<d:multistatus xmlns:d="DAV:">${row(self, 0)}${row(peer, 17000)}${row(randomUUID() + '.json', 18000)}${row('note.md', 0)}</d:multistatus>`
  assert.deepEqual(candidates(xml, now, self), [peer])
  assert.deepEqual(candidates(xml, now + 1000, self), [])
  assert.throws(() => candidates(xml, NaN, self))
  assert.throws(() => candidates('<html/>', now, self))
  assert.throws(() => candidates('<!DOCTYPE x>' + xml, now, self))
})
import { Presence } from '../src/presence'
import { Dav, hash } from '../src/dav'
test('rapid reconnect filters own stale session and keeps newest peer independently of GET order', async () => {
  const now = Date.now(),
    own = randomUUID(),
    peer = randomUUID()
  const entries = [own, peer, peer].map((device, i) => ({
    device,
    name: randomUUID() + '.json',
    alias: ['self', 'old', 'new'][i],
  }))
  const xml =
    '<d:multistatus xmlns:d="DAV:">' +
    entries
      .map(
        ({ name }, i) =>
          '<d:response><d:href>/live/' +
          name +
          '</d:href><d:getlastmodified>' +
          new Date(now - (2 - i) * 3000).toUTCString() +
          '</d:getlastmodified></d:response>',
      )
      .join('') +
    '</d:multistatus>'
  let deletes = 0
  const live = new Presence(
    {
      live: async (method: string, name: string) => {
        if (method === 'DELETE') deletes++
        if (method === 'PROPFIND')
          return { data: Buffer.from(xml), date: new Date(now).toUTCString() }
        if (method === 'GET') {
          const e = entries.find((x) => x.name === name)!
          if (e.alias === 'old') await new Promise((r) => setTimeout(r, 20))
          return {
            status: 200,
            data: Buffer.from(
              JSON.stringify({ ...e, note: hash('a.md'), phase: '输入中' }),
            ),
          }
        }
      },
    } as unknown as Dav,
    own,
  )
  const peers = await live.update('A.md', { alias: 'Alice', phase: '输入中' })
  assert.deepEqual(
    peers.map((x) => x.alias),
    ['new'],
  )
  assert.equal(live.online.length, 1)
  await live.leave()
  assert.equal(deletes, 1)
})
