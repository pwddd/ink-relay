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
    app.setting.close()
    Object.assign(p.config, {
      channel: 'folder',
      url: join(folder, '..', 'scope-repo'),
      enabled: true,
    })
    await p.start()
    await until(async () => {
      if (p.busy) return false
      if (p.engine?.preview) await p.approve(p.engine.preview.token)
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
        JSONL: 'byte-equal',
        update: id === 'A' ? 'sent' : 'preserved both',
      }),
    )
  } catch (e) {
    signal('error', String(e))
  }
}
