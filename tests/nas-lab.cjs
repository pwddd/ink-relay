// Run interactively with a dedicated, temporary test user. The password is
// submitted once from a loopback-only form. Do not use production accounts.
const http = require('node:http'),
  https = require('node:https'),
  tls = require('node:tls'),
  { randomBytes, createHash } = require('node:crypto'),
  { spawn } = require('node:child_process'),
  { once } = require('node:events'),
  { DOMParser } = require('@xmldom/xmldom')
const [host, pin, user] = process.argv.slice(2)
if (
  !/^192\.168\.\d+\.\d+$/.test(host) ||
  !/^([A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(pin) ||
  !/^obs_lab[0-9a-f]+$/.test(user)
)
  throw Error('private test target only')
const key = () => randomBytes(16).toString('hex')
const form = '/' + key(),
  scope = '/' + key() + '/',
  folder = 'ink-test-' + key()
const agent = new https.Agent({ keepAlive: true, maxSockets: 12 })
agent.createConnection = (_o, cb) => {
  const s = tls.connect({ host, port: 5006, rejectUnauthorized: false }, () => {
    if (s.getPeerCertificate().fingerprint256 !== pin) {
      s.destroy()
      return cb(Error('pin mismatch'))
    }
    cb(null, s)
  })
  s.once('error', (e) => {
    if (!s.authorized && !s.getProtocol()) cb(e)
  })
}
let auth = '',
  root = '',
  created = false,
  count = 0,
  child
const request = (method, path, data, headers = {}) =>
  new Promise((resolve, reject) => {
    const h = { authorization: auth, 'cache-control': 'no-cache', ...headers }
    if (data) h['Content-Length'] = data.length
    const r = https.request(
      { agent, host, port: 5006, path, method, headers: h },
      (s) => {
        const chunks = []
        s.on('data', (b) => chunks.push(b))
        s.on('error', reject)
        s.on('end', () => {
          count++
          if (s.statusCode === 423)
            console.log(
              '423',
              method,
              path.slice(root.length, root.length + 30),
            )
          resolve({
            code: s.statusCode,
            b: Buffer.concat(chunks),
            headers: s.headers,
          })
        })
      },
    )
    r.on('error', reject)
    r.setTimeout(18000, () => r.destroy(Error('timeout')))
    r.end(data)
  })
const prop = (path, depth = 0) =>
  request('PROPFIND', path, undefined, { Depth: String(depth) })
const paths = (r) =>
  Array.from(
    new DOMParser()
      .parseFromString(r.b.toString(), 'application/xml')
      .getElementsByTagNameNS('DAV:', 'href'),
  ).map((n) => new URL(n.textContent, 'https://localhost').pathname)
async function recycle(){
 const home=root.slice(0,-folder.length-1)
 const ids=[folder]
 for(const file of process.argv.slice(5).filter(s=>/^qa\/v110\/results\/nas[-a-z]*\.log$/.test(s))){
  const log=require('node:fs').readFileSync(file,'utf8')
  const id=log.match(/^isolated directory created (ink-test-[0-9a-f]{32})$/m)?.[1]
  if(id&&log.includes('cleanup 204 recheck 404'))ids.push(id)
 }
 const dirs=paths(await prop(home,1)).filter(x=>x.startsWith(home)&&x!==home)
 console.log('visible home children',dirs.map(x=>decodeURIComponent(x.slice(home.length))).filter(x=>!x.includes('ink-test-')).slice(0,6))
 for(const bin of dirs.filter(x=>/^(#|\.)?(recycle(bin)?|trash|回收站)\/?$/i.test(decodeURIComponent(x.slice(home.length))))){
   const prefix=bin.replace(/\/?$/,'/')
   const listing=await prop(prefix,1)
   if(listing.code!==207)continue
   for(const id of ids){
    const match=paths(listing).find(x=>x===prefix+id+'/'||x===prefix+id)
    if(!match)continue
    const del=await request('DELETE',match)
    const after=await prop(match)
    console.log('recycle',id,del.code,after.code)
    if(del.code!==204||after.code!==404)process.exitCode=1
   }
 }
}
async function smb(){
 const fs=require('node:fs'),dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'ink-smb-'))
 const mount=spawn('/usr/bin/expect',['-f','tests/smb-lab.exp',host,user,dir],{stdio:['pipe','inherit','ignore']})
 mount.stdin.end(Buffer.from(auth.slice(6),'base64').toString().slice(user.length+1)+'\n')
 try{
 const [code]=await once(mount,'exit')
 if(code!==0)throw Error('SMB connection stage '+code)
 if(!fs.statSync(dir+'/'+folder).isDirectory())throw Error('SMB test path mismatch')
 const client=process.argv.includes('--desktop') ? spawn(process.execPath,['tests/desktop.cjs','--channels','--encrypted'],{stdio:['ignore','inherit','inherit'],env:{...process.env,IR_SMB_TEMP:dir+'/'+folder}}) : spawn(process.execPath,['--import','tsx','tests/smb-lab.ts',dir+'/'+folder],{stdio:['ignore','inherit','inherit']})
 const [result]=await once(client,'exit')
 if(result!==0)throw Error('SMB rejected')
 }finally{
 if(fs.statSync(dir).dev!==fs.statSync(require('node:os').tmpdir()).dev){
 const unmount=spawn('/sbin/umount',[dir])
 const [code]=await once(unmount,'exit')
 if(code!==0)throw Error('SMB unmount failed '+dir)
 console.log('SMB unmounted')
 }
 fs.rmdirSync(dir)
 }
}
async function run() {
  try {
    const r = await prop('/', 1)
    console.log('TLS pin verified, PROPFIND', r.code)
    if (r.code !== 207) throw Error('check test login')
    const children = paths(r).filter((x) => x !== '/')
    const parent = children.find((x) =>
      /^\/(home|personal|个人文件夹|个人空间|obs_lab[0-9a-f]+)\/?$/i.test(
        decodeURIComponent(x),
      ),
    )
    if (!parent) {
      console.log(
        'personal folder not matched',
        children.filter((x) =>
          /home|personal|lab|个人/i.test(decodeURIComponent(x)),
        ),
      )
      throw Error('missing personal folder')
    }
    root = parent.replace(/\/?$/, '/') + folder + '/'
    if ((await prop(root)).code !== 404) throw Error('folder not empty')
    const made = await request('MKCOL', root)
    if (made.code !== 201) throw Error('MKCOL ' + made.code)
    created = true
    console.log('isolated directory created', folder)
    if(process.argv.includes('--smb')){await smb();return}
    const encrypted = process.argv.includes('--encrypted')
    child = spawn(
      process.execPath,
      encrypted
        ? ['--import', 'tsx', 'tests/remote-lab.ts']
        : ['tests/desktop.cjs'],
      {
        stdio: ['ignore', 'inherit', 'inherit'],
        env: { ...process.env, IR_NAS_BRIDGE: base + scope },
      },
    )
    const [code] = await once(child, 'exit')
    console.log(encrypted ? 'encrypted client exit' : 'desktop exit', code)
    if (code !== 0) process.exitCode = 1
    const head = await request('GET', root + 'safe-sync-v1/index.json')
    if (head.code !== 200) throw Error('head unavailable')
    if (encrypted) {
      if (head.b.subarray(0, 10).toString() !== 'INKRELAY1\0')
        throw Error('encryption check')
      console.log('wire encryption confirmed')
      return
    }
    const index = JSON.parse(head.b)
    if (index.format !== 2 || index.writer !== require('../manifest.json').version)
      throw Error('unexpected writer')
    const ids = [...new Set(index.tail.map((v) => v.hash))]
    for (const id of ids) {
      if (!/^[a-f0-9]{64}$/.test(id)) throw Error('unexpected object id')
      const obj = await request('GET', root + 'safe-sync-v1/' + id)
      if (
        obj.code !== 200 ||
        createHash('sha256').update(obj.b).digest('hex') !== id
      )
        throw Error('bad content')
    }
    console.log(
      'writer',
      index.writer,
      'versions',
      index.tail.length,
      'verified objects',
      ids.length,
    )
  } catch (e) {
    console.error(String(e))
    process.exitCode = 1
  } finally {
    if (created) {
      const del = await request('DELETE', root)
      const after = await prop(root)
      console.log('cleanup', del.code, 'recheck', after.code, 'requests', count)
      if(after.code===404)await recycle().catch(e=>console.log('recycle check',String(e)))
      if (![200, 204].includes(del.code) || after.code !== 404)
        process.exitCode = 1
    }
    auth = ''
    agent.destroy()
    server.close()
    server.closeAllConnections()
  }
}
let base
const server = http.createServer(async (req, res) => {
  try {
    const respond = (status, text) => {
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
      })
      res.end(text)
    }
    if (req.headers.host !== base.slice(7)) return respond(403, '')
    if (req.url === form && !auth) {
      if (req.method === 'GET')
        return respond(
          200,
          '<h1>InkRelay test</h1><form method=post autocomplete=off><input type=password name=temp autocomplete=new-password><button>Run isolated test</button></form>',
        )
      if (req.method !== 'POST' || req.headers.origin !== base)
        return respond(403, '')
      let s = ''
      for await (const b of req) s += b
      const pwd = new URLSearchParams(s).get('temp')
      if (!pwd || pwd.length < 16 || auth) return respond(400, 'Invalid input')
      auth = 'Basic ' + Buffer.from(user + ':' + pwd).toString('base64')
      respond(200, 'Test started')
      void run()
      return
    }
    if (!created || !req.url.startsWith(scope)) return respond(404, '')
    const sub = req.url.slice(scope.length)
    if (
      !/^(safe-sync-v1\/([a-zA-Z0-9_.-]+\/?){0,4})?$/.test(sub) ||
      sub.includes('..') ||
      !['GET', 'PROPFIND', 'PUT', 'DELETE', 'MKCOL'].includes(req.method) ||
      (!sub && req.method !== 'PROPFIND')
    )
      return respond(403, '')
    const h = {}
    for (const k of ['if-match', 'if-none-match', 'depth', 'content-type'])
      if (req.headers[k]) h[k] = req.headers[k]
    const chunks = []
    for await (const b of req) chunks.push(b)
    const r = await request(
      req.method,
      root + sub,
      chunks.length ? Buffer.concat(chunks) : undefined,
      h,
    )
    const headers = {}
    for (const k of ['etag', 'content-type', 'date', 'last-modified'])
      if (r.headers[k]) headers[k] = r.headers[k]
    res.writeHead(r.code, headers)
    res.end(r.b)
  } catch (e) {
    res.writeHead(502)
    res.end()
    console.error(String(e))
  }
})
server.listen(0, '127.0.0.1', () => {
  base = 'http://127.0.0.1:' + server.address().port
  console.log(base + form)
})
setTimeout(() => {
  if (!auth) server.close()
}, 900000).unref()
