import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connectionHelp } from '../src/connection'
import { Dav } from '../src/dav'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'

test('connection feedback distinguishes access failures, suppresses credentials and avoids unsafe fallback', () => {
  for (const [failure, expected] of [
    ['HTTP 401', '登录失败'],
    ['HTTP 403', '访问被拒绝'],
    ['HTTP 404', '找不到目录'],
    ['HTTP 507', '空间不足'],
    ['HTTP 200', '网页登录地址'],
    ['HTTP 301', 'WebDAV'],
    ['SELF_SIGNED_CERT_IN_CHAIN', '证书'],
    ['ECONNREFUSED', '端口'],
    ['ETIMEDOUT', '网络'],
    ['ENOTFOUND', '域名'],
    ['HTTP 423', '占用'],
    ['HTTP 503', '暂时不可用'],
    ['HTTP 429', '稍后重试'],
    ['HTTP 未授权', 'HTTPS'],
    ['需要强 ETag', '并发写入'],
    ['缺少密码', '密码'],
    ['缺少账号', '账号'],
    ['恢复密钥不匹配', '恢复密钥'],
  ]) {
    const err = Error(
      failure + ' https://private:never-display@example.invalid/test',
    )
    const r = connectionHelp(err, false, 'access', 'webdav')
    assert(r.message.includes(expected), failure + ' ' + r.message)
    assert(!r.message.includes('never-display'))
    assert(!r.compatible)
    assert(
      !connectionHelp(err, true, 'access', 'webdav').message.includes(
        'never-display',
      ),
    )
  }
  assert.equal(
    connectionHelp('HTTP 200', false, 'access', 'webdav').code,
    undefined,
  )
  assert(!connectionHelp('忽略条件写入', false, 'write', 's3').compatible)
})

test('a server accepting overwrite despite preconditions fails at write stage, cleans probe and offers explicit opt-in only', async (t) => {
  const methods: string[] = []
  let created = false
  const s = createServer((req, res) => {
    methods.push(req.method!)
    const send = (status: number) => {
      res.writeHead(status, { etag: '"one"' })
      res.end('a')
    }
    if (req.url?.endsWith('index.json')) return send(500)
    if (req.method === 'PROPFIND') return send(207)
    if (req.method === 'MKCOL') {
      if (!req.url?.includes('probe-')) return send(405)
      if (created) return send(405)
      created = true
      return send(201)
    }
    if (req.method === 'DELETE') return send(204)
    send(200)
  }).listen(0, '127.0.0.1')
  await once(s, 'listening')
  t.after(() => {
    s.close()
    s.closeAllConnections()
  })
  const url = 'http://127.0.0.1:' + (s.address() as AddressInfo).port + '/'
  const dav = new Dav(
    url,
    'a',
    'b',
    2000,
    false,
    true,
    JSON.stringify([url, 'a']),
  )
  const stages: string[] = []
  await assert.rejects(
    dav.test((step) => stages.push(step)),
    (err) => {
      assert(connectionHelp(err, false, 'write', 'webdav').compatible)
      return true
    },
  )
  assert.deepEqual(stages, ['access', 'write'])
  assert.equal(methods.at(-1), 'DELETE')
  assert.equal(methods.filter((x) => x === 'PUT').length, 2)
  dav.close()
})

test('probe deletion failure and unreadable existing history both prevent a false success', async (t) => {
  let baseCreated = false,
    deny = true,
    value = 'a'
  const server = createServer((req, res) => {
    const send = (status: number, data = '') => {
      res.writeHead(status, { etag: '"' + value + '"' })
      res.end(data)
    }
    if (req.method === 'PROPFIND') return send(207)
    if (req.method === 'MKCOL') {
      if (!req.url?.includes('probe-') || baseCreated) return send(405)
      baseCreated = true
      return send(201)
    }
    if (req.method === 'DELETE') {
      if (req.url?.endsWith('/')) {
        baseCreated = false
        return send(204)
      }
      return send(deny ? 403 : 204)
    }
    if (req.method === 'PUT') {
      value = req.headers['if-none-match'] ? 'a' : 'd'
      return send(201)
    }
    if (req.url?.endsWith('index.json')) return send(200, '{"format":2}')
    send(200, value)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/'
  const dav = new Dav(
    url,
    'a',
    'b',
    2000,
    true,
    true,
    JSON.stringify([url, 'a']),
  )
  await assert.rejects(dav.test(), /无法清理测试文件 HTTP 403/)
  deny = false
  await assert.rejects(dav.test(), /索引分段异常/)
  dav.close()
})
