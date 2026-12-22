import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { Activity } from '../src/presence'
import { setTimeout as delay } from 'node:timers/promises'

function plugin() {
  const output = buildSync({
    entryPoints: ['src/main.ts'],
    bundle: true,
    platform: 'node',
    external: ['obsidian'],
    write: false,
  })
  const mod = { exports: {} as any }
  const notices: string[] = []
  const obsidian = {
    Modal: class {},
    Plugin: class {},
    PluginSettingTab: class {},
    Notice: class {
      constructor(s: string) {
        notices.push(s)
      }
    },
  }
  new Function(
    'module',
    'exports',
    'require',
    'window',
    output.outputFiles[0].text,
  )(
    mod,
    mod.exports,
    (id: string) => (id === 'obsidian' ? obsidian : require(id)),
    globalThis,
  )
  const p = new mod.exports.default()
  p.activeNote = () => null
  p.status = { setText() {} }
  p.banner = {
    setText(v: string) {
      p.message = v
    },
  }
  return { p, notices, loadConfig: mod.exports.loadConfig }
}
test('plugin scheduler: changes arriving during a slow sync are coalesced and replayed once', async (t) => {
  const { p } = plugin()
  t.after(() => p.stop())
  const calls: string[][] = []
  let active = 0,
    peak = 0
  p.engine = {
    issues: new Map(),
    run: async (paths: Set<string>) => {
      calls.push([...paths])
      peak = Math.max(peak, ++active)
      if (calls.length === 1) await delay(850)
      active--
    },
  }
  p.full = false
  p.pending.add('old.md')
  const first = p.run()
  for (let i = 0; i < 100; i++) p.mark('new.md', true)
  p.mark('other.md', true)
  await first
  await delay(850)
  assert.equal(peak, 1)
  assert.deepEqual(calls, [['old.md'], ['new.md', 'other.md']])
})
test('plugin online UI: opt-in lines, one warning per writer group, offline fallback', async () => {
  const { p, notices } = plugin()
  const path = 'secret-note.md'
  p.activeNote = () => ({
    file: { path },
    getMode: () => 'source',
    editor: { getCursor: () => ({ line: 8 }), lineCount: () => 20 },
  })
  p.engine = { issues: new Map() }
  p.config.mode = 'collab'
  p.edited.set(path, Date.now())
  let activity: Activity | undefined
  p.live = {
    update: async (_path: string, a: Activity) => {
      activity = a
      return [{ alias: 'B', phase: '输入中', line: 2, total: 10 }]
    },
  }
  await p.heartbeat()
  assert.equal(activity?.phase, '输入中')
  assert.equal(activity?.line, undefined)
  assert.match(p.message, /B 正在编辑/)
  assert.match(p.banner.title, /第 2 行，共 10 行/)
  p.config.lines = true
  await p.heartbeat()
  assert.equal(activity?.line, 9)
  assert.equal(notices.length, 0)
  p.live.update = async () => {
    throw Error('offline')
  }
  await p.heartbeat()
  assert.equal(p.onlineKnown, false)
  assert.equal(p.message, '')
})

import { JSDOM } from 'jsdom'
test('non-modal hints preserve input focus, are dismissible, and respect focus mode', () => {
  const { p, notices } = plugin()
  const dom = new JSDOM('<main><textarea>输入</textarea></main>')
  const { document, HTMLElement } = dom.window
  Object.assign(HTMLElement.prototype, {
    createEl(this: HTMLElement, tag: string, op: { text: string }) {
      const el = document.createElement(tag)
      el.textContent = op.text
      this.append(el)
      return el
    },
    createSpan(this: any, opt: unknown) {
      return this.createEl('span', opt)
    },
  })
  const contentEl = document.querySelector('main')!,
    input = document.querySelector('textarea')!
  input.focus()
  const path = '笔记.md'
  p.activeNote = () => ({ file: { path }, contentEl })
  p.engine = { issues: new Map() }
  p.peers = [{ phase: '输入中', alias: '书房' }]
  p.peerPath = path
  p.edited.set(path, Date.now())
  for (let i = 0; i < 40; i++) p.drawHint()
  assert.equal(contentEl.querySelectorAll('.ink-hint').length, 1)
  assert.equal(document.activeElement, input)
  contentEl.querySelector('button')!.click()
  p.drawHint()
  assert.equal(contentEl.querySelector('.ink-hint'), null)
  p.engine.issues.set(path, { remote: 'id', message: '' })
  p.drawHint()
  assert.match(contentEl.textContent!, /查看差异/)
  p.config.mode = 'focus'
  p.drawHint()
  assert.equal(contentEl.querySelector('.ink-hint'), null)
  assert.equal(notices.length, 0)
  dom.window.close()
})
test('critical warning once, automatic network retries silent and fast checks never spin', async (t) => {
  const { p, notices } = plugin()
  t.after(() => p.stop())
  const texts: string[] = []
  p.status.setText = (s: string) => texts.push(s)
  p.engine = { issues: new Map(), run: async () => {} }
  await p.run()
  assert.deepEqual(texts, ['✓'])
  p.engine.run = async () => {
    throw Error('WebDAV HTTP 503')
  }
  await p.run()
  assert.equal(notices.length, 0)
  assert(!p.blocked)
  p.engine.run = async () => {
    throw Error('WebDAV HTTP 401')
  }
  await p.run()
  await p.run()
  assert(p.blocked)
  assert.equal(notices.length, 1)
  assert(!notices[0].includes('401'))
})
test('local device name and mute settings affect reminders only', async () => {
  const { p } = plugin()
  p.saveData = async () => {}
  p.activeNote = () => ({ file: { path: 'note.md' } })
  p.config.mode = 'collab'
  p.engine = { issues: new Map() }
  p.live = {
    update: async () => [],
    online: [
      { sameNote: true, id: 'test', activity: { alias: 'A', phase: '输入中' } },
    ],
  }
  await p.manage('test', '卧室', false)
  assert.match(p.message, /卧室/)
  await p.manage('test', '卧室', true)
  assert.equal(p.message, '')
  assert.equal(p.live.online.length, 1)
})
test('new content for locally removed file has its own quiet indicator', () => {
  const { p, notices } = plugin()
  p.engine = {
    issues: new Map([
      ['a.md', { message: '', removed: true, copy: 'saved.md' }],
    ]),
  }
  p.lastSuccess = Date.now()
  let label = ''
  p.status.setText = (s: string) => (label = s)
  p.drawStatus()
  assert.equal(label, '1 份新副本')
  p.acknowledge('saved.md')
  assert.equal(label, '✓')
  assert.equal(notices.length, 0)
})
test('batch keeps both independently and stops when paused', async (t) => {
  const { p } = plugin()
  t.after(() => p.stop())
  p.config.enabled = true
  const paths: string[] = []
  p.engine = {
    issues: new Map(),
    run: async (_: unknown, choice: any) => {
      paths.push(choice.path)
      if (paths.length === 2) p.config.enabled = false
    },
  }
  const done = await p.batch(
    ['1.md', '2.md', '3.md'].map((path) => ({
      path,
      issue: { message: '' },
      both: true,
    })),
  )
  assert.deepEqual(paths, ['1.md', '2.md'])
  assert.equal(done, 2)
})

test('private defaults, scoped upgrade and explicit opt-in survive reload', () => {
  const { p, loadConfig } = plugin()
  assert.equal(p.config.exclude, '')
  assert.equal(p.config.presence, false)
  assert.equal(p.config.lines, false)
  assert.equal(p.config.httpGrant, '')
  const old = {
    presence: true,
    lines: true,
    exclude: 'attachments/NAS视频\n私人',
    secret: 'test-id',
    enabled: true,
    smart: true,
  }
  const upgraded = loadConfig(old)
  assert.deepEqual(upgraded, {
    ...p.config,
    ...old,
    presence: false,
    lines: false,
  })
  const consent = { ...upgraded, presence: true, lines: true, httpGrant: 'ok' }
  assert.deepEqual(loadConfig(consent), consent)
})
