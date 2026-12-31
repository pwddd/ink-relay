// Runs inside each disposable desktop profile, never in the user's profile.
module.exports = async function channels(app, folder, alias, url, testKey, _external, storage) {
  const fs = require('fs'),
    join = require('path').join
  const signal = (k, s = 'yes') => fs.writeFileSync(join(folder, '.' + k), s)
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const wait = async (fn) => {
    for (let i = 0; i < 300; i++) {
      if (await fn()) return
      await sleep(100)
    }
    throw Error('timeout ' + String(fn))
  }
  const gate = async (k) => {
    for (let i = 0; i < 300; i++) {
      if (fs.existsSync(join(folder, '.' + k))) return
      await sleep(100)
    }
    throw Error('timeout waiting for ' + k)
  }
  const p = app.plugins.getPlugin('ink-relay')
  try {
    await wait(() => p?.status)
    await wait(()=>document.querySelector('.ink-guide button'))
    document.querySelector('.ink-guide button').click()
    const repo = storage || join(folder, '..', 'storage')
    app.setting.open()
    const tab = app.setting.openTabById('ink-relay')
    await sleep(400)
    const root =
      tab?.containerEl ??
      app.setting.activeTab?.containerEl ??
      app.setting.pluginTabs.find((t) => t.id === 'ink-relay').containerEl
    const item = (label) =>
      Array.from(root.querySelectorAll('.setting-item')).find(
        (el) => el.querySelector('.setting-item-name')?.textContent === label,
      )
    const set = (label, value, selector = 'input') => {
      const input = item(label)?.querySelector(selector)
      if (!input)
        throw Error(
          'missing field ' + label + ' ' + root.textContent.slice(0, 120),
        )
      input.value = value
      input.dispatchEvent(
        new Event(selector === 'select' ? 'change' : 'input', {
          bubbles: true,
        }),
      )
    }
    const button = (scope, text) =>
      Array.from(scope.querySelectorAll('button')).find(
        (b) => b.textContent === text,
      )
    button(root,'高级').click()
    set('语言 · Language', 'en', 'select')
    button(root,'Connection').click()
    set('Storage', 'folder', 'select')
    set('Absolute folder path', repo)
    button(root,'Getting started').click()
    const skip=()=>button(root.ownerDocument,'Skip')||button(document,'Skip')
    await wait(skip)
    skip().click()
    if(item('Absolute folder path').querySelector('input').value!==repo)throw Error('draft lost')
    if (testKey) {
      item('Encrypt remote files and history')
        .querySelector('.checkbox-container')
        .click()
      set('Recovery key', testKey)
      item('I have backed up my recovery keys')
        .querySelector('.checkbox-container')
        .click()
    }
    button(root, 'Test connection').click()
    await wait(() => root.textContent.includes('Write checks passed'))
    button(root, 'Save and start').click()
    let stage = 'preview'
    const progress = () =>
      signal(
        'progress',
        JSON.stringify([
          stage,
          p.problem?.detail,
          p.status?.textContent,
          p.busy,
          p.rounds,
          p.engine?.roundInfo?.phase,
          p.engine?.roundInfo?.operations,
          p.summaries?.[0]?.result,
          p.engine?.preview?.reason,
          !!p.engine,
          !!p.config.keyRef && !!app.secretStorage.getSecret(p.config.keyRef),
        ]),
      )
    const watch = setInterval(progress, 300)
    await wait(() => p.engine?.preview)
    stage = 'approval'
    app.setting.close()
    async function approve() {
      await wait(async () => {
        if (p.busy) return false
        if (p.engine?.preview) await p.approve(p.engine.preview.token)
        return p.lastSuccess && !p.engine?.preview
      })
    }
    await approve()
    if (testKey) {
      signal('progress', 'loaded')
      const saved = await p.loadData()
      if (
        !saved.encrypted ||
        JSON.stringify(saved).includes(testKey) ||
        app.secretStorage.getSecret(saved.keyRef) !== testKey
      )
        throw Error('key storage error')
      stage = 'starting'
      await p.start()
      stage = 'reconnecting'
      await approve()
      signal('progress', 'reconnected')
    }
    clearInterval(watch)
    signal('progress', 'ready')
    signal('folder')
    await gate('write')
    const file = 'Channel-' + alias + '.md'
    await app.vault.create(file, 'from ' + alias)
    const match = () =>
      ['A', 'B', 'C'].every((id) => {
        const path = join(folder, 'Channel-' + id + '.md')
        return (
          fs.existsSync(path) && fs.readFileSync(path, 'utf8') === 'from ' + id
        )
      })
    await wait(() => match() && !p.busy)
    await p.toggle()
    const center = p.review()
    const local = button(center.contentEl, 'Local history')
    local.click()
    await wait(() => button(document, 'Recover version'))
    button(document, 'Recover version').click()
    button(document, 'Export copies').click()
    await wait(() =>
      document.body.innerText.includes('Exported to WebDAV-Recovery'),
    )
    const dest = join(folder, 'WebDAV-Recovery')
    const copy = join(
      dest,
      fs.readdirSync(dest).find((n) => n.startsWith('Local-')),
    )
    const name = fs.readdirSync(copy)[0]
    if (
      fs.readFileSync(join(copy, name), 'utf8') !==
      fs.readFileSync(join(folder, name), 'utf8')
    )
      throw Error('wrong archive bytes')
    signal('restored')
    await gate('s3')
    app.secretStorage.setSecret('lab-s3', 'test')
    Object.assign(p.config, {
      channel: 's3',
      encrypted: !!testKey,
      url,
      enabled: true,
      secret: 'lab-s3',
      user: 'lab',
      httpGrant: JSON.stringify([url, 'lab']),
    })
    await p.start()
    await approve()
    signal('connected')
    await gate('edit')
    if (alias === 'B') await app.vault.create('remote.md', 'from local S3')
    await wait(
      () =>
        app.vault.getFileByPath('remote.md') &&
        p.engine.history.some((v) => v.path === 'remote.md') &&
        !p.busy,
    )
    if (fs.readFileSync(join(folder, 'remote.md'), 'utf8') !== 'from local S3')
      throw Error('S3 content')
    const audit = await p.engine.audit()
    if (audit.drift) throw Error('S3 audit')
    signal('complete')
  } catch (e) {
    signal(
      'error',
      String(e) +
        ' ' +
        JSON.stringify([
          p?.problem,
          p?.engine?.history.length,
          p?.engine?.preview?.reason,
          p?.status?.textContent,
        ]),
    )
  }
}
