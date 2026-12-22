import {
  Modal,
  Notice,
  Plugin,
  Setting,
  requestUrl,
  MarkdownView,
} from 'obsidian'
import { SharedText, notePath, type ResponseBody } from './shared'

export type HubConfig = { hubUrl: string; hubKey: string }
type Head = { path: string; device: string; time: number; revision: string }
type Device = { name: string; revoked: boolean; lastSeen: number | null }
type PluginHost = Plugin & { config: HubConfig }
export const endpoint = (input: string) => {
  const u = new URL(input)
  if (
    u.search ||
    u.hash ||
    u.username ||
    u.password ||
    (u.protocol !== 'https:' &&
      !(
        u.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
      ))
  )
    throw Error('请使用可信 HTTPS 服务地址')
  return u.href.replace(/\/+$/, '')
}
export async function send<T>(
  url: string,
  key: string,
  action: string,
  payload: object,
): Promise<T> {
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error('需要设备令牌')
  const res = await requestUrl({
    url: endpoint(url) + '/' + action,
    method: 'POST',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + key },
    body: JSON.stringify(payload),
    throw: false,
  })
  if (res.status === 409)
    throw Error('另一台设备有更新。已保留双方版本，请重新查看。')
  if (res.status === 401) throw Error('设备未授权或已撤销')
  if (res.status !== 200) throw Error('协作服务未完成请求 ' + res.status)
  return res.json
}
function controls(el: HTMLElement, label: string, action: () => unknown) {
  const b = el.createEl('button', { text: label })
  b.onclick = async () => {
    b.disabled = true
    try {
      await action()
    } catch (e) {
      new Notice(String(e))
    } finally {
      b.disabled = false
    }
  }
  return b
}
async function copy(p: PluginHost, text: string) {
  const f = await p.app.vault.create(
    'InkRelay-' + crypto.randomUUID() + '.md',
    text,
  )
  new Notice('已另存 ' + f.path)
}
export class WorkspaceHub extends Modal {
  constructor(private p: PluginHost) {
    super(p.app)
  }
  private call<T>(action: string, payload: object = {}) {
    const { hubUrl, hubKey } = this.p.config
    return send<T>(
      hubUrl,
      this.p.app.secretStorage.getSecret(hubKey) ?? '',
      action,
      payload,
    )
  }
  onOpen() {
    this.setTitle('续墨 · 共享工作区')
    const el = this.contentEl,
      p = this.p
    el.empty()
    el.createEl('p', {
      text: '仅向你指定的可信服务发送所选笔记。共享内容在服务端明文保存，独立于自动同步。请勿发送敏感信息。',
    })
    let url = p.config.hubUrl || '',
      key = ''
    new Setting(el).setName('服务地址').addText((t) =>
      t.setValue(url).onChange((v) => {
        url = v.trim()
      }),
    )
    new Setting(el).setName('设备令牌').addText((t) => {
      t.inputEl.type = 'password'
      t.onChange((v) => {
        key = v.trim()
      })
    })
    controls(el, '验证并保存', async () => {
      const address = endpoint(url),
        secret = key
      await send(address, secret, 'devices', {})
      const ref = 'ink-relay-hub-' + crypto.randomUUID()
      const old = p.config.hubKey
      p.app.secretStorage.setSecret(ref, secret)
      const next = { ...p.config, hubUrl: address, hubKey: ref }
      try {
        await p.saveData(next)
      } catch (e) {
        p.app.secretStorage.setSecret(ref, '')
        throw e
      }
      Object.assign(p.config, next)
      if (/^ink-relay-hub-[a-f0-9-]{36}$/.test(old))
        p.app.secretStorage.setSecret(old, '')
      this.onOpen()
    })
    if (!p.config.hubKey) return
    el.createEl('p', { text: '已保存的连接 · ' + p.config.hubUrl })
    controls(el, '断开共享服务', async () => {
      const old = p.config.hubKey
      await p.saveData({ ...p.config, hubUrl: '', hubKey: '' })
      p.config.hubKey = p.config.hubUrl = ''
      if (/^ink-relay-hub-[a-f0-9-]{36}$/.test(old))
        p.app.secretStorage.setSecret(old, '')
      this.onOpen()
    })
    const view = p.app.workspace.getActiveViewOfType(MarkdownView)
    if (view?.file && notePath(view.file.path)) {
      const path = view.file.path
      const read = () => {
        if (view.file?.path !== path) throw Error('请重新打开笔记')
        return view.editor.getValue()
      }
      el.createEl('h4', { text: path })
      controls(el, '创建或加入同名协作草稿', () => {
        const d = new Draft(p, path, read())
        d.open()
      })
      controls(el, '预览发布到共享区', async () => {
        const text = read()
        const rows = await this.call<Head[]>('list')
        const prior = rows.find((x) => x.path === path)
        const old = prior
          ? await this.call<Head & { text: string }>('get', { path })
          : undefined
        if (old && old.revision !== prior?.revision) throw Error('请刷新后重试')
        const m = new Modal(p.app)
        m.setTitle('确认发布 · ' + path)
        if (old) {
          m.contentEl.createEl('h4', { text: '当前共享版 · ' + old.device })
          m.contentEl.createEl('pre', { text: old.text })
        }
        m.contentEl.createEl('h4', { text: '将要发布的版本' })
        m.contentEl.createEl('pre', { text })
        controls(m.contentEl, '追加此版本', async () => {
          if (read() !== text) throw Error('本机内容已变化，请重新预览')
          await this.call('put', { path, text, base: prior?.revision ?? null })
          new Notice('共享版本已保存')
          m.close()
        })
        m.open()
      })
    }
    const list = el.createDiv()
    controls(el, '查看共享笔记', async () => {
      const rows = await this.call<Head[]>('list')
      list.empty()
      for (const r of rows) {
        const line = list.createEl('p', {
          text: r.path + ' · ' + r.device + ' ',
        })
        controls(line, '另存本机副本', async () => {
          const data = await this.call<Head & { text: string }>('get', {
            path: r.path,
          })
          if (
            data.path !== r.path ||
            data.revision !== r.revision ||
            typeof data.text !== 'string'
          )
            throw Error('版本已变化，请刷新')
          await copy(p, data.text)
        })
        controls(line, '加入草稿', async () => {
          const data = await this.call<Head & { text: string }>('get', {
            path: r.path,
          })
          new Draft(p, r.path, data.text).open()
        })
      }
    })
    controls(el, '设备与最近连接', async () => {
      const rows = await this.call<Device[]>('devices')
      list.empty()
      for (const d of rows)
        list.createEl('p', {
          text:
            d.name +
            ' · ' +
            (d.revoked ? '已撤销' : '已授权') +
            ' · ' +
            (d.lastSeen ? new Date(d.lastSeen).toLocaleString() : '尚未连接'),
        })
    })
  }
}
export class Draft extends Modal {
  private timer?: number
  private stopped = false
  private doc = new SharedText()
  private inFlight = false
  private dirty = false
  private composing = false
  private queued?: ResponseBody
  constructor(
    private p: PluginHost,
    private path: string,
    private seed: string,
  ) {
    super(p.app)
  }
  onOpen() {
    const el = this.contentEl,
      s = this.doc,
      p = this.p
    const { hubUrl: url, hubKey: ref } = p.config
    this.setTitle('协作草稿 · ' + this.path)
    const status = el.createEl('p', { text: '正在连接…' })
    const area = el.createEl('textarea', {
      cls: 'ink-draft',
      attr: { 'aria-label': '协作草稿' },
    })
    area.disabled = true
    const peers = el.createDiv()
    let edits = 0,
      ready = false
    area.addEventListener('compositionstart', () => {
      this.composing = true
    })
    area.addEventListener('compositionend', () => {
      this.composing = false
      area.oninput?.(new Event('input'))
    })
    area.oninput = () => {
      if (this.composing) return
      s.edit(area.value)
      this.dirty = true
      edits++
      status.setText('正在共享…')
    }
    const render = (r: ResponseBody) => {
      const start = s.cursor(area.selectionStart),
        end = s.cursor(area.selectionEnd)
      s.apply(r)
      if (area.value !== s.value) {
        area.value = s.value
        area.setSelectionRange(s.offset(start) ?? 0, s.offset(end) ?? 0)
      }
      ready = true
      area.disabled = false
      peers.empty()
      for (const peer of r.peers) {
        const at = s.offset(peer.cursor)
        if (at !== undefined) {
          const part = s.value.slice(0, at).split('\n')
          peers.createEl('div', {
            text:
              peer.device +
              ' · 第 ' +
              part.length +
              ' 行，第 ' +
              (part.at(-1)!.length + 1) +
              ' 列',
          })
        }
      }
      status.setText(
        this.dirty ? '正在共享…' : '已共享 · 另存副本后可在库内查看',
      )
    }
    const tick = async () => {
      if (this.stopped || this.inFlight || this.composing) return
      this.inFlight = true
      try {
        if (this.queued) {
          render(this.queued)
          this.queued = undefined
        }
        if (ref !== p.config.hubKey || url !== p.config.hubUrl)
          throw Error('连接已更换')
        const n = edits
        const reply = await send<ResponseBody>(
          url,
          p.app.secretStorage.getSecret(ref) ?? '',
          'room',
          { path: this.path, ...s.request(area.selectionStart, this.seed) },
        )
        if (this.stopped) return
        if (n === edits) this.dirty = false
        if (this.composing) this.queued = reply
        else render(reply)
      } catch (e) {
        status.setText('未连接 · 保留本机草稿，稍后重试。' + String(e))
      } finally {
        this.inFlight = false
      }
    }
    controls(el, '另存为新笔记', async () => {
      if (ready) await copy(p, area.value)
    })
    this.timer = window.setInterval(() => void tick(), 650)
    void tick()
  }
  onClose() {
    this.stopped = true
    window.clearInterval(this.timer)
    const area = this.contentEl.querySelector('textarea')
    if ((this.dirty || this.composing) && area) {
      const text = area.value
      void copy(this.p, text).catch(() => {
        const m = new Modal(this.p.app)
        m.setTitle('无法保存，请先复制未共享内容')
        m.contentEl.createEl('textarea', { cls: 'ink-draft' }).value = text
        m.open()
      })
    }
    this.doc.doc.destroy()
  }
}
export function registerHub(p: PluginHost) {
  p.addCommand({
    id: 'workspace-hub',
    name: '共享笔记、协作草稿与设备',
    callback: () => new WorkspaceHub(p).open(),
  })
}
