import { Report } from './report'
import {
  preferences,
  selected,
  extended,
  advanced,
  extraName,
  staged,
} from './preferences'
import { connectionHelp, type CheckStep } from './connection'
import { WorkspaceHub } from './companion'
import { rebuild } from './rebuild'
import { storedKeys, generateKey, persistCredentials } from './privacy'
import { translate } from './i18n'
import { connect } from './channels'
import { coverage, warnings } from './health'
import { plainNote } from './safety'
import { Modal, PluginSettingTab, Setting, Notice } from 'obsidian'
import type InkRelay from './main'
import type { Config } from './main'
import { category, explain, Mode } from './feedback'
import { discover, hasExtras } from './optional'
import { Dav, preference } from './dav'
import type { Choice, Issue } from './engine'
import { compare, assemble, highlights, PickSide } from './merge'

function button(
  el: HTMLElement,
  text: string,
  fn: () => unknown,
  primary = false,
) {
  const b = el.createEl('button', { text })
  if (primary) b.classList.add('mod-cta')
  b.onclick = async () => {
    b.disabled = true
    try {
      await fn()
    } catch (e) {
      new Notice(explain(e).message)
    } finally {
      b.disabled = false
    }
  }
  return b
}
function detail(el: HTMLElement, text: string) {
  const d = el.createEl('details')
  d.createEl('summary', { text: '技术详情' })
  d.createEl('pre', { text })
}
function info(el: HTMLElement, text: string) {
  return el.createEl('p', { text, cls: 'ink-note' })
}
function row(el: HTMLElement, title: string, description: string) {
  const box = el.createDiv({ cls: 'ink-row' }),
    text = box.createDiv()
  text.createEl('strong', { text: title })
  if (description) info(text, description)
  return box.createDiv({ cls: 'ink-actions' })
}
const timestamp = (t?: number) => (t ? new Date(t).toLocaleString() : '')
const reasons = (issue: Issue) => {
  if (issue.tombstone) return issue.message
  if (issue.removed && !issue.message.startsWith('本地')) return issue.message
  if (issue.removed)
    return issue.copy
      ? '本机已移除，服务器有新修改。已在本机另存副本。'
      : '已从本机移除，服务器仍保留副本。'
  if (!issue.remote) return explain(issue.message).message
  if (issue.message.includes('空文件'))
    return '其中一份变成了空文件。请先检查内容。'
  if (issue.message.includes('刚在本机'))
    return '你刚改过这篇笔记，另一台设备又有更新。请核对原文件和另存的版本。'
  return '两边的修改都已保留。'
}
class Ask extends Modal {
  constructor(
    readonly p: InkRelay,
    readonly label: string,
    readonly text: string,
    readonly yes: () => Promise<void>,
  ) {
    super(p.app)
  }
  onOpen() {
    this.setTitle(this.label + '？')
    this.contentEl.createEl('p', { text: this.text })
    const actions = this.contentEl.createDiv({ cls: 'ink-actions' })
    button(actions, this.p.t('取消'), () => this.close())
    button(
      actions,
      this.label,
      async () => {
        await this.yes()
        this.close()
      },
      true,
    )
  }
}
function decide(
  p: InkRelay,
  choice: Choice,
  label: string,
  msg: string,
  done: () => void,
) {
  const engine = p.engine
  new Ask(p, label, msg, async () => {
    if (!engine || engine !== p.engine || p.blocked)
      throw Error('同步已暂停，请重新打开同步中心。')
    if (p.busy) {
      new Notice('正在同步，完成后即可继续。')
      return
    }
    if (await p.run(choice)) {
      done()
      new Notice(p.t('操作完成，原有版本已保留。'))
    } else
      new Notice(
        p.problem?.message ||
          explain(engine.issues.get(choice.path)?.message || '文件发生变化')
            .message,
      )
  }).open()
}
export class Compare extends Modal {
  private closed = false
  private engine
  constructor(
    private p: InkRelay,
    private path: string,
    private issue: Issue,
  ) {
    super(p.app)
    this.engine = p.engine
  }
  onClose() {
    this.closed = true
    this.contentEl.empty()
  }
  async onOpen() {
    const el = this.contentEl,
      p = this.p,
      path = this.path,
      issue = this.issue
    this.modalEl.classList.add('ink-modal')
    this.setTitle(this.p.t('比较版本 · ') + path)
    info(el, this.p.t('正在读取两个版本…'))
    if (!this.engine) return
    try {
      const data = await this.engine.inspect(path, issue)
      if (this.closed) return
      if (p.engine !== this.engine)
        throw Error('同步已暂停，请重新打开同步中心。')
      el.empty()
      info(
        el,
        p.t(reasons(issue)) + this.p.t(' 选择后会再次检查文件是否有变动。'),
      )
      const head = el.createDiv({ cls: 'ink-columns' })
      head.createEl('strong', {
        text:
          this.p.t('这台电脑 · ') +
          data.leftSize.toLocaleString() +
          this.p.t(' 字节'),
      })
      const v = [...this.engine.history]
        .reverse()
        .find((v) => v.path === path && v.hash === issue.remote)
      head.createEl('strong', {
        text:
          (v?.device || this.p.t('服务器')) +
          ' · ' +
          timestamp(issue.time) +
          ' · ' +
          data.rightSize.toLocaleString() +
          this.p.t(' 字节'),
      })
      const { localText: left, remoteText: right } = data
      const use = (label: string, msg: string, fields: Partial<Choice>) => {
        if (this.engine !== p.engine)
          throw Error('同步已暂停，请重新打开同步中心。')
        decide(p, { path, issue, ...fields }, label, msg, () => this.close())
      }
      if (left !== undefined && right !== undefined && plainNote(path)) {
        const parts = compare(left, right)
        const picks: PickSide[] = parts.map(() => 'left')
        const text = el.createEl('details', { cls: 'ink-preview' })
        text.createEl('summary', { text: this.p.t('预览合并结果') })
        const preview = text.createEl('pre')
        const update = () => {
          preview.textContent = assemble(parts, picks)
        }
        update()
        if (data.proposed !== undefined) {
          const proposed = data.proposed
          const d = el.createEl('details', { cls: 'ink-preview' })
          d.createEl('summary', {
            text: this.p.t('已找到互不重叠的修改 · 查看智能合并建议'),
          })
          d.createEl('pre', { text: proposed })
          button(
            d,
            this.p.t('采用智能合并'),
            () =>
              use(
                this.p.t('采用智能合并'),
                this.p.t('合并后的笔记会同步到其他设备。两份原稿都会保留。'),
                { merged: proposed },
              ),
            true,
          )
        }
        const grid = el.createDiv({ cls: 'ink-comparison' })
        for (const [i, part] of parts.entries()) {
          const pair = grid.createDiv({ cls: 'ink-columns' })
          const a = pair.createEl('pre'),
            b = pair.createEl('pre')
          const spans = highlights(part)
          if (spans)
            for (const span of spans) {
              if (!span.added)
                a.createEl(span.removed ? 'mark' : 'span', { text: span.value })
              if (!span.removed)
                b.createEl(span.added ? 'mark' : 'span', { text: span.value })
            }
          else {
            a.textContent = part.left
            b.textContent = part.right
          }
          if (!part.different) continue
          if (!part.left) a.createEl('i', { text: this.p.t('这里没有内容') })
          if (!part.right) b.createEl('i', { text: this.p.t('这里没有内容') })
          const options = grid.createDiv({ cls: 'ink-actions' })
          const controls: HTMLButtonElement[] = []
          const select = (n: number) => {
            picks[i] = (['left', 'right', 'both'] as const)[n]
            controls.forEach((control, k) =>
              control.setAttribute('aria-pressed', String(k === n)),
            )
            update()
          }
          for (const [n, label] of [
            this.p.t('选左侧'),
            this.p.t('选右侧'),
            this.p.t('两段都要'),
          ].entries())
            controls.push(button(options, label, () => select(n)))
          controls[0].setAttribute('aria-pressed', 'true')
        }
        if (parts.some((x) => x.different))
          button(el, this.p.t('使用所选段落'), () => {
            const merged = assemble(parts, picks)
            if (!merged.trim() || merged === left || merged === right) {
              new Notice('结果与原版相同或为空，请直接选择下方的完整版本。')
              return
            }
            use(
              this.p.t('合并所选段落'),
              this.p.t('请确认预览中的段落顺序和格式。两份原稿都会保留。'),
              { merged },
            )
          })
      } else if (
        preference(path) &&
        left !== undefined &&
        right !== undefined
      ) {
        const columns = el.createDiv({ cls: 'ink-columns' })
        for (const text of [left, right])
          columns.createEl('pre', { text, cls: 'ink-recovery-list' })
      } else {
        info(
          el,
          this.p.t('附件或较大的笔记请先查看副本。此处不会自动覆盖原文件。'),
        )
        if (issue.copy)
          button(el, this.p.t('打开服务器副本'), async () => {
            await p.app.workspace.openLinkText(issue.copy!, '', true)
          })
      }
      const actions = el.createDiv({ cls: 'ink-actions ink-footer' })
      button(actions, this.p.t('稍后处理'), () => this.close())
      if (!preference(path))
        button(actions, this.p.t('保留两份'), () =>
          use(
            this.p.t('保留两份'),
            this.p.t(
              '这台电脑的版本保留原名，服务器版本将以另一文件名另存，两份都会同步。',
            ),
            { both: true },
          ),
        )
      button(actions, this.p.t('使用这台电脑的版本'), () =>
        use(
          this.p.t('同步这台电脑的版本'),
          preference(path)
            ? this.p.t('上传本机偏好，服务器旧版仍可找回。')
            : this.p.t('其他设备可能更新这篇笔记，服务器旧版仍可找回。'),
          {},
        ),
      )
      if (
        !issue.tombstone &&
        !staged(path) &&
        (plainNote(path) || preference(path))
      )
        button(actions, this.p.t('使用服务器上的版本'), () =>
          use(
            preference(path)
              ? this.p.t('更新本机偏好')
              : this.p.t('更新这台电脑的笔记'),
            preference(path)
              ? this.p.t(
                  '先备份本机偏好，再使用服务器版本。可能需要重启 Obsidian 才能生效。',
                )
              : this.p.t('先保留本机副本，再用服务器内容更新当前笔记。'),
            { adopt: true },
          ),
        )
    } catch (e) {
      el.empty()
      info(el, explain(e).message)
      detail(el, String(e))
      button(el, this.p.t('重新检查'), () => {
        this.close()
        p.now()
      })
    }
  }
}
const sections = {
  overview: '最近活动',
  conflicts: '待确认',
  removed: '已移除',
  errors: '未同步',
  history: '版本历史',
  devices: '设备',
  tasks: '任务与性能',
  snapshot: '恢复与空间',
  debug: '诊断',
}
type Section = keyof typeof sections
export class Center extends Modal {
  private section: Section = 'overview'
  private filter = ''
  private page = 100
  private refresh?: number
  private header!: HTMLElement
  private nav!: HTMLElement
  private body!: HTMLElement
  private last = ''
  constructor(private p: InkRelay) {
    super(p.app)
  }
  onOpen() {
    const el = this.contentEl,
      p = this.p
    this.modalEl.classList.add('ink-modal')
    this.setTitle(this.p.t('续墨 · 同步中心'))
    this.header = el.createDiv({ cls: 'ink-head' })
    this.nav = el.createDiv({ cls: 'ink-nav' })
    const search = el.createEl('input', {
      cls: 'ink-search',
      placeholder: this.p.t('搜索笔记、文件夹或设备'),
    })
    search.oninput = () => {
      this.page = 100
      this.filter = search.value.trim().toLowerCase()
      this.draw()
    }
    this.body = el.createDiv()
    const controls = el.createDiv({ cls: 'ink-actions ink-footer' })
    button(
      controls,
      p.config.language === 'en' ? 'Local history' : '本机时光机',
      () => new TimeMachine(p).open(),
    )
    button(controls, this.p.t('刷新'), () => this.draw())
    button(controls, this.p.t('设置'), () => {
      const settings = (p.app as any).setting
      if (!settings?.openTabById) {
        new Notice('请在 Obsidian 设置中选择续墨。')
        return
      }
      this.close()
      settings.open()
      settings.openTabById(p.manifest.id)
    })
    const update = () => {
      const sig = [
        p.engine?.roundInfo?.done,
        p.engine?.roundInfo?.phase,
        p.lastSuccess,
        p.engine?.preview?.token,
        p.report,
        p.blocked,
        p.busy,
        p.config.enabled,
        p.report,
        p.archive?.warning,
        p.problem?.detail,
        p.onlineKnown,
      ].join('/')
      if (
        this.last !== sig &&
        !this.header.contains(el.ownerDocument.activeElement) &&
        !this.nav.contains(el.ownerDocument.activeElement)
      ) {
        this.last = sig
        this.drawHeader()
        if (
          this.section !== 'devices' &&
          !this.body.contains(this.body.ownerDocument.activeElement)
        )
          this.drawBody()
      }
    }
    this.draw()
    this.refresh = window.setInterval(update, 800)
  }
  onClose() {
    window.clearInterval(this.refresh)
    this.contentEl.empty()
  }
  private drawHeader() {
    const p = this.p,
      el = this.header
    el.empty()
    const headline = p.blocked
      ? this.p.t('同步已暂停')
      : p.engine?.preview
        ? this.p.t('请核对同步计划')
        : !p.engine
          ? this.p.t('已暂停')
          : p.problem
            ? this.p.t('等待重试')
            : p.busy
              ? this.p.t('正在检查笔记')
              : p.lastSuccess
                ? this.p.t('最近检查 · ') + timestamp(p.lastSuccess)
                : this.p.t('正在连接')
    const controls = row(
      el,
      headline,
      p.problem?.message || this.p.t('这台电脑 · ') + p.myAlias,
    )
    if (p.archive?.warning) info(el, p.t(p.archive.warning))
    if (p.problem) {
      detail(el, p.problem.detail)
      if (/publish.lock|提交锁/.test(p.problem.detail))
        button(el, p.t('检查上次提交'), async () => {
          const result = await p.diagnoseLock()
          info(
            el,
            p.t(
              result === 'published'
                ? '已看到上次提交。'
                : result === 'parent'
                  ? '服务器仍是上一版。'
                  : '暂时无法确认提交结果。',
            ),
          )
          info(
            el,
            p.t(
              '请先暂停其他设备，等待在途请求结束，再重试。持续占用时先备份远端目录，请管理员核对后处理。',
            ),
          )
        })
      if (!p.busy && p.engine)
        button(controls, p.t('清理缓存并重试'), () =>
          new Ask(
            p,
            p.t('清理缓存并重试'),
            p.t('只移除本机可重新下载的临时分块。'),
            async () => {
              if (p.busy || !p.engine) return
              await p.maintenance('clear')
              if (p.config.enabled) await p.start()
              this.draw()
            },
          ).open(),
        )
      button(
        controls,
        p.config.language === 'en' ? 'Test connection' : '重新检测连接',
        async () => {
          const c = p.config
          const d = connect(
            c,
            c.channel === 'folder'
              ? ''
              : (p.app.secretStorage.getSecret(c.secret) ?? ''),
            p.vaultPath,
            storedKeys(c, (id) => p.app.secretStorage.getSecret(id)),
          )
          try {
            await d.test()
            new Notice(
              p.config.language === 'en'
                ? 'Connection verified. Resume sync when ready.'
                : '连接已通过验证，可重新连接。',
            )
          } finally {
            d.close()
          }
        },
      )
    }
    if (p.engine && !p.engine.preview && !p.blocked) {
      button(controls, p.t('预演同步'), () => p.previewNext())
      if (p.engine.deferred.size)
        button(
          controls,
          p.t('按需下载附件') + ' · ' + p.engine.deferred.size,
          () => p.attachmentList(),
        )
    }
    if (p.engine?.preview && !p.blocked) {
      const plan = p.engine.preview
      const summary = new Map<string, number>()
      for (const x of plan.entries)
        summary.set(x.action, (summary.get(x.action) ?? 0) + 1)
      if (summary.size)
        info(
          el,
          [...summary].map(([name, n]) => p.t(name) + ' ' + n).join(' · '),
        )
      info(
        el,
        p.t(plan.reason) +
          this.p.t(' 共 ') +
          plan.entries.length +
          this.p.t(' 项。确认将应用全部项目，包括搜索结果以外的文件。'),
      )
      button(
        controls,
        this.p.t('确认并同步'),
        async () => {
          const ok = await p.approve(plan.token)
          if (!ok && p.engine?.preview)
            new Notice(this.p.t('文件有变化，请重新核对计划。'))
          this.draw()
        },
        true,
      )
    }
    if (p.engine && !p.blocked && !p.engine.preview)
      button(controls, this.p.t('立即同步'), () => p.now(), true)
    button(
      controls,
      p.blocked
        ? this.p.t('重新连接')
        : p.engine
          ? this.p.t('暂停同步')
          : this.p.t('继续同步'),
      async () => {
        await p.toggle()
        this.draw()
      },
    )
    this.nav.empty()
    if (p.engine?.preview) return
    const counts = { removed: 0, errors: 0, conflicts: 0 }
    for (const issue of p.engine?.issues.values() ?? [])
      counts[category(issue)]++
    for (const [key, label] of Object.entries(sections)) {
      const n = counts[key as keyof typeof counts]
      const b = button(this.nav, p.t(label) + (n ? ' ' + n : ''), () => {
        this.section = key as Section
        this.page = 100
        this.draw()
      })
      b.setAttribute('aria-pressed', String(this.section === key))
    }
  }
  private draw() {
    this.drawHeader()
    this.drawBody()
  }
  private drawBody() {
    const p = this.p,
      e = p.engine,
      el = this.body
    el.empty()
    let matched = 0
    const include = (v: string) =>
      v.toLowerCase().includes(this.filter) && ++matched <= this.page
    if (e?.preview) {
      for (const item of e.preview.entries)
        if (include(item.path + ' ' + item.action))
          row(el, item.path, p.t(item.action))
      if (!e.preview.entries.length)
        info(el, this.p.t('当前两边都没有待传输的笔记。'))
      if (matched > this.page)
        button(el, this.p.t('显示更多'), () => {
          this.page += 100
          this.drawBody()
        })
      return
    }
    if (this.section === 'debug' || this.section === 'tasks') {
      const r = e?.roundInfo
      if (r) {
        info(
          el,
          r.phase +
            ' · ' +
            r.done +
            ' / ' +
            r.total +
            ' · ' +
            [...e!.inFlight].join('、'),
        )
        button(el, '暂停同步', () => p.toggle())
      }
      for (const x of p.summaries.slice(0, this.section === 'debug' ? 20 : 1)) {
        const box = el.createEl('details')
        box.createEl('summary', {
          text:
            new Date(x.time).toLocaleTimeString() +
            ' · ' +
            x.result +
            ' · ' +
            x.ms +
            ' ms · ' +
            x.checked +
            ' 项',
        })
        if (x.failure) info(box, x.failure)
        info(
          box,
          Object.entries(x.phases)
            .map(([k, v]) => k + ' ' + v + ' ms')
            .join(' · '),
        )
        info(
          box,
          '请求 ' +
            x.requests +
            ' 次，发送 ' +
            x.sent +
            ' B，接收 ' +
            x.received +
            ' B，复用 ' +
            x.reused +
            ' B，其中局域网 ' +
            x.lan +
            ' B。重试 ' +
            x.retries +
            ' 次，复核目录 ' +
            x.probes +
            ' 次。',
        )
        info(
          box,
          Object.entries({ ...x.operations, ...x.actions })
            .map(([k, v]) => k + ' × ' + v)
            .join(' · '),
        )
        info(
          box,
          '待处理 ' +
            x.issues +
            ' 项，按需下载 ' +
            x.deferred +
            ' 项。' +
            (x.retries || x.probes ? '网络响应较慢，请检查存储连接。' : ''),
        )
      }
    }
    if (e && this.section === 'tasks') {
      const t = p.transfer
      info(
        el,
        '本次连接已检查 ' +
          p.rounds +
          ' 轮，最近耗时 ' +
          p.lastDuration +
          ' 毫秒。预计检查间隔 ' +
          p.nextPoll / 1000 +
          ' 秒。',
      )
      if (t)
        info(
          el,
          t.requests +
            ' 次请求 · ' +
            t.skipped +
            ' 次索引未变化 · 上传 ' +
            (t.sent / 1048576).toFixed(2) +
            ' MiB · 下载 ' +
            (t.received / 1048576).toFixed(2) +
            ' MiB · 复用分块 ' +
            (t.reused / 1048576).toFixed(2) +
            ' MiB',
        )
      info(
        el,
        '待处理 ' +
          p.tasks.length +
          ' 项，计划重查 ' +
          e.retries.length +
          ' 项。',
      )
      button(el, this.p.t('重新核对'), () => p.now())
      for (const path of p.tasks)
        if (include(path)) row(el, path, this.p.t('等待处理'))
      for (const [path, at] of e.retries)
        if (include(path)) row(el, path, '预计重查 · ' + timestamp(at))
    } else if (e && this.section === 'snapshot') {
      const summary = e.space,
        actions = el.createDiv({ cls: 'ink-actions' })
      info(
        el,
        e.versionCount +
          ' 条版本记录 · ' +
          summary.unique +
          ' 个内容对象，其中 ' +
          summary.old +
          ' 个仅历史引用，合计约 ' +
          (summary.oldBytes / 1048576).toFixed(2) +
          ' MiB（另有 ' +
          summary.unknown +
          ' 个旧对象大小未知）。展开的变更记录约 ' +
          (summary.bytes / 1048576).toFixed(2) +
          ' MiB。',
      )
      info(
        el,
        '快照记录变更前的服务器版本。另存会下载当前同步范围内的文件到恢复目录，不覆盖现有笔记。远端历史永久保留。',
      )
      const run = async (
        job: 'export' | 'audit' | 'measure' | 'clear' | number,
      ) => {
        if (p.engine !== e) return
        await p.maintenance(job)
        this.draw()
      }
      button(actions, '导出当前远端版本', () => run('export'))
      button(actions, '本机历史', () => new TimeMachine(p).open())
      button(actions, '查看已移除', () => {
        this.section = 'removed'
        this.draw()
      })
      if (p.auditController)
        button(actions, p.t('取消检查'), () => p.auditController?.abort())
      else
        button(actions, this.p.t('检查完整性'), async () => {
          const task = run('audit')
          this.draw()
          await task
        })
      button(actions, this.p.t('查看缓存大小'), () => run('measure'))
      button(actions, this.p.t('清理分块缓存'), () =>
        new Ask(
          p,
          this.p.t('清理缓存'),
          this.p.t('只移除本机可重新下载的临时分块。'),
          () => run('clear'),
        ).open(),
      )
      if (p.report) info(el, p.report)
      for (const [i, item] of e.snapshots.entries()) {
        const c = row(
          el,
          timestamp(item.time),
          '截至第 ' + item.count + ' 条记录',
        )
        button(c, this.p.t('另存快照'), () =>
          new Ask(
            p,
            this.p.t('另存快照'),
            this.p.t('会占用额外本机空间，请确认磁盘容量。'),
            async () => {
              if (e.snapshots[i] !== item) throw Error('快照发生变化')
              await run(i)
            },
          ).open(),
        )
      }
      return
    } else if (this.section === 'debug') {
      info(el, '诊断记录仅保留在本次会话中。分享前请检查是否包含私人路径。')
      for (const event of p.diagnostics)
        if (include(event.message))
          detail(el, timestamp(event.time) + ' · ' + event.message)
    } else if (this.section === 'devices') {
      row(el, p.myAlias, '这台电脑')
      if (!p.config.presence) info(el, this.p.t('已关闭在线状态共享。'))
      else if (!p.onlineKnown)
        info(el, '暂时无法获取在线状态。请打开一篇参与同步的笔记。')
      const devices = p.onlineKnown ? (p.live?.online ?? []) : []
      const all = new Set([
        ...devices.map((d) => d.id),
        ...Object.keys(p.config.labels),
        ...p.config.muted,
      ])
      for (const id of all) {
        const d = devices.find((x) => x.id === id),
          alias = d?.activity.alias || '离线设备 ' + id.slice(-5)
        const a = d?.activity
        if (!include(alias + (p.config.labels[id] || ''))) continue
        const controls = row(
          el,
          p.config.labels[id] || alias,
          d
            ? (d.sameNote ? '当前笔记 · ' : '其他笔记 · ') +
                a!.phase +
                (d.sameNote && a?.line
                  ? ' · 第 ' + a.line + ' 行，共 ' + a.total + ' 行'
                  : '')
            : this.p.t('当前未连接'),
        )
        const label = controls.createEl('input', {
          placeholder: this.p.t('本机备注'),
        })
        label.value = p.config.labels[id] || ''
        label.maxLength = 24
        const muted = p.config.muted.includes(id)
        button(controls, this.p.t('保存备注'), async () => {
          await p.manage(id, label.value, muted)
          this.draw()
        })
        button(
          controls,
          muted ? this.p.t('恢复提醒') : this.p.t('静音'),
          async () => {
            await p.manage(id, label.value, !muted)
            this.draw()
          },
        )
        if (!d)
          button(controls, this.p.t('移除记录'), async () => {
            await p.manage(id, '', false)
            this.draw()
          })
      }
      info(
        el,
        '备注和静音只影响本机提醒，不会停止同步。管理访问权限请使用服务器设置。',
      )
      return
    } else if (!e) {
      info(el, '连接后即可查看版本和文件状态。')
      return
    } else if (this.section === 'overview') {
      for (const item of e.undo) {
        if (!include(item.path)) continue
        const controls = row(
          el,
          item.path,
          '合并备份 · ' + timestamp(item.time),
        )
        button(controls, this.p.t('查看原稿'), () =>
          p.app.workspace.openLinkText(item.backup, '', true),
        )
        if (e.synced(item.path, item.after))
          button(controls, this.p.t('撤销合并'), () =>
            decide(
              p,
              {
                path: item.path,
                undo: item,
                issue: { local: item.after, remote: item.after, message: '' },
              },
              this.p.t('撤销合并'),
              this.p.t(
                '恢复这台电脑合并前的版本并同步，合并结果仍可从版本历史中找回。',
              ),
              () => this.draw(),
            ),
          )
      }
      for (const event of e.activity)
        if (include(event.path))
          row(el, event.path, event.action + ' · ' + timestamp(event.time))
    } else if (this.section === 'history') {
      for (let i = e.history.length - 1; i >= 0; i--) {
        const v = e.history[i]
        if (!include(v.path + ' ' + (v.device || ''))) continue
        const controls = row(
          el,
          v.path,
          (v.deleted
            ? v.movedTo
              ? '移至 ' + v.movedTo + ' · '
              : '移除前 · '
            : '') +
            timestamp(v.time) +
            (v.device ? ' · ' + v.device : ''),
        )
        button(controls, this.p.t('另存为新笔记'), async () => {
          const name = await e.restoreNote(v)
          p.now()
          new Notice('已另存为 ' + name)
        })
      }
    } else {
      if (this.section === 'conflicts') {
        const candidates = [...e.issues]
          .filter(
            ([path, x]) =>
              x.remote &&
              !x.tombstone &&
              !preference(path) &&
              path.toLowerCase().includes(this.filter),
          )
          .slice(0, this.page)
        if (candidates.length > 1)
          button(el, '为这 ' + candidates.length + ' 项保留两份', () =>
            new Ask(
              p,
              this.p.t('批量保留两份'),
              this.p.t(
                '本机保留原名，服务器版本将各自另存。逐项重新检查，已变化的项目会跳过。',
              ),
              async () => {
                if (p.engine !== e) return
                const n = await p.batch(
                  candidates.map(([path, issue]) => ({
                    path,
                    issue,
                    both: true,
                  })),
                )
                new Notice(
                  '已处理 ' +
                    n +
                    ' 项，另有 ' +
                    (candidates.length - n) +
                    ' 项需要重新核对。',
                )
                this.draw()
              },
            ).open(),
          )
      }
      for (const [path, issue] of e.issues) {
        if (category(issue) !== this.section || !include(path)) continue
        const controls = row(el, path, p.t(reasons(issue)))
        if (issue.remote)
          button(controls, this.p.t('查看差异'), () => p.compare(path), true)
        if (issue.removed) {
          if (issue.copy)
            button(
              controls,
              issue.copy.includes('回收站-')
                ? this.p.t('查看回收站原件')
                : this.p.t('查看新副本'),
              async () => {
                await p.app.workspace.openLinkText(issue.copy!, '', true)
                p.acknowledge(issue.copy!)
              },
            )
          button(controls, this.p.t('查看历史'), () => {
            this.filter = path.toLowerCase()
            this.contentEl.querySelector('input')!.value = path
            this.section = 'history'
            this.draw()
          })
        }
        if (this.section === 'errors') {
          detail(controls, issue.message)
          button(controls, this.p.t('重试'), () => p.now())
        }
      }
    }
    if (!matched)
      info(
        el,
        this.filter
          ? this.p.t('没有符合条件的记录。')
          : this.p.t('这里暂时没有记录。'),
      )
    if (matched > this.page)
      button(el, this.p.t('显示更多'), () => {
        this.page += 100
        this.drawBody()
      })
  }
}
class TimeMachine extends Modal {
  constructor(private p: InkRelay) {
    super(p.app)
  }
  onOpen() {
    void this.show().catch((e) => info(this.contentEl, String(e)))
  }
  private async show() {
    const p = this.p,
      a = p.archive,
      el = this.contentEl
    const tr = (zh: string, en: string) =>
      p.config.language === 'en' ? en : zh
    if (!a) return
    this.setTitle(tr('本机时光机', 'Local history'))
    el.empty()
    const target = el.createEl('input', {
      placeholder: tr('库外已有目录的绝对路径', 'Absolute path outside vault'),
    })
    button(el, tr('在新文件夹重建索引', 'Rebuild in a new folder'), () => {
      const path = target.value
      new Ask(
        p,
        tr('从本机历史重建', 'Rebuild from local history'),
        tr(
          '将在所选目录内创建全新的明文同步库。仅包含已归档且未清理的版本。请先暂停各端同步。',
          'Creates a separate unencrypted repository with retained local history. Pause all clients first.',
        ),
        async () => {
          if (p.engine || p.busy) throw Error('请暂停同步')
          const r = await rebuild(a, p.vaultPath, path)
          info(el, r.dir + ' · ' + r.files + tr(' 个文件', ' files'))
        },
      ).open()
    })
    const { rows, bytes } = await a.list()
    info(
      el,
      tr(
        '仅含本机已归档的版本。恢复会另存到 WebDAV-Recovery，不会改动现有文件。',
        'Archived versions only. Recovery creates new files in WebDAV-Recovery. Originals are unchanged.',
      ),
    )
    info(
      el,
      rows.length +
        tr(' 条记录 · ', ' versions · ') +
        (bytes / 1048576).toFixed(1) +
        ' / ' +
        Math.floor(a.quota / 1048576) +
        ' MiB',
    )
    if (a.warning) info(el, tr(a.warning, translate('en', a.warning)))
    if (!rows.length) return
    const filter = el.createEl('input', {
      cls: 'ink-search',
      placeholder: tr('按文件名搜索', 'Filter by path'),
    })
    const preview = el.createDiv(),
      list = el.createDiv()
    const confirm = (selected: typeof rows) => {
      preview.empty()
      list.empty()
      info(
        preview,
        tr('核对恢复范围 · ', 'Review recovery · ') +
          selected.length +
          tr(' 个文件', ' files'),
      )
      const paths = preview.createEl('pre', { cls: 'ink-recovery-list' })
      paths.setText(
        selected.map((r) => r.path + ' · ' + timestamp(r.time)).join('\n'),
      )
      button(preview, tr('返回', 'Back'), draw)
      if (!selected.length) return
      button(
        preview,
        tr('确认另存', 'Export copies'),
        async () => {
          const path = await a.restore(p.recoveryDisk(), selected)
          preview.empty()
          info(preview, tr('已恢复到 ', 'Exported to ') + path)
          button(preview, tr('返回', 'Back'), draw)
        },
        true,
      )
    }
    let limit = 50
    const draw = () => {
      list.empty()
      preview.empty()
      const subset = rows.filter((r) =>
        r.path.toLowerCase().includes(filter.value.trim().toLowerCase()),
      )
      for (const r of subset.slice(0, limit)) {
        const controls = row(
          list,
          r.path,
          timestamp(r.time) + ' · ' + r.size + ' B',
        )
        if (!r.removed)
          button(controls, tr('恢复此版', 'Recover version'), () =>
            confirm([r]),
          )
        else info(controls, tr('已移除', 'Removed'))
        if (r.path.includes('/'))
          button(controls, tr('恢复所在目录', 'Recover folder'), () =>
            confirm(a.at(r, r.path.slice(0, r.path.lastIndexOf('/')))),
          )
        button(
          controls,
          tr('查看当时的全部文件', 'All archived paths at this point'),
          () => {
            confirm(a.at(r))
          },
        )
      }
      if (subset.length > limit)
        button(list, tr('加载更多', 'Show more'), () => {
          limit += 50
          draw()
        })
    }
    filter.oninput = () => {
      limit = 50
      draw()
    }
    draw()
    button(el, '隔离未引用的历史对象', () =>
      new Ask(
        p,
        '先核对本机历史',
        '将未被任何版本引用的对象移到本机历史下的独立目录。不会删除内容，核对后可手动移走。',
        async () => {
          const r = await a.quarantine()
          new Notice(
            r.count
              ? '已隔离 ' + r.count + ' 项至 ' + r.folder
              : '没有未引用的对象',
          )
        },
      ).open(),
    )
    button(el, tr('清理旧版本', 'Prune old versions'), () =>
      new Ask(
        p,
        tr('清理本机历史', 'Prune local history'),
        tr(
          '不可撤销。每个文件仅保留最近 ',
          'Irreversible. Versions to keep per path: ',
        ) +
          a.keep +
          tr(' 版，不影响服务器。', '; server history is unchanged.'),
        async () => {
          await a.prune()
          await this.show()
        },
      ).open(),
    )
  }
}

export class Settings extends PluginSettingTab {
  constructor(private p: InkRelay) {
    super(p.app, p)
  }
  private revision = 0
  hide() {
    this.revision++
  }
  display() {
    this.form(structuredClone(this.p.config))
  }
  private form(
    c: Config,
    active = 0,
    draft = {
      password: '',
      recovery: '',
      session: '',
      confirmed: false,
      removeToken: false,
    },
  ) {
    const p = this.p,
      root = this.containerEl,
      revision = ++this.revision
    const label = (text: string) => translate(c.language, text)
    const tr = (zh: string, en: string) => (c.language === 'en' ? en : zh)
    root.empty()
    const wrapper = root.createDiv({ cls: 'ink-settings' })
    const nav = wrapper.createDiv({ cls: 'ink-nav' })
    const pages = [
      tr('连接', 'Connection'),
      tr('同步范围', 'Files'),
      tr('备份与冲突', 'History & conflicts'),
      tr('协作与提醒', 'Collaboration'),
      tr('高级', 'Advanced'),
    ].map((title, i) => {
      const tab = nav.createEl('button', { text: title })
      tab.onclick = () => select(i)
      const panel = wrapper.createDiv({ cls: 'ink-page' })
      return { tab, panel }
    })
    const select = (index: number) => {
      active = index
      pages.forEach(({ tab, panel }, i) => {
        panel.hidden = i !== index
        tab.setAttribute('aria-pressed', String(i === index))
      })
      root.scrollTop = 0
    }
    const help = nav.createEl('button', {
      cls: 'ink-help',
      text: tr('使用帮助', 'Getting started'),
    })
    help.onclick = () => p.help(() => select(0), c.language)
    nav.createEl('button', {
      cls: 'ink-feedback',
      text: tr('问题反馈', 'Feedback'),
    }).onclick = () => new Report(p.app, p.manifest.version, c.language).open()
    select(active)
    let el: HTMLElement = pages[0].panel
    const footer = wrapper.createDiv({ cls: 'ink-settings-footer' })
    const result = footer.createDiv({ cls: 'ink-check' })
    result.setAttribute('aria-live', 'polite')
    result.hidden = true
    const resetResult = () => {
      result.hidden = true
      result.empty()
    }
    for (const event of ['input', 'change', 'click'])
      wrapper.addEventListener(
        event,
        (e) => {
          if (
            (e.target as HTMLElement).closest('.ink-page') &&
            (event !== 'click' ||
              (e.target as HTMLElement).closest('.checkbox-container,button'))
          )
            resetResult()
        },
        true,
      )
    const { panel: protection } = pages[2]
    const intro = (page: number, zh: string, en: string) => {
      el = pages[page].panel
      info(el, tr(zh, en))
    }
    let { password, recovery, session, confirmed, removeToken } = draft
    intro(
      0,
      '填写同步位置，测试通过后点「保存并开启」。首次同步前可以核对变更。',
      'Choose storage, test the connection, then save. Review changes before your first sync.',
    )
    let compatibility: import('obsidian').ToggleComponent | undefined
    const presenceRows: HTMLElement[] = []
    const toggle = (
      name: string,
      desc: string,
      key:
        | 'directoryLockMode'
        | 'autoMerge'
        | 'presence'
        | 'lines'
        | 'adaptive'
        | 'smart',
    ) =>
      new Setting(el)
        .setName(name)
        .setDesc(desc)
        .addToggle((t) => {
          if (key === 'directoryLockMode') compatibility = t
          if (key === 'presence' || key === 'lines') {
            const row = t.toggleEl.closest<HTMLElement>('.setting-item')!
            row.hidden = !!c.encrypted
            presenceRows.push(row)
          }
          t.setValue(c[key]).onChange((v) => {
            c[key] = v
          })
        })
    const slider = (
      name: string,
      key:
        | 'rateMB'
        | 'historyMB'
        | 'maxMB'
        | 'pollSeconds'
        | 'timeout'
        | 'protection'
        | 'delayHours'
        | 'retention',
      min: number,
      max: number,
      unit: string,
    ) => {
      const s = new Setting(el).setName(name).setDesc(c[key] + unit)
      s.addSlider((t) =>
        t
          .setLimits(min, max, 1)
          .setValue(c[key])
          .setDynamicTooltip()
          .onChange((v) => {
            c[key] = v
            s.setDesc(v + unit)
          }),
      )
    }
    let refreshHTTP = () => {}
    const resetHTTP = () => {
      c.httpGrant = ''
      refreshHTTP()
    }
    const language = () => {
      new Setting(el).setName('语言 · Language').addDropdown((t) =>
        t
          .addOptions({ zh: '简体中文', en: 'English' })
          .setValue(c.language)
          .onChange((v) => {
            c.language = v === 'en' ? 'en' : 'zh'
            this.form(c, active, {
              password,
              recovery,
              session,
              confirmed,
              removeToken,
            })
          }),
      )
    }
    new Setting(el).setName(tr('存储方式', 'Storage')).addDropdown((t) =>
      t
        .addOptions({
          webdav: 'WebDAV',
          s3: 'S3',
          folder: tr('本地文件夹', 'Local folder'),
        })
        .setValue(c.channel)
        .onChange((v) => {
          c.channel = v as Config['channel']
          c.tokenRef = c.keyRef = c.secret = c.url = c.user = c.httpGrant = ''
          c.encrypted = c.virtualHost = c.directoryLockMode = c.presence = false
          this.form(c)
        }),
    )
    const folder = c.channel === 'folder',
      s3 = c.channel === 's3'
    const check = el.createDiv()
    void warnings(p.app, p.vaultPath)
      .then((names) => {
        if (names.length)
          info(
            check,
            tr(
              '可能有其他同步工具在使用此库。请先核对，避免同时写入。',
              'Possible sync tools detected. Avoid concurrent writers. ',
            ) + names.join(' · '),
          )
      })
      .catch(() =>
        info(
          check,
          tr(
            '无法检测，请手动检查其他同步工具。',
            'Check other sync tools manually.',
          ),
        ),
      )
    info(
      el,
      folder
        ? tr(
            '使用库外已有的独立目录。仅用于同一文件系统，不要通过网盘客户端复制同步目录。',
            'Choose a separate existing folder outside your vault. Use one shared filesystem, not replicated folders.',
          )
        : s3
          ? tr(
              '填写含存储桶的 HTTPS 地址和可选英文前缀。需要条件写入权限。',
              'Use an HTTPS URL with bucket and optional ASCII prefix. Conditional writes are required.',
            )
          : tr(
              '先在服务器上建一个专用文件夹。填写它的 WebDAV 地址，例如 https://dav.example.com/notes/。',
              'Create a dedicated folder first. Enter its WebDAV URL, e.g. https://dav.example.com/notes/.',
            ),
    )
    if (s3)
      new Setting(el).setName(tr('区域', 'Region')).addText((t) =>
        t.setValue(c.region).onChange((v) => {
          c.region = v.trim()
        }),
      )
    new Setting(el)
      .setName(
        folder
          ? tr('目录绝对路径', 'Absolute folder path')
          : s3
            ? 'S3 URL'
            : tr('WebDAV 目录', 'WebDAV URL'),
      )
      .addText((t) =>
        t
          .setPlaceholder(
            folder ? '/…' : s3 ? 'https://host/bucket/prefix/' : 'https://…',
          )
          .setValue(c.url)
          .onChange((v) => {
            if (c.url !== v.trim() && c.channel === 'webdav') {
              c.directoryLockMode = false
              compatibility?.setValue(false)
            }
            c.url = v.trim()
            resetHTTP()
          }),
      )
    if (!folder)
      new Setting(el)
        .setName(s3 ? 'Access Key ID' : tr('账号', 'Account'))
        .addText((t) =>
          t.setValue(c.user).onChange((v) => {
            c.user = v.trim()
            resetHTTP()
          }),
        )
    if (!folder)
      new Setting(el)
        .setName(
          s3
            ? 'Secret Access Key'
            : tr('密码或应用令牌', 'Password or app token'),
        )
        .setDesc(
          label('保存到 Obsidian 密钥库。连接地址和账号不变时可以留空。'),
        )
        .addText((t) => {
          t.inputEl.type = 'password'
          t.setValue(password).onChange((v) => {
            password = v
          })
        })
    const getPassword = () => {
      if (folder) return ''
      const value =
        password ||
        (c.channel === p.config.channel &&
          c.url === p.config.url &&
          c.user === p.config.user &&
          c.secret &&
          p.app.secretStorage.getSecret(c.secret))
      if (!c.url) throw Error('缺少目录地址')
      if (!c.user) throw Error('缺少账号')
      if (!value) throw Error('缺少密码')
      return value
    }

    if (s3) {
      new Setting(el)
        .setName(tr('存储桶名已包含在主机名中', 'Virtual-hosted bucket URL'))
        .addToggle((t) =>
          t.setValue(!!c.virtualHost).onChange((v) => {
            c.virtualHost = v
          }),
        )
      new Setting(el).setName('Session token').addText((t) => {
        t.inputEl.type = 'password'
        t.setValue(session).onChange((v) => {
          session = v.trim()
        })
      })
      new Setting(el)
        .setName(tr('移除临时令牌', 'Remove session token'))
        .addToggle((t) =>
          t.setValue(removeToken).onChange((v) => {
            removeToken = v
          }),
        )
    }
    new Setting(el)
      .setName(tr('加密远端笔记与历史', 'Encrypt remote files and history'))
      .setDesc(
        tr(
          '默认不加密。仅在新目录开启，各端共用密钥，丢失无法找回。开启后不共享在线状态。',
          'Off by default. Use a fresh folder and the same key on every device. Lost keys cannot be reset. Presence will be off.',
        ),
      )
      .addToggle((t) =>
        t.setValue(!!c.encrypted).onChange((v) => {
          c.encrypted = v
          presenceRows.forEach((row) => (row.hidden = v))
          keyBox.hidden = !v
          backupBox.hidden = !v && !p.config.keyRef
        }),
      )
    const keyBox = el.createDiv()
    keyBox.hidden = !c.encrypted
    let field: HTMLInputElement
    let ack: import('obsidian').ToggleComponent
    new Setting(keyBox)
      .setName(tr('恢复密钥', 'Recovery key'))
      .addText((t) => {
        field = t.inputEl
        field.type = 'password'
        t.setValue(recovery).onChange((v) => {
          recovery = v.trim()
          confirmed = false
          ack.setValue(false)
        })
      })
      .addButton((b) =>
        b
          .setButtonText(tr('生成并显示新密钥', 'Generate and show new key'))
          .onClick(() => {
            field.type = 'text'
            field.value = recovery = generateKey()
            confirmed = false
            ack.setValue(false)
          }),
      )
    const backupBox = el.createDiv()
    backupBox.hidden = !c.encrypted && !p.config.keyRef
    new Setting(backupBox)
      .setName(
        tr('我已在别处保存新旧恢复密钥', 'I have backed up my recovery keys'),
      )
      .setDesc(
        tr(
          '更换或移除密钥前请确认，保存后将清空旧值。',
          'Required before replacing or removing keys. The old value will be cleared.',
        ),
      )
      .addToggle((t) => {
        ack = t
        t.setValue(confirmed).onChange((v) => {
          confirmed = v
        })
      })
    const same = () =>
      c.channel === p.config.channel &&
      c.url === p.config.url &&
      c.user === p.config.user
    const getKeys = () => {
      const stored = same()
        ? storedKeys(c, (id) => p.app.secretStorage.getSecret(id))
        : {}
      return {
        recovery: c.encrypted ? recovery || stored.recovery || '' : '',
        session: s3 && !removeToken ? session || stored.session || '' : '',
      }
    }
    const risk = el.createDiv()
    if (!folder)
      new Setting(risk)
        .setName(label('允许当前地址和账号使用 HTTP'))
        .setDesc(
          label(
            '默认关闭。网络中的其他人可能读取或篡改笔记、窃取密码。仅在了解风险后开启，更改地址或账号后需要重新确认。关闭已授权的 HTTP 会立即暂停同步。',
          ),
        )
        .addToggle((t) => {
          const scope = () => JSON.stringify([c.url, c.user])
          refreshHTTP = () => {
            risk.hidden = !/^http:\/\//i.test(c.url)
            const enabled = /^http:\/\//i.test(c.url) && !!c.user
            t.setDisabled(!enabled).setValue(enabled && c.httpGrant === scope())
          }
          refreshHTTP()
          t.onChange(async (v) => {
            c.httpGrant = v ? scope() : ''
            if (!v && p.config.httpGrant === scope()) {
              try {
                await p.revokeHTTP()
                new Notice('已关闭 HTTP 并暂停同步。请使用 HTTPS 重新连接。')
              } catch (e) {
                show(
                  'error',
                  tr('同步已暂停', 'Paused'),
                  tr(
                    '未能保存设置，请检查磁盘空间。',
                    'Could not save settings. Check free disk space.',
                  ),
                )
                new Notice('同步已暂停，但无法保存设置。请检查磁盘并重试。')
              }
            }
          })
        })

    const options = el.createEl('details', { cls: 'ink-compat' })
    options.hidden = c.channel !== 'webdav'
    options.open = !!c.directoryLockMode
    options.createEl('summary', {
      text: tr('服务器兼容选项', 'Server compatibility'),
    })
    if (c.channel === 'webdav') {
      el = options
      toggle(
        tr('兼容写入', 'Compatible writes'),
        tr(
          '仅当测试提示需要时开启。所有设备须使用续墨和相同设置。每次同步会额外备份上一版索引。',
          'Enable only when suggested. Use InkRelay with matching settings on all devices. Each commit backs up the prior index.',
        ),
        'directoryLockMode',
      )
      el = pages[0].panel
    }
    intro(
      1,
      '两个路径框留空时，库内符合条件的文件都参与同步。先选要同步的范围，再从中排除不需要的内容。排除优先。',
      'Leave both lists blank for all eligible files. Include paths narrow the scope, then exclusions take priority.',
    )
    const scopePage = el
    const scopeResult = el.createDiv({ cls: 'ink-scope-result' })
    let scopeRevision = 0
    const clearScope = () => {
      scopeRevision++
      scopeResult.empty()
    }
    const pathList = (
      field: 'include' | 'exclude',
      title: string,
      desc: string,
      example: string,
    ) => {
      new Setting(el)
        .setName(title)
        .setDesc(desc)
        .addTextArea((t) => {
          t.inputEl.rows = 2
          t.setPlaceholder(example)
            .setValue(c[field] || '')
            .onChange((v) => {
              c[field] = v
              clearScope()
            })
        })
    }
    pathList(
      'include',
      tr('只同步这些路径', 'Include paths'),
      tr(
        '每行一个库内文件或文件夹，留空表示全部。例如填「工作」，就只同步工作目录。',
        'One vault-relative file or folder per line. Blank includes all. Enter Work to sync only that folder.',
      ),
      tr('工作', 'Work'),
    )
    pathList(
      'exclude',
      label('不同步这些文件或文件夹'),
      tr(
        '例如填「工作/草稿」，即使上面选了「工作」，草稿也不参与同步。不会删除已上传的版本。',
        'Exclude Work/Drafts even when Work is included. Existing remote versions are kept.',
      ),
      tr('工作/草稿', 'Work/Drafts'),
    )
    info(
      el,
      tr(
        '按完整路径匹配，不支持 *.jsonl 等通配符。文件夹包含全部子目录。隐藏文件默认跳过，恢复副本始终排除。',
        'Use exact paths, not wildcards. Folders include subfolders. Hidden items are off by default. Recovery copies are always excluded.',
      ),
    )
    new Setting(el)
      .setName(label('同步附件'))
      .setDesc(
        tr(
          '开启后，图片、PDF、记录.jsonl 等非 Markdown 文件也参与同步，仍受路径和大小限制。关闭后只同步 .md。',
          'Includes non-Markdown files such as images, PDFs and log.jsonl within path and size limits. Off syncs only .md files.',
        ),
      )
      .addToggle((t) =>
        t.setValue(!c.notesOnly).onChange((v) => {
          c.notesOnly = !v
          lazyRow.settingEl.hidden = !v
          clearScope()
        }),
      )
    const lazyRow = new Setting(el)
      .setName(tr('附件按需下载', 'Download attachments on demand'))
      .setDesc(
        tr(
          '只影响下载。本机新附件仍会上传，其他设备新增的附件暂不下载。需要时从命令面板运行「按需下载附件」。',
          'Local attachments still upload. Fetch new remote attachments later from the command palette.',
        ),
      )
      .addToggle((t) =>
        t.setValue(!!c.lazy).onChange((v) => {
          c.lazy = v
        }),
      )
    lazyRow.settingEl.hidden = !!c.notesOnly
    slider(label('单个文件大小上限'), 'maxMB', 1, 256, ' MiB')
    scopePage.addEventListener('input', (event) => {
      if ((event.target as HTMLElement).matches('input[type=range]'))
        clearScope()
    })
    new Setting(el)
      .setName(tr('每次变更先预演', 'Review changes before sync'))
      .setDesc(
        tr(
          '只决定何时执行，不改变文件范围。开启后，每批变更都要到同步中心确认才会执行。关闭后，首次同步和异常变更仍需核对。',
          'Controls when changes apply, not file selection. Approve each batch in Sync center. First sync and unusual changes still require review when off.',
        ),
      )
      .addToggle((t) =>
        t.setValue(!!c.reviewEach).onChange((v) => {
          c.reviewEach = v
        }),
      )
    new Setting(el)
      .setName(tr('同步隐藏文件和文件夹', 'Sync hidden files and folders'))
      .setDesc(
        tr(
          '包括 .jsonl 等点开头的路径，仍遵循路径和附件规则。请先排除私人文件。配置目录由下方单独管理。',
          'Include dotfiles under normal path and attachment rules. Exclude private files first. Configuration is managed separately below.',
        ),
      )
      .addToggle((t) =>
        t.setValue(c.hiddenFiles === true).onChange((v) => {
          c.hiddenFiles = v
          clearScope()
        }),
      )
    const group = el.createEl('details', { cls: 'ink-config-group' })
    const heading = group.createEl('summary')
    const updateGroup = () => {
      const n = selected(c).length + advanced(c).length
      heading.setText(
        tr('Obsidian 配置', 'Obsidian settings') +
          ' · ' +
          (n
            ? tr('已选 ', 'Selected ') +
              n +
              (advanced(c).length ? ' 项' : ' / ' + preferences.length)
            : tr('不同步', 'Off')),
      )
    }
    updateGroup()
    info(
      group,
      tr(
        '仅同步勾选的配置文件，排除路径仍有效。包含路径、附件和按需下载开关不影响这里。工作区和续墨数据留在本机。',
        'Only selected files sync. Exclusions apply. Include paths and attachment settings do not. Workspaces and InkRelay data stay local.',
      ),
    )
    for (const [file, zh, en, desc, descEn] of preferences) {
      new Setting(group)
        .setName(tr(zh, en))
        .setDesc(tr(desc, descEn) + ' · ' + p.app.vault.configDir + '/' + file)
        .addToggle((t) =>
          t.setValue(selected(c).some((f) => f === file)).onChange((on) => {
            const files = new Set(selected(c))
            if (on) files.add(file)
            else files.delete(file)
            c.preferenceFiles = [...files]
            updateGroup()
            clearScope()
          }),
        )
    }
    for (const [file, zh, en] of extended)
      new Setting(group)
        .setName(tr(zh, en))
        .setDesc(file)
        .addToggle((t) =>
          t.setValue(advanced(c).includes(file)).onChange((v) => {
            c.advancedFiles = v
              ? [...advanced(c), file]
              : advanced(c).filter((x) => x !== file)
            clearScope()
            updateGroup()
          }),
        )
    const custom = group.createEl('details')
    custom.createEl('summary', {
      text: tr('主题、CSS 和指定社区插件', 'Themes, CSS and selected plugins'),
    })
    info(
      custom,
      '每行填写一个名称或插件 ID。未列出的插件不参与。插件文件和启用清单只另存供核对，不自动安装或启用。插件数据需加密，填写前请检查是否含隐私或凭据。',
    )
    for (const [name, prefix, tail, files] of [
      ['主题名称', 'themes/', '/theme.css', ['/theme.css', '/manifest.json']],
      ['样式片段名称（省略 .css）', 'snippets/', '.css', ['.css']],
      [
        '社区插件代码 ID',
        'plugins/',
        '/main.js',
        ['/main.js', '/styles.css', '/manifest.json'],
      ],
      ['社区插件数据 ID', 'plugins/', '/data.json', ['/data.json']],
    ] as const) {
      const names = advanced(c)
        .filter((f) => f.startsWith(prefix) && f.endsWith(tail))
        .map((f) => f.slice(prefix.length, -tail.length))
      const setting = new Setting(custom).setName(name)
      setting.addTextArea((t) =>
        t.setValue(names.join('\n')).onChange((v) => {
          const list = v
            .split('\n')
            .map((x) => x.trim())
            .filter(Boolean)
          const valid = list.filter(
            (x) => !x.includes('/') && extraName(prefix + x + tail),
          )
          setting.setDesc(
            valid.length === list.length ? '' : '无效名称或续墨自身已跳过。',
          )
          c.advancedFiles = advanced(c)
            .filter(
              (f) => !f.startsWith(prefix) || !files.some((s) => f.endsWith(s)),
            )
            .concat(valid.flatMap((x) => files.map((s) => prefix + x + s)))
          updateGroup()
          clearScope()
        }),
      )
    }
    info(
      el,
      tr(
        '开启以上任一项前，请先把各端升级到 0.4.0 或更高版本，旧版遇到隐藏路径会暂停。已有偏好不同时会保留两版供你选择。关闭后远端历史仍保留。',
        'Upgrade every device to 0.4.0 or later first. Older versions stop on hidden paths. Conflicting preferences are kept for review. Turning sync off retains remote history.',
      ),
    )
    new Setting(el)
      .setName(tr('本机文件清单', 'Local file list'))
      .setDesc(
        tr(
          '检查已索引文件和上方选中的隐藏项与偏好。仅检查范围，不上传文件，也不代表已同步。',
          'Check the current rules against indexed files and selected hidden items and preferences. This does not upload or verify transfer status.',
        ),
      )
      .addButton((b) =>
        b.setButtonText(tr('检查同步范围', 'Check scope')).onClick(async () => {
          clearScope()
          const current = scopeRevision
          let extras
          if (hasExtras(c)) {
            scopeResult.setText(tr('正在检查…', 'Checking…'))
            try {
              extras = await discover(
                p.vaultPath,
                p.app.vault.configDir,
                c,
                (c.exclude || '').split('\n'),
                () => current === scopeRevision,
              )
            } catch (e) {
              if (current === scopeRevision)
                scopeResult.setText(
                  tr(
                    '检查未完成，请核对目录访问权限。',
                    'Check folder permissions and try again.',
                  ) + String(e),
                )
              return
            }
            if (current !== scopeRevision) return
            scopeResult.empty()
          }
          const { files, included, skipped } = coverage(p.app, c, extras)
          const reasons = {
            config: tr('配置目录', 'Configuration folder'),
            recovery: tr('恢复副本', 'Recovery copy'),
            hidden: tr('隐藏文件或目录', 'Hidden file or folder'),
            unsafe: tr('文件名或路径不受支持', 'Unsupported path'),
            excluded: tr('命中排除规则', 'Excluded by rule'),
            outside: tr('不在指定路径内', 'Outside included paths'),
            notesOnly: tr('未开启同步附件', 'Attachments disabled'),
            size:
              tr('超过大小上限', 'Over size limit') + ' ' + c.maxMB + ' MiB',
          }
          const count = scopeResult.createEl('strong')
          const search = scopeResult.createEl('input', {
            type: 'search',
            cls: 'ink-search',
            placeholder: tr(
              '搜索文件名、路径或扩展名，如 .jsonl',
              'Filter by name, path or extension, e.g. .jsonl',
            ),
          })
          const results = scopeResult.createEl('pre', {
            cls: 'ink-recovery-list',
          })
          const more = button(scopeResult, tr('显示更多', 'Show more'), () => {
            limit += 100
            draw()
          })
          let limit = 100
          const draw = () => {
            const query = search.value.trim().normalize().toLowerCase()
            const matches = query
              ? files.filter((f) =>
                  f.path.normalize().toLowerCase().includes(query),
                )
              : files
            const n = query ? matches.filter((f) => !f.reason).length : included
            count.setText(
              (query ? tr('匹配结果 · ', 'Matches · ') : '') +
                tr('纳入 ', 'Included ') +
                n +
                tr(' · 跳过 ', ' · Skipped ') +
                (query ? matches.length - n : skipped.length),
            )
            results.setText(
              matches.length
                ? matches
                    .slice(0, limit)
                    .map((f) => {
                      const size =
                        f.size < 1048576
                          ? Math.ceil(f.size / 1024) + ' KiB'
                          : (f.size / 1048576).toFixed(2) + ' MiB'
                      return (
                        (f.reason
                          ? tr('跳过 · ', 'Skipped · ') +
                            (f.preference && f.reason === 'size'
                              ? tr('偏好超过 1 MiB', 'Preference over 1 MiB')
                              : reasons[f.reason])
                          : tr('纳入', 'Included')) +
                        '  ' +
                        f.path +
                        '  (' +
                        size +
                        ')'
                      )
                    })
                    .join('\n')
                : tr(
                    '没有匹配的文件。请核对路径和开关。.jsonl 需要同时开启隐藏文件和附件，记录.jsonl 只需开启附件。',
                    'No indexed match. Check the path. Dotfiles like .jsonl are hidden. log.jsonl is an attachment.',
                  ),
            )
            more.hidden = matches.length <= limit
          }
          search.oninput = () => {
            limit = 100
            draw()
          }
          draw()
          info(
            scopeResult,
            tr(
              '附件已有同名文件时，远端更新会保留为副本，请在同步中心核对。',
              'If an attachment already exists locally, review the remote copy in Sync center.',
            ),
          )
          scopeResult.scrollIntoView({ block: 'nearest' })
        }),
      )
    el.appendChild(scopeResult)
    el = protection
    info(
      el,
      tr(
        '这里决定误删后怎么找回、另一台设备能否跟着删除，以及两边都改动时如何保留版本。不会改变同步范围。',
        'Choose how to restore files, handle deletions on other devices and protect concurrent edits. These options do not change the sync scope.',
      ),
    )
    const section = (zh: string, en: string) =>
      el.createEl('h4', { text: tr(zh, en) })
    section('找回旧版本', 'Restore previous versions')
    slider(
      tr('本机历史空间上限', 'Local archive limit'),
      'historyMB',
      128,
      8192,
      ' MiB',
    )
    info(
      el,
      tr(
        '会在插件目录保存未加密的本机历史。超过 8 MiB 的文件分块归档，默认保留旧版本，开启自动清理后会按设置移除。',
        'Local history is unencrypted in the plugin directory. Files over 8 MiB are archived in blocks. Automatic cleanup is off by default.',
      ),
    )
    button(el, tr('本机时光机', 'Local history'), () =>
      new TimeMachine(p).open(),
    )
    info(
      el,
      label(
        '默认删除只影响本机。服务器历史和恢复副本不会自动清理。首次连接和异常批量变更会等待你在同步中心确认。',
      ),
    )
    new Setting(el)
      .setName(label('查看旧版本和已移除的笔记'))
      .addButton((b) =>
        b.setButtonText(label('同步中心')).onClick(() => p.review()),
      )
    slider(label('保留最近快照数'), 'retention', 1, 200, label(' 份'))
    new Setting(el)
      .setName(tr('自动清理本机旧历史', 'Prune old local history'))
      .setDesc(
        tr(
          '默认关闭。达到容量提醒后，按上面的快照数为每个文件保留最近版本。清理后的旧版无法从本机恢复。',
          'Off by default. At the storage warning, keep the specified number of recent versions per file. Older local copies cannot be recovered.',
        ),
      )
      .addToggle((t) =>
        t.setValue(!!c.autoPrune).onChange((v) => {
          c.autoPrune = v
        }),
      )
    section('删除和改名是否同步', 'Deletions and renames')
    toggle(
      label('智能删除与移动'),
      label(
        '请在所有设备上分别开启。只传播运行期间收到的文件移除或改名事件。其他端仅自动回收已关闭且未改动的普通 Markdown。附件、白板和 .excalidraw.md 会保留原件。',
      ),
      'smart',
    )
    slider(label('移除保护期'), 'delayHours', 1, 168, label(' 小时'))
    section('两台设备同时修改', 'Concurrent edits')
    info(
      el,
      tr(
        '刚编辑完的笔记在保护时间内收到远端更新，会先保留两份供你核对。双方都修改时，超过这段时间也不会直接覆盖。',
        'During this period, keep both versions if a remote change follows a local edit. Conflicting edits stay protected even after it ends.',
      ),
    )
    slider(label('本机编辑后的保护时间'), 'protection', 10, 120, label(' 秒'))
    toggle(
      label('自动合并独立段落'),
      label(
        '默认关闭。只合并能确定位置的普通文本，先保存双方原稿。可在同步中心撤销。',
      ),
      'autoMerge',
    )
    intro(
      3,
      '提醒只影响显示，关闭在线状态仍会保护冲突版本。',
      'Conflict protection stays on even when presence is off.',
    )
    new Setting(el)
      .setName(label('提醒方式'))
      .setDesc(
        label(
          '专注只提醒重要异常。标准会提示当前笔记的版本差异和同时编辑。协作还会显示其他设备的查看状态。',
        ),
      )
      .addDropdown((t) =>
        t
          .addOptions({
            focus: label('专注'),
            standard: label('标准'),
            collab: label('协作'),
          })
          .setValue(c.mode)
          .onChange((v) => {
            c.mode = v as Mode
          }),
      )
    if (c.channel === 'webdav')
      toggle(
        label('共享在线状态'),
        label(
          '默认关闭。开启后约每 3 秒共享设备别名、当前笔记路径的摘要和编辑状态。别名也会写入新版本记录。关闭后仍有冲突保护。',
        ),
        'presence',
      )
    new Setting(el).setName(label('这台设备的名称')).addText((t) =>
      t
        .setPlaceholder(label('例如 办公电脑'))
        .setValue(c.alias)
        .onChange((v) => {
          c.alias = v.trim().slice(0, 24)
        }),
    )
    if (c.channel === 'webdav')
      toggle(
        label('输入时共享行号'),
        label('仅共享光标所在行与总行数，不表示写作完成度。'),
        'lines',
      )
    button(
      el,
      tr('共享笔记、协作草稿与设备', 'Shared notes, drafts and devices'),
      () => new WorkspaceHub(p).open(),
    )
    intro(
      4,
      '通常不需要修改。网络较慢时可延长超时时间。',
      'Defaults work for most connections. Increase the timeout for slow networks.',
    )
    language()

    if (!folder)
      slider(
        tr('文件传输限速（0 为不限）', 'Payload limit (0 = unlimited)'),
        'rateMB',
        0,
        100,
        ' MiB/s',
      )
    toggle(
      label('自动调整检查频率'),
      label('协作时加快，空闲或后台时降低频率。保存事件仍会触发同步。'),
      'adaptive',
    )
    slider(label('检查服务器的间隔'), 'pollSeconds', 2, 60, label(' 秒'))
    slider(label('网络请求超时'), 'timeout', 5, 120, label(' 秒'))
    new Setting(el)
      .setName(tr('文件列表状态', 'Explorer status'))
      .setDesc('只标记待确认、排队、传输中和常驻的文件。')
      .addToggle((t) =>
        t.setValue(c.badges).onChange((v) => {
          c.badges = v
        }),
      )
    new Setting(el)
      .setName(tr('设备组', 'Device group'))
      .setDesc(
        '同一组使用同一个独立远端目录。留空沿用原目录。切换后请核对首次预演，同步范围由每台设备单独选择。',
      )
      .addText((t) =>
        t.setValue(c.deviceGroup).onChange((v) => {
          c.deviceGroup = v.trim()
        }),
      )
    new Setting(el)
      .setName(tr('局域网缓存', 'LAN cache'))
      .setDesc(
        '可选。开启端到端加密后，填写库外已挂载的专用共享目录。只缓存加密内容，断开后回到主存储。',
      )
      .addText((t) =>
        t.setValue(c.lanPath).onChange((v) => {
          c.lanPath = v.trim()
        }),
      )
    button(el, tr('导出脱敏诊断', 'Export diagnostics'), () =>
      p.diagnosticsFile(),
    )
    const steps = {
      input: tr('核对设置', 'Settings'),
      access: tr('访问目录', 'Folder access'),
      write: tr('检查安全写入', 'Safe writes'),
      history: tr('读取同步记录', 'History'),
      save: tr('保存并启动', 'Save and start'),
    }
    let running = false
    const show = (kind: string, title: string, body: string) => {
      if (revision !== this.revision) return
      resetResult()
      result.hidden = false
      result.dataset.state = kind
      result.setAttribute('role', kind === 'error' ? 'alert' : 'status')
      result.createEl('strong', { text: title })
      if (body) result.createDiv({ text: body })
    }
    function failure(error: unknown, step: CheckStep = 'save') {
      const help = connectionHelp(error, c.language === 'en', step, c.channel)
      if (step !== 'save') select(0)
      if (help.compatible) {
        options.open = true
        options.scrollIntoView({ block: 'center' })
      }
      const title =
        tr('未通过 · ', 'Failed · ') +
        steps[step] +
        (help.code ? ' (HTTP ' + help.code + ')' : '')
      show('error', title, help.message)
      new Notice(title + '\n' + help.message, 7000)
    }
    const run = async (save: boolean) => {
      if (running) return
      if (save && p.busy) {
        show('pending', label('当前同步完成后即可保存。'), '')
        return
      }
      running = true
      let step: CheckStep = 'input'
      const progress = (next: CheckStep) => {
        step = next
        show(
          'pending',
          steps[step] + '…',
          step === 'save'
            ? tr('正在应用设置…', 'Applying settings…')
            : tr(
                '测试只会读写临时文件和检查同步记录，不上传笔记。',
                'Checking temporary files and history. No notes are uploaded.',
              ),
        )
      }
      const controls = [...pages.map((x) => x.panel), actions, nav]
      controls.forEach((x) => (x.inert = true))
      try {
        progress('input')
        const next = structuredClone(c)
        const testedPassword = getPassword()
        const testedKeys = getKeys()
        const changesKey =
          (!!recovery && next.encrypted) ||
          !!(p.config.keyRef && (!next.encrypted || !same() || !next.keyRef))
        if (save && changesKey && !confirmed)
          throw Error(
            tr('请先备份恢复密钥并确认', 'Back up and confirm your keys first'),
          )

        const probe = connect(next, testedPassword, p.vaultPath, testedKeys)
        try {
          await probe.test(progress)
        } finally {
          probe.close()
        }
        if (revision !== this.revision) return
        if (!save) {
          show(
            'ok',
            label('已连接，服务器通过了写入检查。'),
            tr(
              '尚未保存。可先选择同步范围，或直接保存并开启。',
              'Not saved yet. Review files or save and start.',
            ),
          )
          return
        }
        if (
          p.busy ||
          getPassword() !== testedPassword ||
          (changesKey && !confirmed) ||
          JSON.stringify(getKeys()) !== JSON.stringify(testedKeys) ||
          JSON.stringify(c) !== JSON.stringify(next)
        )
          throw Error('设置发生变化，请重试')
        progress('save')
        next.hubUrl = p.config.hubUrl
        next.hubKey = p.config.hubKey
        next.enabled = true
        await persistCredentials(
          p.app.secretStorage,
          p.config,
          next,
          {
            secret: folder ? '' : password || undefined,
            tokenRef: !testedKeys.session ? '' : session || undefined,
            keyRef: !next.encrypted ? '' : recovery || undefined,
          },
          () => p.saveData(next),
        )
        p.config = next

        await p.start()
        if (revision === this.revision) {
          this.display()
          if (!p.problem)
            new Notice(
              tr(
                '已保存。请在同步中心查看同步计划。',
                'Saved. Check the plan in Sync center.',
              ),
            )
        }
      } catch (error) {
        if (revision === this.revision) failure(error, step)
      } finally {
        controls.forEach((x) => (x.inert = false))
        running = false
      }
    }
    const actions = footer.createDiv({ cls: 'ink-settings-actions' })
    const state = actions.createEl('span', {
      text: p.blocked
        ? label('同步受阻')
        : p.engine
          ? label('正在自动同步')
          : label('当前已暂停'),
    })
    state.title = tr(
      '这里显示已保存配置的运行状态。',
      'Status of the saved configuration.',
    )
    button(actions, label('测试连接'), () => run(false))
    button(actions, label('保存并开启'), () => run(true), true)
    if (p.config.enabled)
      button(actions, label('暂停同步'), async () => {
        p.stop()
        p.config.enabled = false
        await p.saveData(p.config)
        this.display()
      })
    if (p.blocked && p.problem)
      show('error', label('同步受阻'), label(p.problem.message))

    if (p.config.secret || p.config.keyRef || p.config.tokenRef)
      button(el, tr('断开并清空凭据', 'Disconnect and clear credentials'), () =>
        new Ask(
          p,
          tr('清空本机凭据', 'Clear saved credentials'),
          tr(
            '请先备份恢复密钥。清空后无法从此处找回。笔记和历史会保留。',
            'Back up your recovery key first. Credentials cannot be recovered. Files and history stay in place.',
          ),
          async () => {
            p.stop()
            const next = { ...p.config, enabled: false, httpGrant: '' }
            await persistCredentials(
              p.app.secretStorage,
              p.config,
              next,
              { secret: '', tokenRef: '', keyRef: '' },
              () => p.saveData(next),
            )
            p.config = next
            this.display()
          },
        ).open(),
      )
  }
}

export class Downloads extends Modal {
  constructor(private p: InkRelay) {
    super(p.app)
  }
  onOpen() {
    const e = this.p.engine
    this.setTitle(this.p.t('按需下载附件'))
    if (!e?.deferred.size) {
      info(this.contentEl, this.p.t('暂无待下载附件'))
      return
    }
    const filter = this.contentEl.createEl('input', {
      placeholder: this.p.t('搜索'),
    })
    const list = this.contentEl.createDiv()
    const show = () => {
      list.empty()
      for (const path of [...e.deferred]
        .filter((x) => x.includes(filter.value))
        .slice(0, 100)) {
        const entry = row(list, path, '')
        button(entry, '下载并常驻', async () => {
          if (this.p.engine !== e || this.p.blocked || this.p.busy || e.preview)
            throw Error('请先完成当前同步')
          this.p.busy = true
          try {
            await e.manage(path, 'pin')
          } finally {
            this.p.busy = false
          }
          await this.p.run()
          if (e.preview) {
            this.close()
            this.p.review()
          } else show()
        })
        button(entry, this.p.t('下载'), async () => {
          if (this.p.engine !== e || this.p.blocked || this.p.busy || e.preview)
            throw Error('请先完成当前同步')
          e.requested.add(path)
          try {
            await this.p.run()
          } finally {
            if (!e.preview) e.requested.delete(path)
          }
          if (e.preview) {
            this.close()
            this.p.review()
          } else show()
        })
      }
    }
    filter.oninput = show
    show()
  }
}
