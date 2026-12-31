import { WorkspaceHub } from './companion'
import { Modal, Notice, Plugin } from 'obsidian'

type Locale = 'zh' | 'en'
type Page = [string, string, string]

function pages(light: boolean, en: boolean): Page[] {
  if (light)
    return [
      [
        '连接 WebDAV',
        '填写 HTTPS 目录并测试，确认首次预演。自动同步只在前台运行。',
        '建议先用测试库。也可以通过命令面板单独加入共享工作区。',
      ],
      [
        '先预览，再分享',
        '打开一篇 Markdown 笔记，选择「预览发布到共享区」。核对内容后再追加版本。',
        '共享内容在服务端以明文保存，请勿发送敏感信息。',
      ],
      [
        '一起写，原稿留在本机',
        '选择「创建或加入同名协作草稿」。完成后用「另存为新笔记」保存结果。',
        '从命令面板搜索「使用帮助」，随时可以再看。',
      ],
    ]
  return en
    ? [
        [
          'Connect your devices',
          'Choose WebDAV, S3 or a shared folder. Use one dedicated location for this vault on all your devices.',
          'Back up your vault first. Keep other sync tools off for this folder.',
        ],
        [
          'Check the connection',
          'Enter the folder address and credentials. For WebDAV use the folder URL, not the sign-in page. Choose Test connection.',
          'Testing does not upload notes. If a check fails, follow the instructions beside the buttons.',
        ],
        [
          'Choose what to sync',
          'Under Files, choose folders and attachments. Select Save and start. Open Sync center from the status bar and review your first plan.',
          'Try a single test note before connecting the next device.',
        ],
        [
          'Keep both versions',
          'If two devices change the same note, review the differences in Sync center. Choose Keep both if unsure.',
          'Deletion stays local by default. Reopen this guide from Settings or the command palette.',
        ],
      ]
    : [
        [
          '先选一个同步位置',
          '你可以用 WebDAV、S3 或共享文件夹。为这个库准备一个专用目录，其他设备也连接到这里。',
          '开始前先备份知识库，避免多个同步工具同时写入。',
        ],
        [
          '确认能安全读写',
          '在「连接」里填写地址和账号，点击「测试连接」。使用 WebDAV 时，请填文件夹地址，别填网页登录地址。',
          '测试不会上传笔记。如果连接失败，按按钮旁的提示调整后再试。',
        ],
        [
          '决定同步哪些内容',
          '在「同步范围」里选择文件夹和附件。点击「保存并开启」，再从底部状态栏打开同步中心，核对首次同步计划。',
          '建议先试一篇笔记，确认同步正常后再连接下一台设备。',
        ],
        [
          '两边都改了怎么办？',
          '打开同步中心查看差异。拿不准时，选择「保留两份」，稍后再整理。默认删除只影响本机。',
          '以后想再看，点击设置里的「使用帮助」，或在命令面板搜索它。',
        ],
      ]
}

class Guide extends Modal {
  private index = 0
  constructor(
    private plugin: Plugin,
    private light: boolean,
    private en: boolean,
    private finish: () => void,
    private dismissed: () => void,
  ) {
    super(plugin.app)
  }
  onOpen() {
    this.modalEl.classList.add('ink-guide')
    this.draw()
  }
  onClose() {
    this.dismissed()
  }
  private draw() {
    const el = this.contentEl
    const all = pages(this.light, this.en)
    const [title, body, hint] = all[this.index]
    const last = this.index === all.length - 1
    const tr = (zh: string, en: string) => (this.en ? en : zh)
    el.empty()
    this.setTitle(
      this.light
        ? '续墨 · 共享工作区'
        : tr('续墨 · 使用帮助', 'InkRelay · Getting started'),
    )
    const progress = el.createEl('progress')
    progress.max = all.length
    progress.value = this.index + 1
    progress.setAttribute('aria-label', tr('引导进度', 'Guide progress'))
    const heading = el.createEl('h2', {
      text: this.index + 1 + ' / ' + all.length + ' · ' + title,
    })
    heading.tabIndex = -1
    el.createEl('p', { text: body })
    el.createEl('p', { cls: 'ink-guide-tip', text: hint })
    const actions = el.createDiv({ cls: 'ink-actions' })
    const skip = actions.createEl('button', { text: tr('跳过', 'Skip') })
    skip.onclick = () => this.close()
    if (this.index > 0)
      actions.createEl('button', { text: tr('上一步', 'Back') }).onclick =
        () => {
          this.index--
          this.draw()
        }
    if (last && this.light)
      actions.createEl('button', { text: '打开共享工作区' }).onclick = () => {
        this.close()
        new WorkspaceHub(
          this.plugin as ConstructorParameters<typeof WorkspaceHub>[0],
        ).open()
      }
    const next = actions.createEl('button', {
      cls: 'mod-cta',
      text: last
        ? this.light
          ? '设置同步'
          : tr('前往连接设置', 'Open connection settings')
        : tr('下一步', 'Next'),
    })
    next.onclick = () => {
      if (last) {
        this.close()
        this.finish()
        return
      }
      this.index++
      this.draw()
    }
    heading.focus()
  }
}

// Per-vault, per-device. Never save a copy of the plugin config just to dismiss help.
export function registerGuide(
  plugin: Plugin,
  fresh: boolean,
  light: boolean,
  language: () => Locale,
  finish: () => void,
) {
  const key =
    plugin.manifest.id + '-guide-seen-' + (light ? 'light' : 'desktop')
  let current: Guide | undefined
  let disposed = false
  const open = (done = finish, locale = language()) => {
    if (disposed || current) return
    current = new Guide(plugin, light, locale === 'en', done, () => {
      current = undefined
    })
    current.open()
    try {
      plugin.app.saveLocalStorage(key, true)
    } catch {
      new Notice(
        locale === 'en'
          ? 'Could not remember this guide on this device.'
          : '未能保存引导状态，下次可能再次显示。',
      )
    }
  }
  plugin.addCommand({
    id: 'help',
    name: language() === 'en' ? 'Getting started' : '使用帮助',
    callback: () => open(),
  })
  plugin.register(() => {
    disposed = true
    current?.close()
  })
  plugin.app.workspace.onLayoutReady(() => {
    if (!fresh || disposed) return
    try {
      if (plugin.app.loadLocalStorage(key)) return
    } catch {
      /* Show help without blocking startup. */
    }
    open()
  })
  return open
}
