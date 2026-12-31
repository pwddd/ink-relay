import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { Envelope, generateKey } from '../src/privacy'
import { Dav, hash } from '../src/dav'
import { Round } from '../src/diagnosis'
import http from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
test('browser bundle reads desktop encrypted objects and vice versa without Node globals', () => {
  const result = buildSync({
    stdin: {
      contents:
        "export {Envelope} from './src/privacy';export {hash} from './src/dav';export {Buffer} from 'buffer'",
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: 'browser',
    format: 'cjs',
    inject: ['src/polyfill.ts'],
    alias: Object.fromEntries(
      ['node:http', 'node:https', 'node:crypto', 'node:path', 'aws4'].map(
        (k) => [k, './src/webPlatform.ts'],
      ),
    ),
    write: false,
  })
  const mod = { exports: {} as any }
  new Function('module', 'Buffer', 'require', result.outputFiles[0].text)(
    mod,
    undefined,
    undefined,
  )
  const secret = generateKey(),
    a = new Envelope(secret),
    b = new mod.exports.Envelope(secret)
  for (const data of [
    Buffer.from('你好'),
    Buffer.alloc(0),
    Buffer.alloc(8500000, 7),
  ]) {
    const id = hash(data),
      bytes = mod.exports.Buffer.from(data)
    assert.equal(mod.exports.hash(bytes), id)
    assert.equal(a.name(id), b.name(id))
    assert.deepEqual(
      Buffer.from(b.open(id, mod.exports.Buffer.from(a.seal(id, data)))),
      data,
    )
    assert.deepEqual(a.open(id, Buffer.from(b.seal(id, bytes))), data)
  }
})
test('lost MKCOL response checks Depth 0 without replaying create, retries only safe reads', async (t) => {
  let roots = 0,
    probes = 0,
    reads = 0
  const server = http
    .createServer((req, res) => {
      if (req.method === 'PROPFIND') {
        assert.equal(req.headers.depth, '0')
        if (++probes === 1) {
          res.writeHead(503)
          res.end()
          return
        }
        res.writeHead(207)
        res.end('<D:collection/>')
        return
      }
      if (req.url === '/safe-sync-v1/') {
        roots++
        return
      }
      if (req.method === 'MKCOL') reads++
      res.writeHead(401)
      res.end()
    })
    .listen(0, '127.0.0.1')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const dav = new Dav(
    url,
    'personal',
    'secret',
    180,
    false,
    true,
    JSON.stringify([url, 'personal']),
  )
  const round = (dav.round = new Round(dav.stats))
  await assert.rejects(dav.read(false), /独占/)
  assert.equal(roots, 1)
  assert.equal(probes, 2)
  assert.equal(reads, 3)
  const summary = round.finish('未完成', 0, 0)
  assert.equal(summary.retries, 1)
  assert.equal(summary.probes, 1)
  assert.doesNotMatch(JSON.stringify(summary), /personal|secret|127\.0|probe-/)
})
