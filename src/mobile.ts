import { registerGuide } from './guide'
import {
  Plugin,
  Modal,
  Setting,
  Notice,
  requestUrl,
  TFile,
  type App,
} from 'obsidian'
import { registerHub } from './companion'
import { Dav, safe, hash, copies, key, limit } from './dav'
import { Engine, type State, type Choice } from './engine'
import { Round, type Summary } from './diagnosis'
type Config = {
  url: string
  user: string
  group: string
  ref: string
  enabled: boolean
  compatible: boolean
  notes: boolean
}
const empty: Config = {
  url: '',
  user: '',
  group: '',
  ref: '',
  enabled: false,
  compatible: false,
  notes: false,
}
const settingsKey = 'ink-relay-mobile-dav'
export function client(c: Config, password: string, recovery: string) {
  if (!password || !c.user || new URL(c.url).protocol !== 'https:')
    throw Error('请输入 HTTPS 目录、账号和密码')
  const suffix = c.group ? '-' + hash(c.group.normalize()).slice(0, 24) : ''
  const root = new URL(
    c.url.replace(/\/*$/, '/') + 'safe-sync-v1' + suffix + '/',
  )
  const dav = new Dav(c.url, c.user, password, 60000, c.compatible, true, '', {
    mobile: true,
    folder: {
      async request(method, name, h, b) {
        const url = new URL(name, root).href
        const headers = {
          ...h,
          Authorization:
            'Basic ' + Buffer.from(c.user + ':' + password).toString('base64'),
          'Cache-Control': 'no-cache',
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          const r = await Promise.race([
            requestUrl({
              url,
              method,
              headers,
              body: b ? Uint8Array.from(b).buffer : undefined,
              throw: false,
            }),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(Error('WebDAV 超时')),
                name === '' ? 8000 : name === 'index.json' ? 10000 : 60000,
              )
            }),
          ])
          if (r.arrayBuffer.byteLength > limit + 64) throw Error('响应过大')
          return {
            status: r.status,
            data: Buffer.from(r.arrayBuffer),
            tag: r.headers.etag ?? r.headers.ETag,
            date: r.headers.date,
          }
        } finally {
          clearTimeout(timer)
        }
      },
    },
  })
  dav.maxBytes = 16 * 1048576
  return dav.configure(!!recovery, recovery)
}
export class MobileDisk {
  constructor(
    private app: App,
    private stateKey: string,
    private notes: boolean,
    private active: () => boolean,
  ) {}
  allowed = (p: string) =>
    safe(p) &&
    key(p.split('/')[0]) !== key(this.app.vault.configDir) &&
    (!this.notes || /\.md$/i.test(p))
  list() {
    return this.app.vault
      .getFiles()
      .map((f) => f.path)
      .filter(this.allowed)
  }
  private check() {
    if (!this.active()) throw Error('同步已暂停')
  }
  recent = (p: string) =>
    this.app.workspace
      .getLeavesOfType('markdown')
      .some((l) => l.view.getState().file === p)
  async read(p: string) {
    this.check()
    if (!this.allowed(p)) throw Error('文件不在同步范围')
    const f = this.app.vault.getFileByPath(p)
    if (!f) {
      if (await this.app.vault.adapter.exists(p)) throw Error('文件仍在索引')
      return null
    }
    if (f.path !== p || f.stat.size > 16 * 1048576)
      throw Error('同名文件或附件超过 16 MiB')
    return Buffer.from(await this.app.vault.readBinary(f))
  }
  async create(p: string, b: Buffer) {
    if (!this.allowed(p)) throw Error('路径无效')
    await this.write(p, b)
  }
  private async write(p: string, b: Buffer) {
    this.check()
    const v = this.app.vault,
      dir = p.split('/').slice(0, -1).join('/')
    if (dir && !(await v.adapter.exists(dir)))
      await v.createFolder(dir).catch(async (err) => {
        if (!(await v.adapter.exists(dir))) throw err
      })
    this.check()
    if (await v.adapter.exists(p)) throw Error('文件已存在')
    this.check()
    const f = await v.createBinary(p, Uint8Array.from(b).buffer)
    if (hash(Buffer.from(await v.readBinary(f))) !== hash(b))
      throw Error('写入校验失败')
  }
  async copy(p: string, b: Buffer, kind: string) {
    const path =
      copies +
      '/' +
      kind +
      '-' +
      hash(p).slice(0, 16) +
      '-' +
      hash(b).slice(0, 20) +
      (p.endsWith('.md') ? '.md' : '.bin')
    const file = this.app.vault.getFileByPath(path)
    if (!file) await this.write(path, b)
    else if (
      hash(Buffer.from(await this.app.vault.readBinary(file))) !== hash(b)
    )
      throw Error('已有备份被修改')
    return path
  }
  assertSaved(p: string) {
    if (this.recent(p)) throw Error('请先关闭正在编辑的笔记')
  }
  async replace(p: string, old: Buffer, b: Buffer) {
    const f = this.app.vault.getFileByPath(p)
    if (!f || !this.allowed(p) || !p.toLowerCase().endsWith('.md'))
      throw Error('请保留两版')
    this.assertSaved(p)
    const text = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(b)
    await this.copy(p, old, '更新前')
    await this.app.vault.process(f, (current) => {
      this.check()
      this.assertSaved(p)
      if (!Buffer.from(current).equals(old)) throw Error('本机已变化')
      return text
    })
    if (!(await this.read(p))?.equals(b)) throw Error('更新后文件有变化')
  }
  async save(s: State) {
    this.check()
    this.app.saveLocalStorage(this.stateKey, JSON.stringify(s))
  }
}
export default class Mobile extends Plugin {
  config = { hubUrl: '', hubKey: '' }
  options = { ...empty }
  engine?: Engine
  dav?: Dav
  busy = false
  status = '尚未连接'
  rounds: Summary[] = []
  dirty = new Set<string>()
  failures = 0
  retryAt = 0
  lastFull = 0
  async onload() {
    const saved = await this.loadData()
    this.config = { ...this.config, ...saved }
    this.options = { ...empty, ...this.app.loadLocalStorage(settingsKey) }
    registerHub(this)
    const open = () => new Panel(this).open()
    registerGuide(this, saved == null, true, () => 'zh', open)
    this.addCommand({
      id: 'mobile-sync',
      name: 'WebDAV 同步与预演',
      callback: open,
    })
    this.addRibbonIcon('refresh-cw', 'WebDAV 同步与预演', open)
    this.app.workspace.onLayoutReady(() => {
      const mark = (f: { path: string }) => {
        if (f instanceof TFile) this.dirty.add(f.path)
      }
      const v = this.app.vault
      this.registerEvent(v.on('modify', mark))
      this.registerEvent(v.on('create', mark))
      this.registerEvent(v.on('delete', mark))
      this.registerEvent(
        v.on('rename', (f, p) => {
          mark(f)
          this.dirty.add(p)
        }),
      )
      const wake = () => {
        if (!document.hidden && this.engine && !this.engine.preview) {
          this.retryAt = 0
          void this.run()
        }
      }
      this.registerDomEvent(window, 'online', wake)
      this.registerDomEvent(document, 'visibilitychange', wake)
      this.registerInterval(
        window.setInterval(() => {
          if (
            !document.hidden &&
            Date.now() >= this.retryAt &&
            this.engine &&
            !this.engine.preview
          )
            void this.run()
        }, 5000),
      )
      if (this.options.enabled) this.start()
    })
  }
  onunload() {
    this.stop()
  }
  stop() {
    this.dav?.close()
    this.engine = undefined
    this.dav = undefined
    this.status = '已暂停'
  }
  start() {
    this.stop()
    try {
      const c = this.options
      const [pw, k] = JSON.parse(
        this.app.secretStorage.getSecret(c.ref) || '[]',
      )
      const dav = (this.dav = client(c, pw, k))
      const id =
        settingsKey +
        '-' +
        hash(
          JSON.stringify([
            new URL(c.url).href.replace(/\/+$/, ''),
            c.user,
            c.group.normalize(),
          ]),
        )
      const state = JSON.parse(this.app.loadLocalStorage(id) || 'null')
      const disk = new MobileDisk(this.app, id, c.notes, () => this.dav === dav)
      const e = (this.engine = new Engine(dav, disk, state || undefined))
      e.guard = true
      this.lastFull = 0
      void this.run()
    } catch {
      this.stop()
      this.status = '无法启动，请检查凭据和本地记录'
    }
  }
  async run(choice?: Choice) {
    const e = this.engine,
      d = this.dav
    if (!e || !d || this.busy || (e.preview && !e.approved)) return
    this.busy = true
    const round = (d.round = e.roundInfo = new Round(d.stats))
    this.status = '正在核对'
    try {
      const full =
        Date.now() - this.lastFull > 300000 || !!choice || !!e.approved
      const dirty = this.dirty
      this.dirty = new Set()
      await e.run(full ? undefined : dirty, choice)
      if (this.engine !== e) return
      if (full && !e.preview) this.lastFull = Date.now()
      this.failures = this.retryAt = 0
      this.status = e.preview
        ? '等待确认'
        : e.issues.size
          ? '有待处理项'
          : '已完成'
      if (e.preview) new Notice('续墨 · 请打开同步预演核对变化')
    } catch (err) {
      this.lastFull = 0
      e.approved = ''
      round.classify(err)
      if (e === this.engine) {
        if (
          /超时|离线|network|ECONN|ETIMEDOUT|offline|HTTP (408|429|502|503|504)|锁占用/i.test(
            String(err),
          ) &&
          !/提交结果未知/.test(String(err))
        ) {
          this.status = '等待重连'
          this.retryAt =
            Date.now() + Math.min(60000, 5000 * 2 ** this.failures++)
        } else {
          this.stop()
          this.status = '同步已暂停 · ' + String(err)
          this.options.enabled = false
          this.app.saveLocalStorage(settingsKey, this.options)
          new Notice('续墨 · 请检查连接或同步记录')
        }
      }
    } finally {
      this.rounds.unshift(
        round.finish(
          this.status.split(' · ')[0],
          e.issues.size,
          e.deferred.size,
        ),
      )
      this.rounds.splice(20)
      e.roundInfo = d.round = undefined
      this.busy = false
    }
  }
}
class Panel extends Modal {
  constructor(private p: Mobile) {
    super(p.app)
  }
  onOpen() {
    const p = this.p,
      el = this.contentEl,
      c = { ...p.options }
    el.empty()
    this.setTitle('续墨 · WebDAV')
    const update = () => {
      if (el.isConnected) this.onOpen()
    }
    const button = (name: string, run: () => Promise<void>) =>
      new Setting(el).addButton((b) =>
        b.setButtonText(name).onClick(async () => {
          if (p.busy && name !== '暂停自动同步') return
          b.setDisabled(true)
          try {
            await run()
            update()
          } catch (e) {
            new Notice(String(e))
            b.setDisabled(false)
          }
        }),
      )
    const status = el.createEl('p', { text: p.status })
    if (p.busy) {
      const timer = window.setInterval(() => {
        if (!el.isConnected || !p.busy || p.engine !== engine) {
          window.clearInterval(timer)
          update()
        }
      }, 500)
    }
    const engine = p.engine,
      view = engine?.preview
    if (engine) {
      button('暂停自动同步', async () => {
        p.stop()
        p.options.enabled = false
        p.app.saveLocalStorage(settingsKey, p.options)
      })
      if (view) {
        el.createEl('p', { text: view.reason })
        el.createEl('pre', {
          text: view.entries.map((x) => x.action + ' · ' + x.path).join('\n'),
        })
        button('确认以上变化', async () => {
          if (p.engine === engine && engine.preview === view) {
            engine.approved = view.token
            await p.run()
          }
        })
      } else {
        button('立即完整检查', async () => {
          p.lastFull = 0
          await p.run()
        })
        for (const [path, issue] of engine.issues) {
          el.createEl('p', { text: path + ' · ' + issue.message })
          if (issue.remote && issue.local && !issue.tombstone)
            button('保留两份', () => p.run({ path, issue, both: true }))
        }
      }
    } else {
      if (c.ref)
        button('继续同步', async () => {
          p.options.enabled = true
          p.app.saveLocalStorage(settingsKey, p.options)
          p.start()
        })
      let password = '',
        key = ''
      for (const name of ['url', 'user', 'group'] as const)
        new Setting(el)
          .setName(
            { url: 'HTTPS 目录', user: '账号', group: '设备组（可选）' }[name],
          )
          .addText((t) =>
            t.setValue(c[name]).onChange((v) => {
              c[name] = v.trim()
            }),
          )
      for (const label of ['密码', '恢复密钥（加密库必填）'])
        new Setting(el).setName(label).addText((t) => {
          t.inputEl.type = 'password'
          t.onChange((v) => {
            if (label === '密码') password = v
            else key = v.trim()
          })
        })
      new Setting(el).setName('仅 Markdown').addToggle((t) =>
        t.setValue(c.notes).onChange((v) => {
          c.notes = v
        }),
      )
      new Setting(el)
        .setName('兼容写入')
        .setDesc('仅限所有设备都使用续墨且服务端忽略条件写入时开启。')
        .addToggle((t) =>
          t.setValue(c.compatible).onChange((v) => {
            c.compatible = v
          }),
        )
      button('测试连接并启动', async () => {
        if (p.engine) return
        const next = {
          ...c,
          enabled: true,
          ref: 'ink-relay-' + crypto.randomUUID(),
        }
        const secret = JSON.stringify([password, key])
        const test = client(next, password, key)
        p.busy = true
        status.setText('正在检查连接')
        try {
          await test.test()
          p.app.secretStorage.setSecret(next.ref, secret)
          p.app.saveLocalStorage(settingsKey, next)
          const old = p.options.ref
          p.options = next
          if (/^ink-relay-[a-f0-9-]{36}$/.test(old))
            p.app.secretStorage.setSecret(old, '')
        } finally {
          test.close()
          p.busy = false
        }
        p.start()
      })
    }
    el.createEl('p', {
      text: '仅前台同步普通文件，每个文件最多 16 MiB。删除保留另一端，冲突副本在 WebDAV-Recovery。',
    })
    for (const r of p.rounds)
      el.createEl('p', {
        text:
          r.result +
          ' · ' +
          r.ms +
          ' ms · 请求 ' +
          r.requests +
          ' 次 · 检查 ' +
          r.checked +
          ' 项',
      })
  }
}
