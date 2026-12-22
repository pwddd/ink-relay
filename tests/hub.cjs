module.exports = async function demo(app, folder, id, url, token) {
  const fs = require('fs'),
    join = require('path').join
  const signal = (k, v = '1') => fs.writeFileSync(join(folder, '.' + k), v)
  const until = async (fn, label) => {
    for (let i = 0; i < 280; i++) {
      if (fn()) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw Error('timeout ' + label + ' ' + document.body.innerText.slice(-220))
  }
  const gate = (k) => until(() => fs.existsSync(join(folder, '.' + k)), k)
  const button = (label) =>
    Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent === label,
    )
  try {
    const p = app.plugins.getPlugin('ink-relay')
    await until(() => p?.config, 'loaded')
    const file = await app.vault.create('协作.md', '共同起点')
    const leaf = app.workspace.getLeaf()
    await leaf.openFile(file)
    await until(() => leaf.view.editor?.getValue() === '共同起点', 'ready')
    app.secretStorage.setSecret('ink-lab', token)
    p.config.hubUrl = url
    p.config.hubKey = 'ink-lab'
    app.commands.executeCommandById('ink-relay:workspace-hub')
    await until(() => button('创建或加入同名协作草稿'), 'workspace')
    button('创建或加入同名协作草稿').click()
    await until(
      () => document.querySelector('.ink-draft')?.value === '共同起点',
      'draft',
    )
    const area = document.querySelector('.ink-draft')
    signal('joined')
    await gate('edit')
    const i = { A: 0, B: 2, C: 4 }[id]
    area.setRangeText(id, i, i, 'end')
    area.dispatchEvent(new Event('input', { bubbles: true }))
    await until(() => area.value === 'A共同B起点C', 'converged')
    await until(() => document.body.innerText.includes('行，第'), 'cursor')
    button('另存为新笔记').click()
    await until(() => app.vault.getMarkdownFiles().length === 2, 'copy')
    if (
      (await app.vault.read(file)) !== '共同起点' ||
      leaf.view.editor.getValue() !== '共同起点'
    )
      throw Error('source replaced')
    const copy = app.vault.getMarkdownFiles().find((f) => f !== file)
    if ((await app.vault.read(copy)) !== 'A共同B起点C')
      throw Error('saved draft mismatch')
    signal('complete')
  } catch (e) {
    signal('error', String(e).replaceAll(token, '[redacted]'))
  }
}
