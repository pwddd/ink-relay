import { Modal, type App } from 'obsidian'
import { issueDraft, issueHome, kinds, sendIssue, webDraft } from './issues'

export class Report extends Modal {
  constructor(
    app: App,
    private version: string,
    private language: string,
  ) {
    super(app)
  }
  onClose() {
    this.contentEl.empty()
  }
  onOpen() {
    const tr = (zh: string, en: string) => (this.language === 'en' ? en : zh)
    this.setTitle(tr('反馈给续墨', 'Send feedback'))
    const el = this.contentEl
    el.addClass('ink-report')
    el.createEl('p', {
      text: tr(
        '反馈将公开发布到 pwddd/ink-relay。仅提交你填写的内容和插件版本，请先移除账号、密钥和私人路径。',
        'Feedback is public on pwddd/ink-relay. Only your input and the plugin version are sent. Remove credentials and private paths.',
      ),
    })
    const kind = el
      .createEl('label', { text: tr('反馈类型', 'Category') })
      .createEl('select')
    for (const [, zh, en] of kinds)
      kind.createEl('option', { text: tr(zh, en) })
    const title = el
      .createEl('label', { text: tr('标题', 'Title') })
      .createEl('input', { type: 'text' })
    title.maxLength = 120
    const body = el
      .createEl('label', { text: tr('详细说明', 'Details') })
      .createEl('textarea')
    body.rows = 6
    body.maxLength = 6000
    const update = () => {
      const k = kinds[kind.selectedIndex]
      body.placeholder = tr(k[3], k[4])
    }
    kind.onchange = update
    update()
    el.createEl('small', { text: 'InkRelay ' + this.version })
    const web = el.createEl('button', {
      cls: 'mod-cta',
      text: tr(
        '去 GitHub 提交或添加图片',
        'Continue on GitHub or attach images',
      ),
    })
    el.createEl('small', {
      text: tr(
        '网页会预填内容。可粘贴或拖入截图，在 GitHub 确认发布。',
        'Paste or drop screenshots into the prefilled GitHub form and submit there.',
      ),
    })
    const direct = el.createEl('details')
    direct.createEl('summary', {
      text: tr('直接提交文字反馈', 'Submit text here'),
    })
    direct.createEl('p', {
      text: tr(
        '需要可在此仓库创建 Issue 的 GitHub 令牌。仅本次使用，无令牌可用上方网页。',
        'Enter a GitHub token permitted to create issues here. It is never saved. Without one, use the web option above.',
      ),
    })
    const token = direct
      .createEl('label', { text: 'GitHub Token' })
      .createEl('input', { type: 'password' })
    token.autocomplete = 'off'
    const send = direct.createEl('button', {
      text: tr('确认公开提交', 'Publish public issue'),
    })
    const status = el.createDiv({ attr: { role: 'status' } })
    const draft = () =>
      issueDraft(kind.selectedIndex, title.value, body.value, this.version)
    const show = (error: unknown) => {
      const key = error instanceof Error ? error.message : ''
      status.setText(
        key === 'private'
          ? tr(
              '内容中疑似含有凭据，请删除后重试。',
              'Remove possible credentials first.',
            )
          : key === 'input'
            ? tr(
                '请检查标题和详细说明，两个字段都需要填写。',
                'Check the title and details. Both are required.',
              )
            : key === 'auth'
              ? tr(
                  '令牌无效或已过期，可改用网页提交。',
                  'Invalid or expired token. Try the web form.',
                )
              : key === 'denied'
                ? tr(
                    '权限不足或请求过于频繁，请稍后重试或使用网页。',
                    'Access denied or rate limited. Try later or use the web form.',
                  )
                : tr(
                    '暂时无法确认是否发布成功。重试前请先查看已有反馈。',
                    'Submission uncertain. Check existing issues before retrying.',
                  ),
      )
    }
    web.onclick = async () => {
      status.empty()
      try {
        const data = draft()
        const { url, copy } = webDraft(data)
        if (copy) {
          body.select()
          status.setText(
            tr(
              '正文较长，请先复制选中的正文，再到 GitHub 粘贴。',
              'Copy the selected description and paste it on GitHub.',
            ),
          )
          status.createEl('a', {
            href: url,
            text: tr('打开 GitHub', 'Open GitHub'),
          })
          return
        } else
          status.setText(tr('请在 GitHub 页面完成提交。', 'Finish on GitHub.'))
        window.open(url, '_blank', 'noopener,noreferrer')
      } catch (e) {
        show(e)
      }
    }
    send.onclick = async () => {
      if (send.disabled) return
      const fields = [kind, title, body, web, send, token]
      fields.forEach((x) => (x.disabled = true))
      status.setText(tr('正在提交…', 'Submitting…'))
      try {
        const request = sendIssue(draft(), token.value)
        token.value = ''
        const url = await request
        el.empty()
        el.createEl('button', {
          cls: 'ink-report-close',
          text: tr('完成', 'Done'),
        }).onclick = () => this.close()
        el.createEl('strong', {
          text: tr(
            '感谢反馈，已公开提交。',
            'Thank you. Your issue is public.',
          ),
        })
        el.createEl('a', {
          href: url,
          text: tr('查看反馈', 'View issue') + ' #' + url.split('/').pop(),
        })
      } catch (e) {
        token.value = ''
        show(e)
        fields.forEach((x) => (x.disabled = false))
      }
    }
    el.createEl('button', {
      cls: 'ink-report-close',
      text: tr('取消', 'Cancel'),
    }).onclick = () => this.close()
    el.createEl('a', {
      href: issueHome,
      text: tr('查看已有反馈', 'Browse issues'),
    })
  }
}
