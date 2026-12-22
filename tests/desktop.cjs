// macOS only. All profiles, vaults and DAV content are disposable.
const fs = require('node:fs'),
  os = require('node:os'),
  { join } = require('node:path'),
  { spawn } = require('node:child_process'),
  { once } = require('node:events'),
  http = require('node:http'),
  { setTimeout: wait } = require('node:timers/promises'),
  Launcher = require('obsidian-launcher').default
const root = fs.mkdtempSync(join(os.tmpdir(), 'ink-lab-')),
  children = [],
  profiles = []
const write = (path, obj) => fs.writeFileSync(path, JSON.stringify(obj))
const launch = (file, args) => {
  const child = spawn(file, args, { stdio: 'ignore' })
  children.push(child)
  return child
}
let hub, hubServer
const scopeTest=process.argv.includes('--scope')
const useHub = process.argv.includes('--hub')
const external = process.env.IR_NAS_BRIDGE
const storage = process.env.IR_SMB_TEMP
if (storage && !/\/ink-smb-[a-zA-Z0-9]+\/ink-test-[a-f0-9]{32}$/.test(storage)) throw Error('test path')
if (external && !/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{32}\/$/.test(external))
  throw Error('Invalid test bridge')
let offline = false,
  lag = 0
const proxy = http.createServer(async (req, res) => {
  await wait(lag)
  if (!external && req.method==='PROPFIND') {
    for(const status of [401,403,404,200]) {
      if(req.headers.authorization==='Basic '+Buffer.from('test:fixture-'+status).toString('base64')){
        res.writeHead(status)
        res.end()
        return
      }
    }
  }
  if (offline) {
    res.writeHead(503)
    res.end()
    return
  }
  const r = http.request(
    {
      port: external ? Number(new URL(external).port) : backend,
      host: '127.0.0.1',
      path: external ? new URL(external).pathname + req.url.slice(1) : req.url,
      headers: external
        ? { ...req.headers, host: new URL(external).host }
        : req.headers,
      method: req.method,
    },
    (s) => {
      res.writeHead(s.statusCode, s.headers)
      s.pipe(res)
    },
  )
  r.on('error', () => {
    res.writeHead(503)
    res.end()
  })
  req.pipe(r)
})
let backend
async function driver(app, folder, alias, url, key, nas) {
  const fs = require('fs'),
    sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const signal = (key, value = 'yes') =>
    fs.writeFileSync(folder + '/.' + key, value)
  const pause = async (f) => {
    for (let i = 0; i < 450; i++) {
      if (f()) return
      await sleep(100)
    }
    throw Error('timeout ' + String(f))
  }
  const gate = (key) => pause(() => fs.existsSync(folder + '/.' + key))
  const p = app.plugins.getPlugin('ink-relay')
  try {
    await pause(() => p?.status)
    const guideButton=text=>[document,app.setting.activeTab?.containerEl?.ownerDocument].flatMap(doc=>[...(doc?.querySelectorAll('.ink-guide button')??[])]).find(el=>el.textContent===text)
    await pause(()=>guideButton('跳过'))
    const go=text=>{
      const b=guideButton(text)
      if(!b)throw Error('missing guide button '+text)
      b.click()
    }
    if(alias==='A'){
      go('下一步')
      go('上一步')
      if(document.querySelector('.ink-guide progress')?.value!==1)throw Error('guide progress')
      for(let i=0;i<3;i++)go('下一步')
      go('前往连接设置')
      await pause(()=>app.setting.activeTab?.id==='ink-relay' && app.setting.activeTab.containerEl?.querySelector('.ink-help')?.isConnected)
      const settings=app.setting.activeTab.containerEl
      const field=settings.querySelector('.ink-settings .ink-page input')
      field.value='https://draft.invalid/notes/'
      field.dispatchEvent(new Event('input',{bubbles:true}))
      settings.querySelector('.ink-help').click()
      await pause(()=>guideButton('下一步'))
      for(let i=0;i<3;i++)go('下一步')
      go('前往连接设置')
      if(!field.isConnected || field.value!=='https://draft.invalid/notes/' || p.config.url || p.engine) throw Error('guide changed settings')
      app.setting.close()
    }else go('跳过')
    await pause(()=>!document.querySelector('.ink-guide'))
    if(await p.loadData()) throw Error('guide persisted plugin data')
    signal('guided')
    app.secretStorage.setSecret('ink-lab', 'local-test')
    Object.assign(p.config, {
      url,
      user: 'test',
      directoryLockMode: !!nas,
      secret: 'ink-lab',
      alias,
      enabled: true,
      mode: 'collab',
      pollSeconds: 2,
    })
    if (p.config.presence || p.config.httpGrant || p.config.exclude)
      throw Error('unexpected defaults')
    await p.start()
    if (!p.blocked || p.engine || !p.problem?.detail.includes('HTTP 未授权'))
      throw Error('expected HTTP to be blocked')
    p.config.httpGrant = JSON.stringify([url, 'test'])
    p.config.presence = true
    async function showGrant() {
      app.setting.open()
      const tab = app.setting.openTabById('ink-relay')
      await sleep(500)
      const root =
        tab?.containerEl ??
        app.setting.activeTab?.containerEl ??
        app.setting.pluginTabs?.find((t) => t.id === 'ink-relay')?.containerEl
      if (!root)
        throw Error(
          'missing tab ' +
            Object.keys(app.setting) +
            ' ' +
            document.body.innerText.slice(-300),
        )
      const toggle = Array.from(root.querySelectorAll('.setting-item'))
        .find((el) => el.textContent.includes('允许当前地址和账号使用 HTTP'))
        ?.querySelector('.checkbox-container')
      if (!toggle) throw Error('missing switch ' + root.outerHTML.slice(0, 500))
      if (!toggle.classList.contains('is-enabled'))
        throw Error('switch off ' + toggle.outerHTML)
      if (!nas && alias==='A') {
        const nav=[...root.querySelectorAll('.ink-nav button[aria-pressed]')]
        const check=root.querySelector('.ink-check')
        const action=text=>[...root.querySelectorAll('.ink-settings-actions button')].find(b=>b.textContent===text)
        const pass=root.querySelector('input[type=password]')
        if(nav.length!==5||!pass||!check||/UGREEN|服务模板|绿联/i.test(root.textContent)) throw Error('unexpected providers or sections')
        const setPass=value=>{
          pass.value=value
          pass.dispatchEvent(new Event('input',{bubbles:true}))
          if(!check.hidden)throw Error('stale check')
        }
        for (const tab of [...nav,nav[0]]) {
          tab.click()
          if (root.querySelectorAll('.ink-page:not([hidden])').length!==1||tab.getAttribute('aria-pressed')!=='true')throw Error('wrong panel')
        }
        for (const [code,hint] of [[401,'登录失败'],[403,'访问被拒绝'],[404,'找不到目录'],[200,'网页登录地址']]){
          setPass('fixture-'+code)
          action('测试连接').click()
          await pause(()=>!check.hidden && check.dataset.state==='error')
          if (!check.textContent.includes(hint)||check.textContent.includes('fixture-')||check.getAttribute('role')!=='alert')throw Error('wrong feedback '+check.textContent)
        }
        setPass('')
        action('测试连接').click()
        await pause(()=>!check.hidden && check.dataset.state==='ok')
        if(!p.engine || p.config.secret!=='ink-lab'||app.secretStorage.getSecret('ink-lab')!=='local-test') throw Error('test changed saved credentials')
        signal('checks')
      }
      return toggle
    }
    await p.start()
    await pause(() => p.engine?.preview && !p.busy)
    if (p.engine.history.length || vBefore())
      throw Error('changes before confirmation')
    function vBefore() {
      return app.vault.getMarkdownFiles().length > 0
    }
    const initialCenter = p.review()
    const modal = document.querySelector('.ink-modal')
    const confirm = () =>
      [...modal.querySelectorAll('button')].find(
        (x) => x.textContent === '确认并同步',
      )
    await pause(() => confirm())
    confirm().click()
    await pause(
      () => p.lastSuccess || p.blocked || (p.engine.preview && !p.busy),
    )
    while (p.engine.preview && !p.blocked) {
      await pause(() => confirm() && !p.busy)
      confirm().click()
      await sleep(300)
    }
    await pause(() => p.lastSuccess)
    initialCenter.close()
    const note = '协作.md',
      v = app.vault
    if (alias === 'A') await v.create(note, '起点')
    await pause(() => v.getFileByPath(note))
    const leaf = app.workspace.getLeaf()
    await leaf.openFile(v.getFileByPath(note), { state: { mode: 'source' } })
    await pause(() => leaf.view.editor?.getValue() === '起点')
    signal('ready')
    await gate('type')
    if (alias !== 'C') {
      leaf.view.editor.setValue('来自' + alias)
      await leaf.view.save()
      signal('typed')
      await gate('again')
      leaf.view.editor.setValue('续写' + alias)
      await leaf.view.save()
    }
    await pause(
      () =>
        p.lastSuccess &&
        p.engine.history.some(
          (x) =>
            x.device === 'B' ||
            (x.device === 'A' && p.engine.history.length > 1),
        ),
    )
    if (alias !== 'C') {
      await pause(
        () =>
          p.engine.issues.get(note)?.remote ||
          p.engine.history.at(-1)?.device === alias,
      )
      await sleep(2100)
      const issue = p.engine.issues.get(note)
      if (issue?.remote) {
        p.compare(note)
        await pause(() => document.querySelector('.ink-comparison mark'))
        if (!document.querySelector('.ink-hint'))
          throw Error('missing version hint')
        signal('conflict')
        await gate('resolve')
        await pause(() => !p.busy)
        const click = () =>
          Array.from(document.querySelectorAll('.modal button'))
            .filter((b) => b.textContent === '保留两份')
            .at(-1)
            .click()
        click()
        await sleep(120)
        click()
      } else signal('winner')
    }
    await pause(() =>
      v.getMarkdownFiles().some((f) => f.name.includes('另一版本')),
    )
    if (alias !== 'C' && fs.existsSync(folder + '/.winner')) {
      await pause(() => p.engine.issues.get(note)?.remote)
      if (leaf.view.editor.getValue() !== '续写' + alias)
        throw Error('recent writer overwritten')
      signal('held')
      p.compare(note)
      await pause(
        () => document.querySelector('.ink-comparison mark') && !p.busy,
      )
      const click = (label) =>
        Array.from(document.querySelectorAll('.modal button'))
          .find((b) => b.textContent === label)
          .click()
      click('使用服务器上的版本')
      await sleep(80)
      click('更新这台电脑的笔记')
    }
    await pause(
      () =>
        v
          .getMarkdownFiles()
          .filter((f) => !f.path.includes('/'))
          .map((f) => fs.readFileSync(folder + '/' + f.path, 'utf8'))
          .sort()
          .join(',') === '续写A,续写B',
    )
    if (alias === 'C') {
      p.review()
      await pause(() =>
        document.querySelector('.ink-nav')?.textContent.includes('版本历史'),
      )
    }
    signal('done')
    await gate('phase2')
    const file = '合并.md'
    if (alias === 'A') await v.create(file, '一段\n\n二段')
    await pause(
      () =>
        v.getFileByPath(file) && p.engine.history.some((x) => x.path === file),
    )
    if (alias === 'C') {
      await pause(() => !p.busy)
      p.stop()
    }
    signal('base')
    await gate('edit')
    if (alias === 'A') {
      await v.modify(v.getFileByPath(file), '甲改\n\n二段')
      await pause(
        () => p.engine.history.filter((x) => x.path === file).length === 2,
      )
      signal('published')
    }
    if (alias === 'C') {
      await gate('resume')
      await v.modify(v.getFileByPath(file), '一段\n\n丙改')
      p.config.autoMerge = true
      await p.start()
    }
    const content = () => fs.readFileSync(folder + '/' + file, 'utf8')
    await pause(
      () =>
        content() === '甲改\n\n丙改' &&
        p.engine.history.filter((x) => x.path === file).length === 3,
    )
    signal('merged')
    if (alias === 'C') {
      await gate('undo')
      await pause(() => !p.busy)
      p.review()
      const trigger = () =>
        Array.from(document.querySelectorAll('.modal button'))
          .filter((b) => b.textContent === '撤销合并')
          .at(-1)
          .click()
      trigger()
      await sleep(80)
      trigger()
    }
    await pause(
      () =>
        content() === '一段\n\n丙改' &&
        p.engine.history.filter((x) => x.path === file).length === 4,
    )
    signal('restored')
    await gate('safe')
    p.engine.smart = true
    p.engine.delay = 0
    const old = '原路径.md',
      moved = '改名.md'
    if (alias === 'A') await v.create(old, '保留文本')
    await pause(
      () =>
        v.getFileByPath(old) && p.engine.history.some((x) => x.path === old),
    )
    signal('origin')
    await gate('rename')
    if (alias === 'A') await v.rename(v.getFileByPath(old), moved)
    await pause(
      () =>
        v.getFileByPath(moved) &&
        !fs.existsSync(folder + '/' + old) &&
        p.engine.history.some((x) => x.movedTo === moved),
    )
    if (fs.readFileSync(folder + '/' + moved, 'utf8') !== '保留文本')
      throw Error('rename lost content')
    signal('moved')
    await gate('remove')
    if (alias === 'A') await v.delete(v.getFileByPath(moved))
    await pause(
      () =>
        !fs.existsSync(folder + '/' + moved) &&
        p.engine.history.some((x) => x.path === moved && x.deleted),
    )
    if (alias !== 'A') {
      const backup = p.engine.issues.get(moved)?.copy
      if (
        !backup ||
        fs.readFileSync(folder + '/' + backup, 'utf8') !== '保留文本'
      )
        throw Error('missing recycle')
    }
    await pause(() => !p.busy)
    const audit = await p.engine.audit()
    if (audit.drift !== 0) throw Error('unexpected drift ' + audit.drift)
    const grantSwitch = await showGrant()
    grantSwitch.click()
    await pause(() => !p.engine && !p.config.enabled && !p.config.httpGrant)
    for (let i = 0; i < 30 && (await p.loadData())?.httpGrant !== ''; i++)
      await sleep(100)
    if ((await p.loadData())?.httpGrant !== '')
      throw Error('HTTP consent not revoked')
    app.setting.close()
    signal('protected')
  } catch (e) {
    signal(
      'error',
      String(e) +
        ' ' +
        JSON.stringify([
          p?.problem,
          p?.status?.textContent,
          p?.engine?.history.length,
          [...(p?.engine?.issues ?? [])],
        ]),
    )
  }
}
const extra = process.argv.includes('--channels')
const testKey = process.argv.includes('--encrypted')
  ? require('node:crypto').randomBytes(32).toString('base64url')
  : ''
async function main() {
  const web = join(root, 'dav')
  fs.mkdirSync(web)
  const server = require('node:net').createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  backend = server.address().port
  server.close()
  await once(server, 'close')
  const cfg = join(root, 'httpd.conf')
  fs.writeFileSync(
    cfg,
    `ServerRoot "${root}"
Listen 127.0.0.1:${backend}
ServerName localhost
PidFile "${root}/pid"
ErrorLog "${root}/log"
${['mpm_event', 'authz_core', 'authz_host', 'unixd', 'dav', 'dav_fs'].map((m) => 'LoadModule ' + m + '_module /usr/libexec/apache2/mod_' + m + '.so').join('\n')}
DavLockDB "${root}/locks"
DocumentRoot "${web}"
<Directory "${web}">
 Require local
 Dav On
 FileETag Digest
</Directory>
`,
  )
  launch('/usr/sbin/httpd', ['-X', '-f', cfg])
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  let url = 'http://127.0.0.1:' + proxy.address().port + '/'
  if (extra) {
    fs.mkdirSync(join(root, 'storage'))
    const server = require('node:net').createServer().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = server.address().port
    server.close()
    await once(server, 'close')
    launch('uv', [
      'tool',
      'run',
      '--from',
      'moto[server]==5.1.22',
      'moto_server',
      '-H',
      '127.0.0.1',
      '-p',
      String(port),
    ])
    const host = '127.0.0.1:' + port
    for (let i = 0; i < 150; i++) {
      if (await fetch('http://' + host).catch(() => null)) break
      await wait(100)
    }
    const path = '/ink-' + require('node:crypto').randomUUID()
    const headers = require('aws4').sign(
      { host, path, method: 'PUT', region: 'us-east-1', service: 's3' },
      { accessKeyId: 'lab', secretAccessKey: 'test' },
    ).headers
    if (!(await fetch('http://' + host + path, { method: 'PUT', headers })).ok)
      throw Error('test bucket')
    url = 'http://' + host + path + '/sync'
  }
  const launcher = new Launcher({ cacheDir: join(root, 'cache') })
  launcher.resolveVersion = async () => ['1.15.1', '1.11.5']
  const appPath = join(root, 'obsidian-1.15.1.asar')
  fs.copyFileSync(
    join(
      os.homedir(),
      'Library/Application Support/obsidian',
      'obsidian-1.15.1.asar',
    ),
    appPath,
  )
  if (useHub) {
    const { Hub } = require('../dist/ink-relay-server.cjs')
    hub = new Hub(join(root, 'hub-data'))
    hubServer = hub.server().listen(0, '127.0.0.1')
    await once(hubServer, 'listening')
    url = 'http://127.0.0.1:' + hubServer.address().port
  }
  if(scopeTest)fs.mkdirSync(join(root,'scope-repo'))
  const ids = ['A', 'B', 'C']
  for (const id of ids) {
    const vault = join(root, id),
      plugins = join(vault, '.obsidian', 'plugins')
    for (const name of ['ink-relay', 'lab-driver'])
      fs.mkdirSync(join(plugins, name), { recursive: true })
    if(scopeTest){
      fs.mkdirSync(join(vault,'项目'))
      if(id==='A')fs.writeFileSync(join(vault,'项目/记录.jsonl'),'{"x":1}\n')
      fs.writeFileSync(join(vault,'.jsonl'),'hidden')
      for(const pref of ['appearance','hotkeys','daily-notes','templates','graph','bookmarks','types'])write(join(vault,'.obsidian',pref+'.json'),pref==='templates'?{folder:id}:{})
      fs.writeFileSync(join(vault,'readme.md'),'hello')
    }
    write(join(vault, '.obsidian/community-plugins.json'), [
      'ink-relay',
      'lab-driver',
    ])
    for (const name of ['main.js', 'styles.css', 'manifest.json'])
      fs.copyFileSync(
        join(
          useHub && id === 'C' ? 'dist/mobile/ink-relay' : 'dist/ink-relay',
          name,
        ),
        join(plugins, 'ink-relay', name),
      )
    if(useHub && id==='B')write(join(plugins,'ink-relay/data.json'),{alias:'older-vault',enabled:false})
    write(join(plugins, 'lab-driver/manifest.json'), {
      id: 'lab-driver',
      name: 'Lab',
      minAppVersion: '1.11.4',
      version: '1.0.0',
      author: 'Test',
      description: 'Isolated test',
      isDesktopOnly: true,
    })
    fs.writeFileSync(
      join(plugins, 'lab-driver/main.js'),
      "module.exports=class extends require('obsidian').Plugin{onload(){this.app.workspace.onLayoutReady(()=>(" +
        (scopeTest ? require('./scope.cjs') : useHub
          ? require('./hub.cjs')
          : extra
            ? require('./extra.cjs')
            : driver
        ).toString() +
        ')(this.app,...' +
        JSON.stringify([
          vault,
          id,
          url,
          useHub ? hub.issue(id) : testKey,
          !!external,
          storage,
        ]) +
        '))}}',
    )
    const profile = await launcher.setupConfigDir({
      appVersion: '1.15.1',
      installerVersion: '1.11.5',
      vault,
      appPath,
    })
    profiles.push(profile)
    write(join(profile, 'Preferences'), {})
    const o = JSON.parse(fs.readFileSync(join(profile, 'obsidian.json')))
    delete o.cli
    write(join(profile, 'obsidian.json'), o)
    launch('/Applications/Obsidian.app/Contents/MacOS/obsidian', [
      '--user-data-dir=' + profile,
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
    ])
    await wait(450)
  }
  const has = (id, k) => fs.existsSync(join(root, id, '.' + k))
  const gate = async (k, n = 3) => {
    for (let i = 0; i < 500; i++) {
      for (const id of ids)
        if (has(id, 'error'))
          throw Error(
            id +
              ' ' +
              fs.readFileSync(join(root, id, '.error')) +
              ' stages ' +
              ids
                .map(
                  (i) =>
                    i +
                    ' ' +
                    (has(i, 'progress')
                      ? fs.readFileSync(join(root, i, '.progress'), 'utf8')
                      : 'initial'),
                )
                .join(' / '),
          )
      if (ids.filter((id) => has(id, k)).length === n) {
        console.log(k, n)
        return
      }
      await wait(100)
    }
    throw Error(
      k +
        ' timeout ' +
        ids.map((id) => fs.readdirSync(join(root, id)).join(',')),
    )
  }
  const send = (k) => ids.forEach((id) => write(join(root, id, '.' + k), true))
  if(scopeTest){
    await gate('first-received')
    send('change-jsonl')
    await gate('scope')
    const results=ids.map(id=>JSON.parse(fs.readFileSync(join(root,id,'.scope'),'utf8')))
    console.log(results)
    if(new Set(results.map(x=>x.templates)).size!==1)throw Error('template preferences did not converge')
    return
  }
  if (useHub) {
    await gate('guide')
    await gate('joined')
    send('edit')
    await gate('complete')
    console.log(
      'Yjs desktop A/B + lightweight C, converged; cursor, saved copy and untouched source checked',
    )
    return
  }
  if (extra) {
    await gate('folder')
    send('write')
    await gate('restored')
    if (testKey) {
      const dir = join(storage || join(root, 'storage'), 'ink-relay-v2')
      const names = fs.readdirSync(dir)
      if (!names.includes('index.json')) throw Error('no encrypted head')
      for (const name of names) {
        const file = join(dir, name)
        if (!fs.statSync(file).isFile()) continue
        const bytes = fs.readFileSync(file)
        if (
          !bytes.subarray(0, 10).equals(Buffer.from('INKRELAY1\0')) ||
          bytes.includes('Channel-') ||
          bytes.includes('from A')
        )
          throw Error('unencrypted object')
      }
      console.log('encrypted folder checked', names.length)
    }
    send('s3')
    await gate('connected')
    send('edit')
    await gate('complete')
    return
  }
  await gate('guided')
  await gate('ready')
  offline = true
  send('type')
  await gate('typed', 2)
  await wait(3200)
  lag = 100
  offline = false
  send('again')
  await gate('conflict', 1)
  await gate('winner', 1)
  lag = 0
  send('resolve')
  await gate('held', 1)
  await gate('done')
  for (const id of ids) {
    const text = fs
      .readdirSync(join(root, id))
      .filter((n) => n.endsWith('.md'))
      .map((n) => fs.readFileSync(join(root, id, n), 'utf8'))
      .sort()
    require('node:assert/strict').deepEqual(text, ['续写A', '续写B'])
  }
  console.log('Three vaults converged with both versions')
  send('phase2')
  await gate('base')
  send('edit')
  await gate('published', 1)
  send('resume')
  await gate('merged')
  send('undo')
  await gate('restored')
  send('safe')
  await gate('origin')
  send('rename')
  await gate('moved')
  send('remove')
  await gate('protected')
  if(!external)await gate('checks',1)
}
main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(async () => {
    hubServer?.close()
    hubServer?.closeAllConnections()
    proxy.close()
    proxy.closeAllConnections()
    await Promise.all(
      children.map(async (c) => {
        if (c.exitCode !== null || c.signalCode) return
        const end = once(c, 'exit')
        c.kill()
        const timer = setTimeout(() => c.kill('SIGKILL'), 3500)
        await end
        clearTimeout(timer)
      }),
    )
    for (const dir of [...profiles, root])
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
  })
