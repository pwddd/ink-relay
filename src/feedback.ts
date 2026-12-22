import type { Issue } from './engine'
export type Mode = 'focus' | 'standard' | 'collab'
export const category = (v: Issue) =>
  v.removed ? 'removed' : v.remote ? 'conflicts' : 'errors'
export function counts(issues: Map<string, Issue>) {
  const c = { removed: 0, conflicts: 0, errors: 0 }
  for (const issue of issues.values()) c[category(issue)]++
  return c
}
export function explain(err: unknown) {
  const detail = String(err).replace(/^Error: /, '')
  const rules: [RegExp, string, boolean][] = [
    [
      /HTTP 未授权/,
      '请改用 HTTPS，或在「连接」页中为当前地址和账号允许 HTTP 明文传输。',
      true,
    ],
    [/恢复密钥|加密设置|远端已加密|范围不一致/, '', true],
    [/更高版本/, '请先升级所有设备上的续墨，再重新连接。', true],
    [/本机历史|同步目录|绝对路径|设置发生变化/, '', true],
    [/HTTP (401|403)\b/, '无法登录，请检查账号、密码和文件夹权限。', true],
    [/HTTP 507\b|ENOSPC/, '存储空间不足，请清理空间后重试。', true],
    [
      /证书|CERT_|SELF_SIGNED|certificate/i,
      '无法验证服务器身份，请检查证书和连接地址。',
      true,
    ],
    [
      /Invalid URL|无凭据|请填写地址|新增或更换连接/,
      '请填写完整的 WebDAV 地址、账号和密码。',
      true,
    ],
    [/索引超过/, '版本记录已达到容量上限，请备份后迁移到新目录。', true],
    [
      /提交结果未知/,
      '写入结果还无法确认，已暂停同步。请先核对服务器记录。',
      true,
    ],
    [
      /其他设备已提交|其他设备已初始化|持锁期间/,
      '另一台设备刚同步过，稍后会重新检查。',
      false,
    ],
    [/锁占用/, '暂时不能安全写入。请检查其他设备是否还在同步。', false],
    [
      /已有远端对象不一致|索引|校验失败|基线|损坏|同步记录|JSON|编码异常/,
      '版本记录有异常。为保护笔记，已暂停这次同步。',
      true,
    ],
    [
      /忽略条件写入|强 ETag|独占创建|快速更新|HTTP (412|20\d)\b|不支持/,
      '服务器未通过安全写入检查，请查看连接设置。',
      true,
    ],
    [/HTTP 404\b/, '找不到同步目录或版本，请确认服务器上的文件还在。', true],
    [
      /超时|EHOST|ECONN|EAI_|ENET|ENOTFOUND|ETIMEDOUT|socket|HTTP (408|429|5\d\d)/i,
      '暂时连不上服务器。你可以继续写，稍后会自动重试。',
      false,
    ],
    [
      /编辑中|读取时|变化|发生改变/,
      '笔记刚有改动，请等待保存后重新比较。',
      false,
    ],
    [/非 UTF/, '无法安全读取这篇笔记的编码，请手动比较。', false],
    [/路径冲突/, '有重名文件或文件夹，请调整名称后重试。', false],
    [
      /已排除|软链接|硬链接|大文件|特殊文件|超过 64/,
      '此文件超出同步范围，请检查大小、挂载位置或链接。',
      false,
    ],
    [/EACCES|EPERM/, '没有读写权限，请检查文件夹权限。', false],
    [/已有副本/, '先前的备份有修改，请先将它移到其他位置。', false],
    [
      /选择|副本|合并|撤销|文件名|保留两份|已移除|找不到笔记|同步已暂停|已在运行/,
      '',
      false,
    ],
  ]
  const found = rules.find(([r]) => r.test(detail))
  return {
    detail,
    message: found ? found[1] || detail : '这次同步未完成，请查看详情。',
    critical: found?.[2] ?? false,
  }
}
export class Hints {
  private hidden = new Map<string, number>()
  dismiss(key: string) {
    this.hidden.set(key, Date.now())
  }
  show(key: string) {
    return !this.hidden.has(key)
  }
  expire(path: string) {
    this.hidden.delete('editing:' + path)
  }
  clear() {
    this.hidden.clear()
  }
}
