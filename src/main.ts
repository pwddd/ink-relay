import { Round, type Summary } from './diagnosis'
import { Report } from './report'
import { selected, advanced } from './preferences'
import { registerGuide } from './guide'
import { registerHub } from './companion'
import { storedKeys } from './privacy'
import { translate } from './i18n'
import { Archive } from './history'
import { join } from 'node:path'
import { connect, identity, type Channel } from './channels'
import { interval } from './safety'
import { MarkdownView, Notice, Plugin, TFile } from 'obsidian'
import { randomUUID } from 'node:crypto'
import { Presence, Activity } from './presence'
import { Dav, hash, syncPath as safe } from './dav'
import { Engine, Choice } from './engine'
import { Disk } from './local'
import { counts, explain, Hints, Mode } from './feedback'
import { Center, Compare, Settings, Downloads } from './ui'

export const defaults = {
  badges: true,
  deviceGroup: '',
  lanPath: '',
  channel: 'webdav' as Channel,
  region: 'us-east-1',
  hubUrl: '',
  hubKey: '',
  virtualHost: false,
  encrypted: false,
  keyRef: '',
  tokenRef: '',
  language: 'zh' as 'zh' | 'en',
  rateMB: 0,
  historyMB: 1024,
  url: '',
  user: '',
  secret: '',
  exclude: '',
  include: '',
  lazy: false,
  offlineDays: 30,
  autoPrune: false,
  reviewEach: false,
  httpGrant: '',
  privacyVersion: 1,
  enabled: false,
  directoryLockMode: false,
  presence: false,
  alias: '',
  lines: false,
  mode: 'standard' as Mode,
  notesOnly: false,
  hiddenFiles: false,
  advancedFiles: [] as string[],
  preferenceFiles: [] as string[],
  maxMB: 64,
  autoMerge: false,
  smart: false,
  delayHours: 24,
  retention: 30,
  adaptive: true,
  pollSeconds: 3,
  timeout: 60,
  protection: 30,
  muted: [] as string[],
  labels: {} as Record<string, string>,
}
export type Config = typeof defaults
export function loadConfig(saved?: Partial<Config> | null): Config {
  const config = { ...structuredClone(defaults), ...saved }

  config.preferenceFiles = selected(config)
  config.advancedFiles = advanced(config)
  config.hiddenFiles = config.hiddenFiles === true
  // Earlier versions enabled presence by default. Ask for fresh consent.
  if (saved?.privacyVersion !== defaults.privacyVersion) {
    config.presence = config.lines = false
    config.httpGrant = ''
    config.privacyVersion = defaults.privacyVersion
  }
  return config
}
export default class InkRelay extends Plugin {
  config = structuredClone(defaults)
  engine?: Engine
  private dav?: Dav
  live?: Presence
  private disk?: Disk
  archive?: Archive
  private archiveTimers = new Map<string, number>()
  recoveryDisk() {
    if (!this.manifest.dir) throw Error('插件目录不可用')
    return new Disk(
      this.app,
      this.manifest.dir,
      'offline',
      [],
      () => true,
      undefined,
      undefined,
      256 * 1048576,
    )
  }
  private backupSaved(path: string) {
    const disk = this.disk
    if (!disk?.archive || !disk.allowed(path) || !this.engine?.initialized)
      return
    window.clearTimeout(this.archiveTimers.get(path))
    this.archiveTimers.set(
      path,
      window.setTimeout(async () => {
        this.archiveTimers.delete(path)
        if (this.disk !== disk) return
        try {
          if (disk.size(path) > 8388608) {
            const f = await disk.fingerprint(path)
            await disk.archive?.captureStream(
              path,
              f.id,
              f.length,
              disk.chunks(path),
            )
            await disk.archive?.checkpoint()
            return
          }
          const bytes = await disk.read(path)
          if (bytes) await disk.archive?.capture(path, bytes, true)
        } catch (e) {
          if (this.disk === disk && this.archive)
            this.archive.warning =
              '部分本机版本未归档，请检查磁盘空间与文件权限。'
        }
      }, 1200),
    )
  }
  private status!: HTMLElement
  private banner!: HTMLElement
  private edited = new Map<string, number>()
  private checking = false
  private lastLive = 0
  private peerPath = ''
  private peers: Activity[] = []
  private hint?: HTMLElement
  private hints = new Hints()
  private viewed = new Set<string>()
  acknowledge(copy: string) {
    this.viewed.add(copy)
    this.drawStatus()
  }
  private pending = new Set<string>()
  private full = true
  busy = false
  private timer?: number
  private poll?: number
  private spinner?: number
  private spinning = false
  private epoch = 0
  private failures = 0

  private interaction = Date.now()
  private lastFull = 0
  nextPoll = 0
  rounds = 0
  lastDuration = 0
  report = ''
  auditController?: AbortController
  get tasks() {
    return [
      ...new Set([
        ...(this.engine?.inFlight ?? []),
        ...(this.engine?.queued ?? []),
        ...this.pending,
      ]),
    ]
  }
  get transfer() {
    return this.dav?.stats
  }
  async maintenance(job: 'audit' | 'export' | 'clear' | 'measure' | number) {
    const e = this.engine,
      d = this.disk
    if (!e || !d || this.busy || e.preview)
      throw Error('同步已在运行或等待确认')
    this.busy = true
    this.report = this.t('正在检查笔记')
    try {
      if (job === 'audit') {
        const controller = (this.auditController = new AbortController())
        const x = await e.audit(controller.signal, (done, total) => {
          this.report = this.t('正在检查笔记') + ' · ' + done + ' / ' + total
        })
        const local = await this.archive?.verify(controller.signal)
        this.report =
          this.config.language === 'en'
            ? (local
                ? 'Local objects ' +
                  local.objects +
                  ' · Unreferenced ' +
                  local.unreferenced +
                  ' · '
                : '') +
              'Verified remote objects ' +
              x.objects +
              ' · Paths to review ' +
              x.drift +
              [...e.auditPaths]
                .slice(0, 100)
                .map(([p, msg]) => '\n' + this.t(msg) + ' · ' + p)
                .join('')
            : (local
                ? '本机历史对象 ' +
                  local.objects +
                  ' · 未引用 ' +
                  local.unreferenced +
                  ' · '
                : '') +
              '已验证 ' +
              x.objects +
              ' 个远端对象。本机有 ' +
              x.drift +
              ' 个路径尚未一致。' +
              [...e.auditPaths]
                .slice(0, 100)
                .map(([p, msg]) => '\n' + this.t(msg) + ' · ' + p)
                .join('')
      } else if (typeof job === 'number' || job === 'export') {
        const r =
          job === 'export'
            ? await e.exportCurrent()
            : await e.recover(e.snapshots[job])
        this.report =
          this.config.language === 'en'
            ? 'Exported ' + r.count + ' files to WebDAV-Recovery/' + r.group
            : '已另存 ' + r.count + ' 个文件到 WebDAV-Recovery/' + r.group
      } else
        this.report =
          this.t(job === 'clear' ? '已释放 ' : '分块缓存 ') +
          ((await d.cacheSize(job === 'clear')) / 1048576).toFixed(1) +
          ' MiB'
    } catch (err) {
      if (this.auditController?.signal.aborted) {
        this.report = this.t('检查已取消')
        return
      }
      this.report = this.t(explain(err).message)
      if (job === 'audit' && explain(err).critical) this.fault(err)
      throw err
    } finally {
      this.auditController = undefined
      this.busy = false
      if (this.engine && !this.blocked) this.schedule(700)
      this.drawStatus()
    }
  }
  async approve(token: string) {
    const e = this.engine
    if (!e || this.busy || this.blocked || e.preview?.token !== token)
      return false
    e.approved = token
    this.full = true
    return this.run()
  }
  async batch(choices: Choice[]) {
    const engine = this.engine
    let completed = 0
    for (const choice of choices) {
      if (
        this.engine !== engine ||
        this.blocked ||
        engine?.preview ||
        this.busy ||
        !this.config.enabled
      )
        break
      if (await this.run(choice)) completed++
    }
    return completed
  }
  private device = ''
  lastSuccess = 0
  problem?: ReturnType<typeof explain>
  blocked = false
  summaries: Summary[] = []
  diagnostics: { time: number; message: string }[] = []
  activeNote() {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView)
    return view?.file && this.disk?.allowed(view.file.path) ? view : null
  }
  get myAlias() {
    return this.config.alias || '设备 ' + this.device.slice(-5)
  }
  private drawStatus() {
    const engine = this.engine
    const { conflicts, errors } = counts(engine?.issues ?? new Map())
    const updates = engine
      ? [...engine.issues.values()].filter(
          (v) => v.removed && v.copy && !this.viewed.has(v.copy),
        ).length
      : 0
    const rawStatus = this.blocked
      ? '! 同步已暂停'
      : engine?.preview
        ? '查看同步计划'
        : !engine
          ? '已暂停'
          : this.failures
            ? '等待重试'
            : conflicts
              ? '有 ' + conflicts + ' 项待确认'
              : errors
                ? errors + ' 项未同步'
                : updates
                  ? updates + ' 份新副本'
                  : engine.waiting
                    ? '◷ ' + engine.waiting
                    : this.pending.size || this.busy
                      ? this.t('↻ 正在同步')
                      : this.spinning
                        ? '↻ 正在同步'
                        : !this.lastSuccess
                          ? '…'
                          : '✓'
    const text = this.t(rawStatus)
    const title =
      this.problem?.message ||
      (updates
        ? '已移除的笔记在其他设备上有新内容'
        : !engine
          ? '同步已暂停'
          : this.lastSuccess
            ? (errors ||
              conflicts ||
              engine.waiting ||
              this.pending.size ||
              this.busy
                ? '上次检查 '
                : '本机与服务器已核对 · ') +
              new Date(this.lastSuccess).toLocaleTimeString()
            : '正在检查笔记')
    const state =
      this.archive?.warning && text === '✓' ? this.t('本机历史待检查') : text
    if (this.status.textContent !== state) this.status.setText(state)
    this.status.title =
      (this.archive?.warning && this.t(this.archive.warning)) ||
      'InkRelay · ' + this.t(title) + ' · ' + this.t('打开同步中心')
    this.status.setAttribute?.('aria-label', this.status.title)
    this.status.classList?.toggle(
      'ink-warning',
      !!(this.blocked || engine?.preview || conflicts || errors),
    )
    const same =
      this.peerPath && this.peerPath === this.activeNote()?.file?.path
    const peers = same ? this.peers : []
    const writer = peers.find((a) => a.phase === '输入中')
    const brief = writer
      ? writer.alias + ' 正在编辑'
      : peers.length + ' 台其他设备'
    const label =
      this.config.mode === 'focus' || !peers.length
        ? ''
        : this.config.mode === 'collab'
          ? brief
          : writer
            ? '另有设备正在编辑'
            : ''
    if (this.banner.textContent !== label) this.banner.setText(label)
    this.banner.title = label
      ? peers
          .map(
            (b) =>
              b.alias +
              ' · ' +
              b.phase +
              (b.line ? ' · 第 ' + b.line + ' 行，共 ' + b.total + ' 行' : ''),
          )
          .join('，')
      : ''
  }
  private drawHint() {
    const view = this.activeNote(),
      path = view?.file?.path
    const issue = path ? this.engine?.issues.get(path) : undefined
    const conflict = !!issue?.remote
    const writing = path && Date.now() - (this.edited.get(path) ?? 0) < 4000
    const other =
      this.peerPath === path && this.peers.find((p) => p.phase === '输入中')
    const key = conflict
      ? 'conflict:' + path + ':' + issue.remote + ':' + issue.time
      : 'editing:' + path
    const parent = view?.contentEl
    if (
      !parent ||
      !path ||
      this.config.mode === 'focus' ||
      this.blocked ||
      !this.hints.show(key) ||
      (!conflict && (!writing || !other))
    ) {
      this.hint?.remove()
      this.hint = undefined
      return
    }
    if (this.hint?.parentElement === parent && this.hint.dataset.key === key)
      return
    this.hint?.remove()
    const el = parent.ownerDocument.createElement('div')
    this.hint = el
    el.className = 'ink-hint'
    el.dataset.key = key
    el.setAttribute('role', 'status')
    el.createSpan({
      text: conflict
        ? issue.tombstone
          ? '另一台设备已移除这篇笔记。本机版本仍在。'
          : '这篇笔记有两个版本，都已保留。'
        : (other ? other.alias : '另一台设备') +
          '也在编辑这篇笔记。你可以继续写。',
    })
    if (conflict)
      el.createEl('button', { text: '查看差异' }).onclick = () =>
        this.compare(path)
    el.createEl('button', { text: conflict ? '稍后' : '知道了' }).onclick =
      () => {
        this.hints.dismiss(key)
        el.remove()
      }
    parent.prepend(el)
  }
  get onlineKnown() {
    return !!this.live && Date.now() - this.lastLive < 9000 && !!this.peerPath
  }
  private async heartbeat() {
    const live = this.live,
      engine = this.engine
    if (!live || !engine || this.blocked) return
    const view = this.activeNote(),
      path = view?.file?.path ?? ''
    if (this.checking) {
      if (!this.onlineKnown) {
        this.peers = []
        this.drawStatus()
        this.drawHint()
      }
      return
    }
    this.checking = true
    try {
      const activity: Activity = { alias: this.myAlias, phase: '查看中' }
      const modified = this.edited.get(path)
      if (engine.issues.has(path)) activity.phase = '待处理'
      else if (view && modified && view.getMode() === 'source') {
        if (Date.now() - modified < 4000) {
          activity.phase = '输入中'
          if (this.config.lines) {
            activity.line = view.editor.getCursor().line + 1
            activity.total = view.editor.lineCount()
          }
        } else
          activity.phase = engine.synced(path, hash(view.editor.getValue()))
            ? '已同步'
            : '待同步'
      }
      const started = Date.now()
      const peers = await live.update(path, activity)
      if (live !== this.live || path !== (this.activeNote()?.file?.path ?? ''))
        return
      if (Date.now() - started > 9000) throw Error('状态超时')
      this.lastLive = Date.now()
      this.peerPath = path
      this.peers = live.online
        ? live.online
            .filter((d) => d.sameNote && !this.config.muted.includes(d.id))
            .map((d) => ({
              ...d.activity,
              alias: this.config.labels[d.id] || d.activity.alias,
            }))
        : peers
    } catch {
      if (live === this.live) {
        this.lastLive = 0
        this.peers = []
      }
    } finally {
      this.checking = false
      this.drawStatus()
      this.drawHint()
    }
  }
  help!: ReturnType<typeof registerGuide>
  async onload() {
    const saved = await this.loadData()
    this.config = loadConfig(saved)
    if (this.manifest.dir)
      this.archive = new Archive(
        join(this.vaultPath, this.manifest.dir, 'local-history'),
        this.config.historyMB * 1048576,
        this.config.retention,
      )
    const key = 'ink-relay-device'
    this.device = localStorage.getItem(key) || randomUUID()
    localStorage.setItem(key, this.device)
    this.banner = this.addStatusBarItem()
    this.status = this.addStatusBarItem()
    for (const el of [this.banner, this.status]) {
      el.classList.add('ink-status')
      el.tabIndex = 0
      el.setAttribute('role', 'button')
      el.onclick = () => this.review()
      el.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          this.review()
        }
      }
    }
    this.drawStatus()
    this.addSettingTab(new Settings(this))
    registerHub(this)
    this.help = registerGuide(
      this,
      saved == null,
      false,
      () => this.config.language,
      () => {
        const settings = (this.app as any).setting
        if (!settings?.openTabById) {
          new Notice(
            this.config.language === 'en'
              ? 'Open InkRelay in Settings.'
              : '请在 Obsidian 设置中选择续墨。',
          )
          return
        }
        // Let Obsidian finish closing the guide and restore focus first.
        window.requestAnimationFrame(() => {
          settings.open()
          settings.openTabById(this.manifest.id)
        })
      },
    )
    this.addCommand({
      id: 'send-feedback',
      name: this.config.language === 'en' ? 'Send feedback' : '问题反馈',
      callback: () =>
        new Report(
          this.app,
          this.manifest.version,
          this.config.language,
        ).open(),
    })
    this.addCommand({
      id: 'review-next',
      name: '预演下一次同步',
      callback: () => void this.previewNext(),
    })
    this.addCommand({
      id: 'attachments',
      name: '按需下载附件',
      callback: () => this.attachmentList(),
    })
    this.addCommand({
      id: 'diagnostics',
      name: '导出脱敏诊断',
      callback: () => void this.diagnosticsFile(),
    })
    this.addCommand({
      id: 'sync',
      name: '立即同步',
      callback: () => this.now(),
    })
    this.addCommand({
      id: 'review',
      name: '打开同步中心',
      callback: () => this.review(),
    })
    this.addCommand({
      id: 'compare',
      name: '比较当前笔记的版本',
      callback: () => this.compare(this.activeNote()?.file?.path ?? ''),
    })
    this.addCommand({
      id: 'pause',
      name: '暂停或继续同步',
      callback: () => void this.toggle(),
    })
    this.app.workspace.onLayoutReady(() => {
      const v = this.app.vault
      this.registerEvent(
        this.app.workspace.on('file-menu', (menu, f) => {
          const e = this.engine
          if (
            !e ||
            !(f instanceof TFile) ||
            /\.(md|canvas|base)$/i.test(f.path) ||
            !this.disk?.allowed(f.path)
          )
            return
          const path = f.path
          const pinned = e.pinned.has(path)
          const add = (label: string, mode: 'pin' | 'unpin' | 'release') =>
            menu.addItem((item) =>
              item.setTitle(label).onClick(async () => {
                if (
                  this.busy ||
                  this.blocked ||
                  e !== this.engine ||
                  e.preview
                ) {
                  new Notice('请先完成当前同步')
                  return
                }
                this.busy = true
                try {
                  const dest = await e.manage(path, mode)
                  new Notice(
                    dest
                      ? '远端副本已校验，本机文件已移至 ' + dest
                      : mode === 'pin'
                        ? '已设为本机常驻'
                        : '已取消常驻',
                  )
                } catch (err) {
                  new Notice(String(err))
                } finally {
                  this.busy = false
                  this.now()
                }
              }),
            )
          add(
            pinned ? '续墨 · 取消常驻' : '续墨 · 本机常驻',
            pinned ? 'unpin' : 'pin',
          )
          if (!pinned) add('续墨 · 仅保留云端副本（本机移入废纸篓）', 'release')
        }),
      )
      const paint = () => {
        if (document.hidden) return
        const e = this.config.badges ? this.engine : undefined
        document
          .querySelectorAll<HTMLElement>('.nav-file-title[data-path]')
          .forEach((node) => {
            const p = node.dataset.path!
            const status = !e
              ? ''
              : e.issues.has(p)
                ? '待确认'
                : e.inFlight.has(p)
                  ? '同步中'
                  : this.pending.has(p) || e.queued.has(p)
                    ? '等待中'
                    : e.pinned.has(p)
                      ? '常驻'
                      : ''
            if (status && node.dataset.inkRelay !== status)
              node.dataset.inkRelay = status
            if (!status && node.dataset.inkRelay) delete node.dataset.inkRelay
          })
      }
      this.registerInterval(window.setInterval(paint, 1200))
      this.register(() =>
        document
          .querySelectorAll('[data-ink-relay]')
          .forEach((x) => x.removeAttribute('data-ink-relay')),
      )
      this.registerEvent(
        this.app.workspace.on('active-leaf-change', () => {
          this.interaction = Date.now()
          this.drawHint()
          void this.heartbeat()
        }),
      )
      this.registerEvent(
        this.app.workspace.on('editor-change', (editor, info) => {
          const p = info.file?.path
          if (!p || !this.disk?.allowed(p)) return
          if (this.disk.isEcho(p, () => editor.getValue())) return
          const last = this.edited.get(p) ?? 0
          this.interaction = Date.now()
          this.edited.set(p, Date.now())
          this.drawHint()
          if (Date.now() - last >= 4000) void this.heartbeat()
        }),
      )
      this.registerEvent(
        this.app.workspace.on('file-open', () => {
          this.lastLive = 0
          this.peers = []
          this.peerPath = ''
          this.drawHint()
          this.drawStatus()
          void this.heartbeat()
        }),
      )
      this.registerInterval(
        window.setInterval(() => {
          for (const [p, at] of this.edited)
            if (
              Date.now() - at >
              Math.max(60000, this.config.protection * 1000)
            ) {
              this.edited.delete(p)
              this.hints.expire(p)
            }
          void this.heartbeat()
        }, 3000),
      )
      this.registerEvent(
        v.on('create', (f) => {
          this.mark(f.path, f instanceof TFile)
          if (f instanceof TFile) {
            this.engine?.noteActivity(f.path)
            this.backupSaved(f.path)
          }
        }),
      )
      this.registerEvent(
        v.on('modify', (f) => {
          this.mark(f.path, f instanceof TFile)
          if (f instanceof TFile) {
            this.engine?.noteActivity(f.path)
            this.backupSaved(f.path)
          }
        }),
      )
      this.registerEvent(
        v.on('delete', (f) => {
          if (f instanceof TFile) this.engine?.noteRemoval(f.path)
          this.mark(f.path, f instanceof TFile)
        }),
      )
      this.registerEvent(
        v.on('rename', (f, p) => {
          if (f instanceof TFile) {
            this.engine?.noteRemoval(p, f.path)
            this.engine?.noteActivity(f.path)
          }
          this.mark(p, f instanceof TFile)
          this.mark(f.path, f instanceof TFile)
        }),
      )
      this.registerInterval(
        window.setInterval(() => {
          const gap =
            this.config.adaptive && Date.now() - this.interaction > 120000
              ? 1800000
              : 600000
          if (
            this.engine &&
            !this.blocked &&
            !this.engine.preview &&
            Date.now() - this.lastFull >= gap
          )
            this.now()
        }, 60000),
      )
      this.registerDomEvent(window, 'focus', () => {
        this.interaction = Date.now()
        if (this.engine && !this.blocked && !this.engine.preview)
          this.schedule(100)
      })
      this.registerDomEvent(window, 'online', () => {
        if (this.engine && !this.blocked && !this.engine.preview) this.now()
      })
      if (this.config.enabled) void this.start()
    })
  }
  onunload() {
    this.stop()
  }
  async previewNext() {
    const e = this.engine
    if (!e || this.busy || this.blocked || e.preview) {
      this.review()
      return
    }
    e.forcePreview = true
    this.full = true
    await this.run()
    if (e === this.engine) this.review()
  }
  attachmentList() {
    new Downloads(this).open()
  }
  async diagnosticsFile() {
    const group = 'Diagnostics-' + randomUUID()
    const report = {
      version: this.manifest.version,
      channel: this.config.channel,
      encrypted: this.config.encrypted,
      queued: this.pending.size,
      rounds: this.rounds,
      lastDuration: this.lastDuration,
      blocked: this.blocked,
      failures: this.failures,
      versions: this.engine?.versionCount,
      counts: counts(this.engine?.issues ?? new Map()),
      transfer: this.transfer,
      recent: this.summaries,
    }
    await this.recoveryDisk().exportFile(
      group,
      'report.json',
      Buffer.from(JSON.stringify(report, null, 2)),
    )
    new Notice('WebDAV-Recovery/' + group + '/report.json')
  }
  async diagnoseLock() {
    return this.dav?.diagnoseLock()
  }
  stop() {
    for (const timer of this.archiveTimers.values()) window.clearTimeout(timer)
    this.archiveTimers.clear()
    this.auditController?.abort()
    this.epoch++
    void this.live?.leave?.()
    this.dav?.close()
    this.dav = undefined
    this.report = ''
    this.rounds = 0
    this.lastDuration = 0
    this.nextPoll = 0
    this.engine = undefined
    this.disk = undefined
    this.live = undefined
    this.hint?.remove()
    this.hint = undefined
    this.peers = []
    this.peerPath = ''
    this.lastLive = 0
    this.lastSuccess = 0
    this.failures = 0
    this.blocked = false
    this.problem = undefined
    this.spinning = false
    window.clearTimeout(this.timer)
    window.clearTimeout(this.poll)
    window.clearTimeout(this.spinner)
    this.timer = undefined
    this.pending.clear()
    this.hints.clear()
    this.drawStatus()
  }
  async revokeHTTP() {
    this.config.httpGrant = ''
    this.config.enabled = false
    this.live = undefined // Never send a final presence request after revocation.
    this.stop()
    await this.saveData(this.config)
  }
  async toggle() {
    if (this.config.enabled && !this.blocked) {
      this.config.enabled = false
      this.stop()
    } else if (this.config.secret || this.config.channel === 'folder') {
      this.config.enabled = true
      await this.start()
    } else {
      new Notice('请先在续墨设置中连接服务器。')
      return
    }
    await this.saveData(this.config)
  }
  private fault(e: unknown, fatal = false) {
    const problem = (this.problem = explain(e))
    problem.message = this.t(problem.message)
    if (this.diagnostics[0]?.message !== problem.detail)
      this.diagnostics.unshift({ time: Date.now(), message: problem.detail })
    this.diagnostics.length = Math.min(50, this.diagnostics.length)
    if (fatal || problem.critical) {
      if (!this.blocked)
        new Notice(problem.message + this.t(' 打开续墨查看详情。'), 7000)
      this.blocked = true
      window.clearTimeout(this.timer)
      window.clearTimeout(this.poll)
    }
  }
  t(text: string) {
    return translate(this.config.language, text)
  }
  get vaultPath() {
    return (
      this.app.vault.adapter as import('obsidian').FileSystemAdapter
    ).getBasePath()
  }
  async start() {
    this.stop()
    const generation = this.epoch,
      c = this.config
    try {
      const password =
        c.channel === 'folder' ? '' : this.app.secretStorage.getSecret(c.secret)
      if (!this.manifest.dir) throw Error('找不到插件目录')
      const dav = (this.dav = connect(
        c,
        password ?? '',
        this.vaultPath,
        storedKeys(c, (id) => this.app.secretStorage.getSecret(id)),
      ))
      dav.owner = hash(this.device).slice(0, 12)
      dav.rate = Math.max(0, Math.min(100, c.rateMB)) * 1048576
      const disk = new Disk(
        this.app,
        this.manifest.dir,
        identity(c),
        c.exclude
          .split('\n')
          .map((x) => x.trim().replace(/\/+$/, ''))
          .filter(Boolean),
        () => generation === this.epoch,
        (p) => Date.now() - (this.edited.get(p) ?? 0) < c.protection * 1000,
        (p) => Date.now() - (this.edited.get(p) ?? 0) < 4000,
        c.maxMB * 1024 * 1024,
        c.notesOnly,
        (c.include || '')
          .split('\n')
          .map((x) => x.trim().replace(/\/+$/, ''))
          .filter(Boolean),
        c.lazy,
        {
          hiddenFiles: c.hiddenFiles,
          preferenceFiles: selected(c),
          advancedFiles: advanced(c),
        },
      )
      if (this.archive) {
        this.archive.quota = Math.max(1, c.historyMB) * 1048576
        this.archive.keep = Math.min(200, Math.max(1, c.retention || 30))
        disk.archive = this.archive
      }
      dav.parts = disk
      dav.maxBytes = c.maxMB * 1048576
      dav.urgent = () =>
        [...this.pending].some(
          (x) =>
            /\.(md|canvas|base)$/i.test(x) &&
            x === this.activeNote()?.file?.path,
        )
      const state = await disk.load()
      if (generation !== this.epoch) return
      this.disk = disk
      this.engine = new Engine(dav, disk, state)
      this.engine.guard = true
      this.engine.offlineDays = c.offlineDays
      this.engine.reviewEach = !!c.reviewEach
      this.engine.smart = c.smart
      this.engine.delay =
        Math.min(168, Math.max(1, c.delayHours || 24)) * 3600000
      this.engine.retention = Math.max(1, Math.min(200, c.retention || 30))
      this.engine.autoMerge = c.autoMerge
      this.engine.device =
        c.presence && !c.encrypted && c.channel === 'webdav' ? this.myAlias : ''
      this.now()
    } catch (e) {
      if (generation === this.epoch) {
        this.fault(e, true)
        this.drawStatus()
      }
    }
  }
  private mark(path: string, file: boolean) {
    if (!this.engine || this.blocked || !safe(path)) return
    if (file) this.pending.add(path)
    else this.full = true
    if (this.timer === undefined && !this.failures && !this.engine.preview)
      this.schedule(700)
  }
  private schedule(ms: number) {
    window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => {
      this.timer = undefined
      void this.run()
    }, ms)
  }
  now() {
    if (!this.engine || this.blocked || this.engine.preview) {
      this.review()
      return
    }
    this.full = true
    this.schedule(0)
  }
  async run(choice?: Choice): Promise<boolean> {
    const engine = this.engine
    if (!engine || this.blocked || this.busy) return false
    if (engine.preview && !engine.approved) return false
    const started = Date.now()
    this.busy = true
    window.clearTimeout(this.poll)
    const backend = this.dav
    const round = backend ? new Round(backend.stats) : undefined
    if (backend) backend.round = engine.roundInfo = round
    let failed = false
    const dirty = this.full ? undefined : this.pending
    this.pending = new Set()
    this.full = false
    if (!dirty || dirty.size || choice)
      this.spinner = window.setTimeout(() => {
        if (this.engine === engine && this.busy) {
          this.spinning = true
          this.drawStatus()
        }
      }, 1000)
    try {
      engine.active = this.activeNote()?.file?.path ?? ''
      engine.open = new Set(
        (this.app?.workspace.getLeavesOfType('markdown') ?? []).map(
          (l) => (l.view as MarkdownView).file?.path ?? '',
        ),
      )
      await engine.run(dirty, choice)
      if (engine === this.engine && engine.preview) {
        this.full = true
        this.problem = undefined
        this.failures = 0
        return false
      }
      if (!dirty) this.lastFull = Date.now()
      if (engine !== this.engine) return false
      const fatal = [...engine.issues.values()].find(
        (v) => !v.removed && !v.remote && explain(v.message).critical,
      )
      if (fatal) {
        round?.classify(fatal.message)
        this.fault(fatal.message)
        return false
      }
      this.failures = 0
      this.problem = undefined
      if (
        !dirty &&
        this.archive &&
        this.config.autoPrune &&
        this.archive.warning &&
        !engine.issues.size
      )
        await this.archive.prune()
      this.lastSuccess = Date.now()
      if (
        !this.live &&
        !this.config.encrypted &&
        this.config.presence &&
        this.config.channel === 'webdav' &&
        this.dav
      ) {
        this.live = new Presence(this.dav, this.device)
        void this.heartbeat()
      }
      return !choice || !engine.issues.has(choice.path)
    } catch (e) {
      if (engine !== this.engine) return false
      failed = true
      round?.classify(e)
      engine.approved = ''
      engine.preview = undefined
      this.full = true
      this.failures++
      this.fault(e)
      return false
    } finally {
      if (round && backend) {
        this.summaries.unshift(
          round.finish(
            engine !== this.engine
              ? '已暂停'
              : failed || this.blocked
                ? '未完成'
                : engine.preview
                  ? '等待确认'
                  : engine.issues.size
                    ? '有待处理项'
                    : '完成',
            engine.issues.size,
            engine.deferred.size,
          ),
        )
        this.summaries.splice(20)
        backend.round = engine.roundInfo = undefined
      }
      this.lastDuration = Date.now() - started
      this.rounds++
      this.busy = false
      window.clearTimeout(this.spinner)
      this.spinning = false
      if (this.engine && !this.blocked && !this.engine.preview) {
        if (engine !== this.engine) this.schedule(0)
        else if (!this.failures && (this.pending.size || this.full))
          this.schedule(700)
        else
          this.poll = window.setTimeout(
            () => void this.run(),
            (this.nextPoll = this.config.adaptive
              ? interval(
                  this.config.pollSeconds,
                  Date.now() - this.interaction,
                  this.peers.some((x) => x.phase === '输入中'),
                  typeof document !== 'undefined' && document.hidden,
                  this.failures,
                )
              : Math.min(
                  60000,
                  this.config.pollSeconds * 1000 * 2 ** this.failures,
                )),
          )
      }
      this.drawStatus()
      this.drawHint()
    }
  }
  async manage(id: string, label: string, muted: boolean) {
    if (label.trim()) this.config.labels[id] = label.trim().slice(0, 24)
    else delete this.config.labels[id]
    this.config.muted = this.config.muted.filter((k) => k !== id)
    if (muted) this.config.muted.push(id)
    await this.saveData(this.config)
    await this.heartbeat()
  }
  review() {
    const center = new Center(this)
    center.open()
    return center
  }
  compare(path: string) {
    const issue = this.engine?.issues.get(path)
    if (issue?.remote) new Compare(this, path, issue).open()
    else this.review()
  }
}
