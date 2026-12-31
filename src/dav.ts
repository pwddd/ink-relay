import { preference } from './preferences'
export { preference }
import { blocksOf } from './journal'
import { createHash as streamHash } from 'node:crypto'
import { Envelope } from './privacy'
import { sign } from 'aws4'
import type { Transport, ResponseData } from './channels'
import { Journal, parse, partSize, maxFile } from './journal'
import type { StorageBackend, PartCache } from './storage'
import { createHash, randomUUID } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'

export const hash = (b: Buffer | string) =>
  createHash('sha256').update(b).digest('hex')
export const limit = 64 * 1024 * 1024
export interface Version {
  deleted?: true
  movedTo?: string
  fileId?: string
  bytes?: number
  device?: string
  path: string
  hash: string
  time: number
}
export interface Index {
  id: string
  versions: Version[]
}
export const digest = (versions: Version[]) => hash(JSON.stringify(versions))
export const validHash = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
export const copies = 'WebDAV-Recovery'
export function safe(p: string) {
  return (
    typeof p === 'string' &&
    p.length > 0 &&
    p.length < 4096 &&
    p
      .split('/')
      .every(
        (s) =>
          s.length > 0 &&
          s.trim() === s &&
          !s.startsWith('.') &&
          !/[\\:*?"<>|\x00-\x1f]/.test(s) &&
          !s.endsWith('.') &&
          !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s),
      ) &&
    p.split('/')[0].toLowerCase() !== copies.toLowerCase()
  )
}
// The journal can describe opt-in files even when this device excludes them.
export function syncPath(p: string) {
  if (typeof p !== 'string') return false
  if (
    /(?:^|\/)plugins\/ink-relay(?:\/|$)/i.test(p) &&
    p.split('/').some((s) => s.startsWith('.'))
  )
    return false
  if (safe(p) || preference(p)) return true
  if (p.length >= 4096 || !p.includes('.')) return false
  const parts = p.split('/')
  for (const s of parts) {
    if (!s.startsWith('.')) continue
    if (
      s === '.' ||
      s === '..' ||
      s.endsWith('.') ||
      /^\.(?:obsidian|git|svn|hg|trash|ssh|gnupg|aws|env|npmrc|netrc|credentials|config|vscode|idea|github|ds_store|sync-|_|stfolder|stversions)/i.test(
        s,
      )
    )
      return false
  }
  return safe(
    parts
      .map((s) => (s.startsWith('.') ? 'hidden-' + s.slice(1) : s))
      .join('/'),
  )
}
export const key = (p: string) => p.normalize('NFC').toLowerCase()
export function heads(index: Index) {
  if (
    !index ||
    typeof index.id !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(index.id) ||
    !Array.isArray(index.versions)
  )
    throw Error('远端索引格式异常')
  const result = new Map<string, Version>()
  const names = new Map<string, string>()
  for (const v of index.versions) {
    if (
      (v.bytes !== undefined &&
        (!Number.isSafeInteger(v.bytes) || v.bytes < 0 || v.bytes > maxFile)) ||
      (v.deleted !== undefined && v.deleted !== true) ||
      (v.movedTo !== undefined &&
        (!v.deleted ||
          !syncPath(v.movedTo) ||
          key(v.movedTo) === key(v.path))) ||
      (v.fileId !== undefined && !validHash(v.fileId)) ||
      (v.device !== undefined &&
        (typeof v.device !== 'string' || v.device.length > 64)) ||
      !syncPath(v.path) ||
      !validHash(v.hash) ||
      !Number.isSafeInteger(v.time)
    )
      throw Error('索引条目异常')
    const k = key(v.path)
    if (names.has(k) && names.get(k) !== v.path)
      throw Error('索引路径冲突 ' + v.path)
    names.set(k, v.path)
    const old = result.get(v.path)
    if (v.deleted && (!old || old.deleted || old.hash !== v.hash))
      throw Error('删除索引异常')
    result.set(v.path, v)
  }
  return result
}

export class Contention extends Error {}
export class Dav implements StorageBackend {
  private journal = new Journal()
  private raw?: Buffer
  upgrade = false
  parts?: PartCache
  urgent = () => false
  maxBytes = maxFile
  round?: import('./diagnosis').Round
  lan?: PartCache
  group(suffix: string) {
    if (suffix)
      this.url.pathname = this.url.pathname.replace(
        /safe-sync-v1\/$/,
        'safe-sync-v1' + suffix + '/',
      )
    return this
  }
  private async cached(id: string) {
    if (!this.lan) return
    const data = await this.lan.part(id).catch(() => undefined)
    if (data && hash(data) === id) {
      this.stats.reused += data.length
      if (this.round) this.round.lan += data.length
      return data
    }
  }
  private share(id: string, b: Buffer) {
    if (this.lan) void this.lan.storePart(id, b).catch(() => {})
  }
  stats = { requests: 0, received: 0, sent: 0, skipped: 0, reused: 0 }

  private url: URL
  private auth: string
  private signing?: {
    accessKeyId: string
    secretAccessKey: string
    sessionToken?: string
  }
  envelope?: Envelope
  policy?: string
  remotePolicy?: string
  owner = ''

  configure(encrypted: boolean, secret: string, session?: string) {
    if (encrypted) this.envelope = new Envelope(secret)
    if (session && this.signing) this.signing.sessionToken = session
    return this
  }
  rate = 0
  private nextTransfer = 0
  private async throttle(bytes: number) {
    if (!this.rate || !bytes) return
    this.nextTransfer =
      Math.max(Date.now(), this.nextTransfer) + (bytes * 1000) / this.rate
    const until = this.nextTransfer
    while (until > Date.now()) {
      this.controller.signal.throwIfAborted()
      await new Promise((r) => setTimeout(r, Math.min(250, until - Date.now())))
    }
  }
  private checked = false
  private cache?: { tag: string; index: Index }
  private controller = new AbortController()
  close() {
    this.controller.abort()
  }
  constructor(
    url: string,
    user: string,
    password: string,
    private timeout = 60000,
    private directoryLockMode = false,
    public segmented = false,
    httpGrant = '',
    private transport?: Transport,
  ) {
    this.url = new URL(url)
    if (
      !['http:', 'https:'].includes(this.url.protocol) ||
      this.url.username ||
      this.url.password ||
      this.url.search ||
      this.url.hash
    )
      throw Error('请使用无凭据、无参数的 WebDAV 目录地址')
    if (
      this.url.protocol === 'http:' &&
      httpGrant !== JSON.stringify([url, user])
    )
      throw Error(
        'HTTP 未授权，请使用 HTTPS 或在「连接」页中确认明文传输风险。',
      )
    this.url.pathname = this.url.pathname.replace(/\/*$/, '/') + 'safe-sync-v1/'
    if (transport?.region)
      this.signing = { accessKeyId: user, secretAccessKey: password }
    this.auth = 'Basic ' + Buffer.from(user + ':' + password).toString('base64')
  }
  private async request(
    method: string,
    name: string,
    headers: Record<string, string> = {},
    body?: Buffer,
    cleanup = false,
  ) {
    const protectedObject =
      name === 'index.json' || /^(?:parts-)?[a-f0-9]{64}(?:\.json)?$/.test(name)
    const env = protectedObject ? this.envelope : undefined
    const op =
      method +
      ' ' +
      (!name
        ? '目录'
        : name === 'index.json'
          ? '索引'
          : protectedObject
            ? '内容'
            : name.startsWith('live/')
              ? '在线状态'
              : '写入保护')
    const send = () => {
      if (this.round)
        this.round.operations[op] = (this.round.operations[op] || 0) + 1
      return this.wire(
        method,
        env ? env.name(name) : name,
        headers,
        env && body ? env.seal(name, body) : body,
        cleanup,
      )
    }
    const retryable =
      !cleanup &&
      (!this.transport?.folder || this.transport.mobile) &&
      (method === 'GET' || method === 'PROPFIND') &&
      !name.startsWith('live/')
    let result: ResponseData | undefined
    try {
      result = await send()
    } catch (e) {
      if (
        !retryable ||
        !/超时|EAI_AGAIN|ECONNRESET|ETIMEDOUT|socket hang up/i.test(String(e))
      )
        throw e
    }
    if (!result || (retryable && [502, 503, 504].includes(result.status))) {
      this.controller.signal.throwIfAborted()
      if (this.round) this.round.retries++
      await new Promise((r) => setTimeout(r, 180 + Math.random() * 240))
      result = await send()
    }
    if (method === 'GET' && result.status === 200 && protectedObject) {
      if (env) result.data = env.open(name, result.data)
      else if (name === 'index.json' && Envelope.wrapped(result.data))
        throw Error('远端已加密，请填写恢复密钥')
    }
    return result
  }
  private async wire(
    method: string,
    name: string,
    headers: Record<string, string> = {},
    body?: Buffer,
    cleanup = false,
  ) {
    if (!cleanup) this.controller.signal.throwIfAborted()
    if (this.transport?.folder) {
      this.stats.requests++
      this.stats.sent += body?.length ?? 0
      const r = await this.transport.folder.request(method, name, headers, body)
      this.stats.received += r.data.length
      return r
    }
    if (this.signing) {
      if (method === 'MKCOL' && !name)
        return { status: 405, data: Buffer.alloc(0) } as ResponseData
      if (name.endsWith('/')) name = name.slice(0, -1) + '.mutex'
      if (method === 'MKCOL') {
        method = 'PUT'
        headers = { 'If-None-Match': '*' }
        body ??= Buffer.from('lock')
      }
    }
    const target = new URL(name, this.url)
    const payload = /^([a-f0-9]{64}|parts-)/.test(name)
    if (payload && body) await this.throttle(body.length)
    const requestHeaders: Record<string, string> = {
      'Cache-Control': 'no-cache',
      ...headers,
    }
    if (body) {
      requestHeaders['Content-Length'] = String(body.length)
      requestHeaders['Content-Type'] = 'application/octet-stream'
    }
    if (this.signing)
      Object.assign(
        requestHeaders,
        sign(
          {
            host: target.host,
            path: target.pathname,
            service: 's3',
            region: this.transport!.region,
            method,
            headers: requestHeaders,
            body,
          },
          this.signing,
        ).headers,
      )
    else requestHeaders.Authorization = this.auth
    const result = await new Promise<ResponseData>((resolve, reject) => {
      this.stats.requests++
      this.stats.sent += body?.length ?? 0
      const client = this.url.protocol === 'https:' ? https : http
      const req = client.request(
        target,
        {
          method,
          signal: cleanup ? undefined : this.controller.signal,
          headers: requestHeaders,
        },
        (res) => {
          const parts: Buffer[] = []
          let size = 0
          res.on('error', reject)
          res.on('data', (b: Buffer) => {
            this.stats.received += b.length
            size += b.length
            if (size > limit + (this.envelope ? 64 : 0))
              res.destroy(Error('响应超过 64 MiB'))
            else parts.push(b)
          })
          res.on('end', () =>
            resolve({
              status: res.statusCode!,
              tag: res.headers.etag,
              date: res.headers.date,
              data: Buffer.concat(parts),
            }),
          )
        },
      )
      const fail = () => req.destroy(Error('WebDAV 超时'))
      const timer = setTimeout(fail, Math.min(5000, this.timeout))
      req.on('socket', (s) => {
        if (!s.connecting) clearTimeout(timer)
        else s.once('connect', () => clearTimeout(timer))
      })
      const delay = payload
        ? this.timeout
        : Math.min(
            this.timeout,
            name.startsWith('live/')
              ? 4500
              : name === 'index.json'
                ? 10000
                : 8000,
          )
      req.setTimeout(delay, fail)
      const deadline = payload ? undefined : setTimeout(fail, delay)
      req.on('close', () => {
        clearTimeout(timer)
        clearTimeout(deadline)
      })
      req.on('error', reject)
      req.end(body)
    })
    if (
      this.signing &&
      name.endsWith('.mutex') &&
      method === 'PUT' &&
      result.status === 200
    )
      result.status = 201
    if (payload && result.data.length) await this.throttle(result.data.length)
    return result
  }
  async live(
    method: 'PROPFIND' | 'PUT' | 'MKCOL' | 'GET' | 'DELETE',
    name: string,
    body?: Buffer,
  ) {
    if (name && !/^[a-f0-9-]{36}\.json$/.test(name)) throw Error('非法会话名')
    const r = await this.request(
      method,
      'live/' + name,
      method === 'PROPFIND' ? { Depth: '1' } : {},
      body,
      method === 'DELETE',
    )
    const statuses = {
      PROPFIND: [207],
      PUT: [200, 201, 204],
      GET: [200, 404],
      DELETE: [200, 204, 404],
      MKCOL: [201, 405, 403],
    }
    this.expect(r.status, ...statuses[method])
    return r
  }
  async test(progress?: (step: 'access' | 'write' | 'history') => void) {
    progress?.('access')
    if (!this.transport || this.transport.mobile) {
      const response = await this.request('PROPFIND', '../', { Depth: '0' })
      this.expect(response.status, 207)
    }
    progress?.('write')
    await this.prepare()
    progress?.('history')
    const head = await this.request('GET', 'index.json')
    this.expect(head.status, 200, 404)
    if (head.status === 200) {
      const header = this.journal.header(head.data)
      this.strong(head.tag)
      if (header.format === undefined) heads(header)
    }
  }
  private expect(status: number, ...allowed: number[]) {
    if (!allowed.includes(status))
      throw Error(
        (this.signing
          ? 'S3'
          : this.transport?.folder && !this.transport.mobile
            ? 'Folder'
            : 'WebDAV') +
          ' HTTP ' +
          status,
      )
  }
  private strong(tag?: string) {
    if (!tag || !/^"[^"]+"$/.test(tag)) throw Error('需要强 ETag')
    return tag
  }
  // Only probe an isolated resource. Never test preconditions on user data.
  private async prepare() {
    this.checked = false
    // Some WebDAV servers briefly lock the shared namespace during concurrent starts.
    // Retry only a definitive Locked on the container, never the publish lock.
    const ensure = async () => {
      try {
        return await this.request('MKCOL', '')
      } catch (e) {
        if (
          (this.transport && !this.transport.mobile) ||
          !/超时|ETIMEDOUT|ECONNRESET|socket hang up/i.test(String(e))
        )
          throw e
        if (this.round) this.round.probes++
        const probe = await this.request('PROPFIND', '', { Depth: '0' })
        if (
          probe.status !== 207 ||
          !/<(?:[\w.-]+:)?collection[\s/>]/i.test(probe.data.toString())
        )
          throw e
        return { status: 405 }
      }
    }
    let root = await ensure()
    for (
      let i = 0;
      root.status === 423 &&
      (!this.transport || this.transport.mobile) &&
      i < 4;
      i++
    ) {
      await new Promise((resolve) =>
        setTimeout(resolve, (60 + Math.random() * 60) * 2 ** i),
      )
      root = await ensure()
    }
    if (root.status === 423) throw Error('同步根目录锁占用，请稍后重试')
    this.expect(root.status, 201, 405, 403)
    const name = 'probe-' + randomUUID()
    const put = (h: Record<string, string>, s: string) =>
      this.request('PUT', name, h, Buffer.from(s))
    const dir = name + '/'
    const attempts = await Promise.all([
      this.request('MKCOL', dir),
      this.request('MKCOL', dir),
      this.request('MKCOL', dir),
    ])
    if (attempts.some((r) => r.status === 201))
      this.expect((await this.request('DELETE', dir)).status, 200, 204)
    if (
      attempts.filter((r) => r.status === 201).length !== 1 ||
      !attempts.every((r) => [201, 403, 405, 409, 412, 423].includes(r.status))
    )
      throw Error('服务器不支持独占创建同步锁 ' + attempts.map((r) => r.status))
    const create = { 'If-None-Match': '*' }
    this.expect((await put(create, 'a')).status, 201, 200, 204)
    let passed = false
    try {
      const initial = await this.request('GET', name)
      this.expect(initial.status, 200)
      const tag = this.strong(initial.tag)
      if (this.directoryLockMode) {
        this.expect((await put({}, 'd')).status, 200, 201, 204)
        const next = await this.request('GET', name)
        this.expect(next.status, 200)
        if (this.strong(next.tag) === tag || next.data.toString() !== 'd')
          throw Error('服务器快速更新检查失败')
        passed = true
        return
      }
      const rejected = (status: number) => {
        if (status >= 200 && status < 300)
          throw Error('服务器忽略条件写入，无法防止覆盖')
        this.expect(status, 412)
      }
      rejected((await put(create, 'b')).status)
      rejected((await put({ 'If-Match': '"wrong"' }, 'c')).status)
      this.expect((await put({ 'If-Match': tag }, 'd')).status, 200, 204)
      const next = await this.request('GET', name)
      this.expect(next.status, 200)
      if (this.strong(next.tag) === tag || next.data.toString() !== 'd')
        throw Error('服务器 ETag 无法区分同长度快速更新')
      rejected((await put({ 'If-Match': tag }, 'e')).status)
      passed = true
    } finally {
      const cleanup = await this.request('DELETE', name).catch(() => undefined)
      if (passed) {
        if (!cleanup || ![200, 204].includes(cleanup.status))
          throw Error(
            '无法清理测试文件' + (cleanup ? ' HTTP ' + cleanup.status : ''),
          )
        this.checked = true
      }
    }
  }
  async read(known: boolean) {
    if (!this.checked) await this.prepare()
    const r = await this.request(
      'GET',
      'index.json',
      this.cache ? { 'If-None-Match': this.cache.tag } : {},
    )
    if (r.status === 304 && this.cache) {
      this.stats.skipped++
      return this.cache
    }
    if (r.status === 404 && !known && !this.cache) {
      return { tag: '', index: { id: randomUUID(), versions: [] } as Index }
    }
    this.expect(r.status, 200)
    const header = parse(r.data)
    this.remotePolicy = validHash(header.policy) ? header.policy : undefined
    if (header.format === 2) this.segmented = true
    this.upgrade = this.segmented && !header.format
    const index: Index = await this.journal.decode(r.data, async (id) => {
      const prior = await this.parts?.part(id).catch(() => undefined)
      if (prior && hash(prior) === id) {
        this.stats.reused += prior.length
        return prior
      }
      const bytes = await this.object(id)
      if (bytes.length <= partSize)
        await this.parts?.storePart(id, bytes).catch(() => {})
      return bytes
    })
    this.raw = r.data
    heads(index)
    return (this.cache = { tag: this.strong(r.tag), index })
  }
  async diagnoseLock() {
    const r = await this.request(
      'GET',
      this.signing ? 'publish.lock/' : 'publish.lock/owner.json',
    )
    if (r.status === 404) return 'unknown'
    this.expect(r.status, 200)
    const meta = parse(
      this.envelope ? this.envelope.open('lock', r.data) : r.data,
    )
    if (!validHash(meta.target)) return 'unknown'
    const head = await this.request('GET', 'index.json')
    this.expect(head.status, 200, 404)
    const current = head.status === 404 ? '' : hash(head.data)
    return current === meta.target
      ? 'published'
      : current === meta.parent
        ? 'parent'
        : 'unknown'
  }
  async commit(index: Index, tag: string) {
    const body = this.segmented
      ? await this.journal.encode(index, (b) => this.putObject(b), this.policy)
      : Buffer.from(JSON.stringify(index))
    if (body.length > limit) throw Error('索引超过 64 MiB')
    // Some DAV servers accept two simultaneous If-Match writes. Serialize
    // only the index publish and re-read its parent inside the critical section.
    const lock = 'publish.lock/'
    const info = Buffer.from(
      JSON.stringify({
        device: this.owner,
        operation: randomUUID(),
        time: Date.now(),
        parent: tag && this.raw ? hash(this.raw) : '',
        target: hash(body),
      }),
    )
    const record = this.owner
      ? (this.envelope?.seal('lock', info) ?? info)
      : undefined
    const acquired = await this.request(
      'MKCOL',
      lock,
      {},
      this.signing ? record : undefined,
    )
    if ([403, 405, 409, 412, 423].includes(acquired.status))
      throw new Contention(
        '提交锁占用，稍后重新比较。持续占用请检查 publish.lock',
      )
    this.expect(acquired.status, 201)
    let release = true
    try {
      if (record && !this.signing)
        this.expect(
          (
            await this.request(
              'PUT',
              lock + 'owner.json',
              { 'If-None-Match': '*' },
              record,
            )
          ).status,
          200,
          201,
          204,
        )
      const parent = await this.request('GET', 'index.json')
      if (tag) {
        this.expect(parent.status, 200)
        if (parent.tag !== tag)
          throw new Contention('其他设备已提交，稍后重新比较')
        if (!this.raw?.equals(parent.data)) throw Error('提交前索引校验失败')
        const old: Index = await this.journal.decode(parent.data, (id) =>
          this.object(id),
        )
        if (
          old.id !== index.id ||
          (this.upgrade
            ? old.versions.length > index.versions.length
            : old.versions.length >= index.versions.length) ||
          digest(old.versions) !==
            digest(index.versions.slice(0, old.versions.length))
        )
          throw Error('提交前索引校验失败')
        if (this.directoryLockMode || this.upgrade) {
          // Store the exact prior index under its content address, then verify
          // the parent again while the exclusive directory is still held.
          await this.putObject(parent.data)
          const latest = await this.request('GET', 'index.json')
          if (
            latest.status !== 200 ||
            latest.tag !== tag ||
            !latest.data.equals(parent.data)
          )
            throw new Contention('索引在持锁期间发生变化')
        }
      } else if (parent.status !== 404) {
        this.expect(parent.status, 200)
        throw new Contention('其他设备已初始化，稍后重新比较')
      }
      this.cache = undefined
      let result
      try {
        result = await this.request(
          'PUT',
          'index.json',
          this.directoryLockMode
            ? {}
            : tag
              ? { 'If-Match': tag }
              : { 'If-None-Match': '*' },
          body,
        )
        if (result.status === 408 || result.status >= 500)
          throw Error('提交响应不确定')
      } catch {
        // A timed out PUT may still execute on the server. Never let another
        // writer enter unless the exact submitted bytes are observable.
        release = false
        const observed = await this.request(
          'GET',
          'index.json',
          {},
          undefined,
          true,
        )
        if (observed.status !== 200 || !observed.data.equals(body))
          throw Error('提交结果未知，保留 publish.lock，请检查服务器')
        release = true
        return
      }
      if (result.status === 412)
        throw new Contention('其他设备已提交，稍后重新比较')
      this.expect(result.status, 200, 201, 204)
      const latest = await this.read(true)
      if (
        latest.index.id !== index.id ||
        digest(latest.index.versions) !== digest(index.versions)
      )
        throw Error('远端提交校验失败')
      // Keep the exact verified object so the following 304 remains constant-time.
      latest.index = index
    } finally {
      if (release)
        this.expect(
          (await this.request('DELETE', lock, {}, undefined, true)).status,
          200,
          204,
        )
    }
  }
  async audit() {
    const r = await this.request('GET', 'index.json')
    this.expect(r.status, 200)
    const index = await new Journal().decode(r.data, (id) => this.object(id))
    heads(index)
    return index
  }
  private async object(id: string) {
    if (!validHash(id)) throw Error('无效对象名')
    const r = await this.request('GET', id)
    this.expect(r.status, 200)
    if (hash(r.data) !== id) throw Error('远端文件校验失败')
    return r.data
  }
  private async putObject(data: Buffer) {
    if (data.length > limit) throw Error('文件超过 64 MiB')
    const id = hash(data)
    if (this.directoryLockMode) {
      const existing = await this.request('GET', id)
      if (existing.status === 200) {
        if (!existing.data.equals(data))
          throw Error('已有远端对象不一致，拒绝覆盖')
        return
      }
      this.expect(existing.status, 404)
    }
    this.expect(
      (await this.request('PUT', id, { 'If-None-Match': '*' }, data)).status,
      200,
      201,
      204,
      412,
    )
    await this.object(id)
    this.share(id, data)
  }

  async get(id: string, fresh = false): Promise<Buffer> {
    if (!validHash(id)) throw Error('无效对象名')
    const hit = !fresh && (await this.cached(id))
    if (hit && hit.length <= this.maxBytes) return hit
    const original = await this.request('GET', id)
    if (original.status !== 404 || !this.segmented) {
      this.expect(original.status, 200)
      if (!fresh && original.data.length > this.maxBytes)
        throw Error('跳过大文件')
      if (hash(original.data) !== id) throw Error('远端文件校验失败')
      this.share(id, original.data)
      return original.data
    }
    const m = await this.request('GET', 'parts-' + id + '.json')
    this.expect(m.status, 200)
    const { parts, size } = parse(m.data)
    if (
      !Array.isArray(parts) ||
      !Number.isSafeInteger(size) ||
      size <= partSize ||
      size > maxFile ||
      parts.length !== Math.ceil(size / partSize) ||
      !parts.every(validHash)
    )
      throw Error('分块索引异常')
    if (!fresh && size > this.maxBytes) throw Error('跳过大文件')
    const out = Buffer.allocUnsafe(size)
    let offset = 0
    for await (const b of this.blocks(id, parts, size, fresh)) {
      b.copy(out, offset)
      offset += b.length
    }
    return out
  }
  async *download(id: string, size: number) {
    if (
      !validHash(id) ||
      size > this.maxBytes ||
      size > maxFile ||
      size <= partSize
    )
      throw Error('分块大小异常')
    const m = await this.request('GET', 'parts-' + id + '.json')
    if (m.status === 404) {
      yield await this.get(id)
      return
    }
    this.expect(m.status, 200)
    const manifest = parse(m.data)
    if (
      !Array.isArray(manifest.parts) ||
      manifest.size !== size ||
      manifest.parts.length !== Math.ceil(size / partSize) ||
      !manifest.parts.every(validHash)
    )
      throw Error('分块索引异常')
    yield* this.blocks(id, manifest.parts, size, false)
  }
  private async *blocks(
    id: string,
    parts: string[],
    size: number,
    fresh: boolean,
  ) {
    const digest = streamHash('sha256')
    for (const [i, k] of parts.entries()) {
      if (!fresh && this.urgent()) throw Error('优先同步当前笔记')
      let b = fresh ? undefined : await this.parts?.part(k)
      if (!b || hash(b) !== k) {
        b = (!fresh && (await this.cached(k))) || (await this.object(k))
        if (!fresh) this.share(k, b)
        if (!fresh) await this.parts?.storePart(k, b)
      } else this.stats.reused += b.length
      if (b.length !== Math.min(partSize, size - i * partSize))
        throw Error('分块校验失败')
      digest.update(b)
      yield b
    }
    if (digest.digest('hex') !== id) throw Error('远端文件校验失败')
  }
  async put(data: Buffer) {
    if (!this.segmented || data.length <= partSize) return this.putObject(data)
    if (data.length > Math.min(maxFile, this.maxBytes))
      throw Error('跳过大文件')
    async function* slices() {
      for (let i = 0; i < data.length; i += partSize)
        yield data.subarray(i, i + partSize)
    }
    return this.upload(hash(data), data.length, slices())
  }
  async upload(id: string, size: number, stream: AsyncIterable<Buffer>) {
    if (
      !validHash(id) ||
      size > Math.min(maxFile, this.maxBytes) ||
      size <= partSize
    )
      throw Error('分块大小异常')
    const parts: string[] = [],
      digest = streamHash('sha256')
    let bytes = 0
    for await (const b of blocksOf(stream)) {
      if (this.urgent()) throw Error('优先同步当前笔记')
      if (b.length !== Math.min(partSize, size - bytes))
        throw Error('读取时文件变化')
      bytes += b.length
      digest.update(b)
      const k = hash(b)
      parts.push(k)
      const prior = await this.request('GET', k)
      if (prior.status === 200) {
        if (!prior.data.equals(b)) throw Error('分块校验失败')
        this.stats.reused += b.length
        continue
      }
      this.expect(prior.status, 404)
      await this.putObject(b)
    }
    if (bytes !== size || digest.digest('hex') !== id)
      throw Error('读取时文件变化')
    const name = 'parts-' + id + '.json',
      body = Buffer.from(JSON.stringify({ size, parts }))
    const prior = await this.request('GET', name)
    this.expect(prior.status, 200, 404)
    if (prior.status === 404)
      this.expect(
        (await this.request('PUT', name, { 'If-None-Match': '*' }, body))
          .status,
        200,
        201,
        204,
        412,
      )
    const check = await this.request('GET', name)
    if (check.status !== 200 || !body.equals(check.data))
      throw Error('分块索引校验失败')
  }
}
