module.exports = async function scopeCheck(app, folder, id) {
  const fs = require('fs'),
    join = require('path').join,
    signal = (k, value) => fs.writeFileSync(folder + '/.' + k, value)
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const until = async (fn, msg) => {
    for (let i = 0; i < 220; i++) {
      if (await fn()) return
      await sleep(100)
    }
    throw Error(msg)
  }
  const check = (ok, msg) => {
    if (!ok) throw Error(msg)
  }
  const p = app.plugins.getPlugin('ink-relay')
  try {
    await until(() => document.querySelector('.ink-guide button'), 'guide')
    document.querySelector('.ink-guide button').click()
    app.setting.open()
    app.setting.openTabById('ink-relay')
    await sleep(600)
    const root = app.setting.activeTab.containerEl
    const click = (text) =>
      [...root.querySelectorAll('button')]
        .find((b) => b.textContent === text)
        .click()
    const fill = (field, v) => {
      field.value = v
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const item = (text) =>
      [...root.querySelectorAll('.setting-item')].find(
        (row) => row.querySelector('.setting-item-name')?.textContent === text,
      )
    const toggle = (text) =>
      item(text).querySelector('.checkbox-container').click()
    const inspect = () => {
      click('检查同步范围')
      const view = root.querySelector('.ink-scope-result')
      fill(view.querySelector('input'), '.jsonl')
      return view.querySelector('pre').textContent
    }
    click('问题反馈')
    const findReport = () =>
      root.ownerDocument.querySelector('.ink-report') ||
      document.querySelector('.ink-report')
    await until(() => findReport()?.querySelector('select'), 'feedback')
    const modal = findReport()
    check(modal.querySelector('select').options.length === 4, 'categories')
    modal.querySelector('button').click()
    check(
      modal.querySelector('[role=status]').textContent.includes('标题'),
      'empty report validation',
    )
    const opened = []
    const windows = [...new Set([window, root.ownerDocument.defaultView])]
    const original = windows.map((w) => w.open)
    try {
      for (const w of windows) w.open = (url) => opened.push(url)
      modal.querySelector('select').selectedIndex = 2
      modal.querySelector('select').dispatchEvent(new Event('change'))
      fill(modal.querySelector('input[type=text]'), '测试功能')
      fill(modal.querySelector('textarea'), '详细描述')
      modal.querySelector('button').click()
      const url = new URL(opened[0])
      check(
        url.pathname === '/pwddd/ink-relay/issues/new' &&
          url.searchParams.get('title') === '[新功能] 测试功能',
        'report prefill',
      )
    } finally {
      windows.forEach((w, i) => (w.open = original[i]))
    }
    modal.querySelector('.ink-report-close').click()
    let delta = 0,
      rows = 0
    for (const label of [
      '连接',
      '备份与冲突',
      '协作与提醒',
      '高级',
      '同步范围',
    ]) {
      click(label)
      for (const row of root.querySelectorAll(
        '.ink-page:not([hidden]) .setting-item',
      )) {
        const a = row
          .querySelector('.setting-item-info')
          ?.getBoundingClientRect()
        const b = row
          .querySelector('.setting-item-control')
          ?.getBoundingClientRect()
        if (!a?.height || !b?.height || a.right > b.left + 1) continue
        rows++
        delta = Math.max(
          delta,
          Math.abs(a.top + a.height / 2 - b.top - b.height / 2),
        )
      }
    }
    check(rows > 5 && delta < 2, 'vertical alignment ' + rows + ' ' + delta)
    const file = '项目/记录.jsonl'
    if (id === 'A') {
      check(inspect().includes('纳入  ' + file), 'ordinary JSONL missing')
      const input = (text) => item(text).querySelector('textarea')
      fill(input('只同步这些路径'), '工作')
      check(inspect().includes('不在指定路径内'), 'outside')
      fill(input('只同步这些路径'), '项目')
      fill(input('不同步这些文件或文件夹'), file)
      check(inspect().includes('命中排除规则'), 'override')
      fill(input('只同步这些路径'), '')
      fill(input('不同步这些文件或文件夹'), '')
      toggle('同步附件')
      check(
        item('附件按需下载').hidden && inspect().includes('未开启同步附件'),
        'attachments off',
      )
      toggle('同步附件')
      toggle('附件按需下载')
      toggle('每次变更先预演')
      check(
        inspect().includes('纳入  ' + file),
        'delivery controls changed scope',
      )
    } else check(inspect().includes('没有匹配'), 'hidden JSONL included')
    const scan = async () => {
      click('检查同步范围')
      await until(() => root.querySelector('.ink-scope-result input'), 'scan')
      return root.querySelector('.ink-scope-result pre').textContent
    }
    toggle('同步隐藏文件和文件夹')
    const hidden = await scan()
    check(
      hidden.includes('纳入  .jsonl') && !hidden.includes('.obsidian/'),
      'hidden scope ' + hidden,
    )
    const summary = root.querySelector('.ink-config-group summary')
    check(
      summary.textContent.includes('不同步') && !summary.parentElement.open,
      'group default',
    )
    summary.click()
    toggle('外观')
    const appearance = await scan()
    check(
      appearance.includes('纳入  .obsidian/appearance.json') &&
        !appearance.includes('hotkeys.json'),
      'appearance scope ' + appearance,
    )
    toggle('快捷键')
    toggle('同步隐藏文件和文件夹')
    const prefs = await scan()
    check(
      prefs.includes('纳入  .obsidian/hotkeys.json') &&
        !prefs.includes('纳入  .jsonl') &&
        !prefs.includes('plugins/'),
      'hotkeys scope ' + prefs,
    )
    toggle('外观')
    toggle('快捷键')
    for (const [name, file] of [
      ['每日笔记', 'daily-notes'],
      ['模板', 'templates'],
      ['书签', 'bookmarks'],
      ['属性类型', 'types'],
      ['关系图谱', 'graph'],
    ]) {
      toggle(name)
      summary.click()
      check(
        summary.textContent.includes('已选 1 / 7') &&
          !summary.parentElement.open,
        'count',
      )
      const result = await scan()
      check(
        result.includes('纳入  .obsidian/' + file + '.json') &&
          result.split('.obsidian/').length === 2,
        'isolation ' + result,
      )
      summary.click()
      toggle(name)
    }
    app.setting.close()
    Object.assign(p.config, {
      preferenceFiles: ['templates.json'],
      channel: 'folder',
      url: join(folder, '..', 'scope-repo'),
      enabled: true,
    })
    await p.start()
    await until(async () => {
      if (p.busy) return false
      if (p.engine?.preview) await p.approve(p.engine.preview.token)
      signal(
        'progress',
        JSON.stringify([
          p.problem,
          p.engine?.preview?.reason,
          p.engine?.preview?.token,
          p.engine?.history?.length,
          p.engine?.issues?.size,
          p.lastSuccess,
        ]),
      )
      return p.lastSuccess && !p.engine?.preview
    }, 'approval')
    await until(
      () =>
        fs.existsSync(join(folder, file)) &&
        p.engine.history.some((v) => v.path === file),
      'transfer',
    )
    check(
      fs.readFileSync(join(folder, file), 'utf8') === '{"x":1}\n',
      'JSONL wrong bytes',
    )
    check(
      !p.engine.history.some((v) => v.path === '.jsonl'),
      'dotfile transmitted',
    )
    const path = '.obsidian/templates.json'
    const template = () =>
      JSON.parse(fs.readFileSync(join(folder, path), 'utf8')).folder
    await until(
      () => !p.busy && p.engine.history.some((v) => v.path === path),
      'missing templates',
    )
    check(
      template() === id &&
        !p.engine.history.some(
          (v) => v.path.startsWith('.obsidian/') && v.path !== path,
        ),
      'unselected configuration or automatic overwrite',
    )
    const issue = p.engine.issues.get(path)
    if (issue) {
      const winner = JSON.parse(
        fs.readFileSync(join(folder, issue.copy), 'utf8'),
      ).folder
      check(winner !== id, 'invalid preference conflict')
      await p.run({ path, issue, adopt: true })
      check(
        template() === winner,
        'manual adoption failed ' + JSON.stringify(p.engine.issues.get(path)),
      )
      const backup = fs
        .readdirSync(join(folder, 'WebDAV-Recovery'))
        .find((n) => n.startsWith('更新前-templates'))
      check(
        backup &&
          JSON.parse(
            fs.readFileSync(join(folder, 'WebDAV-Recovery', backup), 'utf8'),
          ).folder === id,
        'missing local backup',
      )
    }
    signal('first-received', 'received')
    await until(() => fs.existsSync(join(folder, '.change-jsonl')), 'barrier')
    const changed = '{"x":1}\n{"x":2}\n'
    if (id === 'A') {
      fs.writeFileSync(join(folder, file), changed)
      await until(
        () => p.engine.history.filter((v) => v.path === file).length === 2,
        'updated file not published',
      )
    } else {
      await until(() => p.engine.issues.get(file)?.copy, 'missing remote copy')
      check(
        fs.readFileSync(join(folder, file), 'utf8') === '{"x":1}\n',
        'overwrote JSONL',
      )
      const copy = p.engine.issues.get(file).copy
      check(
        copy.startsWith('WebDAV-Recovery/') &&
          fs.readFileSync(join(folder, copy), 'utf8') === changed,
        'wrong remote copy',
      )
    }
    signal(
      'scope',
      JSON.stringify({
        id,
        rows,
        delta,
        templates: template(),
        JSONL: 'byte-equal',
        update: id === 'A' ? 'sent' : 'preserved both',
      }),
    )
  } catch (e) {
    signal('error', String(e) + e.stack)
  }
}
