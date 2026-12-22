export type CheckStep = 'input' | 'access' | 'write' | 'history' | 'save'
export function connectionHelp(
  error: unknown,
  english: boolean,
  step: CheckStep,
  channel: string,
) {
  const raw = String(error)
  const tr = (zh: string, en: string) => (english ? en : zh)
  const code = raw.match(/HTTP (\d{3})\b/)?.[1]
  const compatible = channel === 'webdav' && raw.includes('忽略条件写入')
  const message = () => {
    if (raw.includes('缺少目录地址'))
      return tr('请填写同步目录的完整地址。', 'Enter the full folder URL.')
    if (raw.includes('缺少账号'))
      return tr(
        '请填写账号或访问密钥 ID。',
        'Enter your account or access key ID.',
      )
    if (raw.includes('缺少密码'))
      return tr(
        '请输入密码或应用令牌。更换地址或账号后需要重新输入。',
        'Enter the password or app token again after changing the address or account.',
      )
    if (raw.includes('无法清理测试文件'))
      return tr(
        '临时测试文件未能确认删除。请检查目录删除权限和网络，再试一次。',
        'Could not confirm test file cleanup. Check delete permissions and network connectivity.',
      )
    if (raw.includes('更高版本'))
      return tr(
        '此目录需要新版续墨。请先更新插件。',
        'Update InkRelay to read this folder.',
      )
    if (compatible)
      return tr(
        '服务器允许覆盖其他设备的新版本。请先确认所有设备都使用续墨，再开启「兼容写入」并重新测试。',
        'The server ignored overwrite protection. Only if all devices use InkRelay, enable Compatible writes below and retest.',
      )
    if (step === 'save')
      return tr(
        '连接正常，保存或启动未完成。请检查密钥库和本机写入权限。',
        'Connection passed. Check secret storage and local permissions before starting again.',
      )
    if (/已变化|发生变化/.test(raw))
      return tr('设置已更改，请重新测试。', 'Settings changed. Test again.')
    if (/备份恢复密钥|Back up and confirm/.test(raw))
      return tr(
        '请备份恢复密钥，再勾选已保存密钥。',
        'Back up your keys and confirm below.',
      )
    if (/密钥|加密设置/.test(raw))
      return tr(
        '请核对加密开关和恢复密钥。已有加密目录需要原来的密钥。',
        'Check encryption and the recovery key. Existing encrypted folders require the original key.',
      )
    if (/HTTP 未授权/.test(raw))
      return tr(
        '此地址使用明文 HTTP。建议改用 HTTPS；如需继续，请先阅读并确认地址下方的风险提示。',
        'Use HTTPS or review the HTTP warning under the connection fields.',
      )
    if (/证书|CERT_|SELF_SIGNED|certificate|TLS|SSL/i.test(raw))
      return tr(
        '无法验证服务器证书。请使用证书对应的域名，检查证书信任和有效期。',
        'Check the certificate trust, expiry and matching hostname.',
      )
    if (/ENOTFOUND|EAI_/.test(raw))
      return tr(
        '找不到服务器。请核对域名和当前网络。',
        'Check the hostname and network.',
      )
    if (/ECONNREFUSED/.test(raw))
      return tr(
        '服务器拒绝连接。请核对端口，并确认服务已开启。',
        'Check the port and make sure the service is running.',
      )
    if (/超时|ETIMEDOUT|ECONNRESET|EHOST|ENET|socket/.test(raw))
      return tr(
        '服务器没有及时响应。请检查网络和端口，稍后重试。',
        'Check your network and port, then retry.',
      )
    if (code === '401')
      return tr(
        '登录失败。请核对账号和密码，部分服务需要专用的应用密码。',
        'Check your username and password. Your provider may require an app password.',
      )
    if (code === '403' || /EACCES|EPERM|独占创建同步锁 403,403,403/.test(raw))
      return tr(
        '访问被拒绝。请确认账号能在此目录读取、创建、修改和删除文件及文件夹。',
        'Grant read, create, update and delete access to files and folders here.',
      )
    if (code === '404' || code === '409' || /ENOENT/.test(raw))
      return tr(
        '找不到目录。请先创建专用文件夹，再填写它的完整路径。',
        'Create the folder first and enter its full path.',
      )
    if (code === '507' || /ENOSPC/.test(raw))
      return tr(
        '存储空间不足。请检查剩余容量或账号配额。',
        'Check available space and account quota.',
      )
    if (code === '423' || /锁占用/.test(raw))
      return tr(
        '目录正被占用。请等其他设备完成同步后重试。',
        'Folder is locked. Wait for other devices to finish and retry.',
      )
    if (code === '429' || code?.startsWith('5'))
      return tr(
        '服务暂时不可用。请稍后重试，若仍失败请检查服务状态。',
        'Service unavailable. Retry later or check server status.',
      )
    if (step === 'access' && channel === 'webdav' && code)
      return tr(
        '此地址没有返回 WebDAV 目录。请使用 WebDAV 服务地址和文件夹路径，不要填写网页登录地址。',
        'Use the WebDAV folder URL instead of the web login page.',
      )
    if (/ETag|快速更新|独占创建|校验|HTTP 412/.test(raw))
      return tr(
        '服务器未通过并发写入检查。为避免覆盖，请换用支持版本校验和独占创建的目录。',
        'Use storage that supports version checks and exclusive creation to prevent overwrites.',
      )
    if (step === 'history')
      return tr(
        '无法读取已有同步记录。请先备份远端目录，不要删除原文件。',
        'Cannot read existing history. Back up the remote folder before making changes.',
      )
    if (channel === 'folder')
      return tr(
        '请选择库外已有的可读写文件夹，填写绝对路径。',
        'Choose a writable folder outside the vault and enter its absolute path.',
      )
    if (step === 'input')
      return channel === 's3'
        ? tr(
            '请核对存储桶地址、区域、访问密钥和密钥内容。',
            'Check bucket URL, region and access keys.',
          )
        : tr(
            '请填写完整的 WebDAV 目录地址、账号和密码。地址中不要包含密码或查询参数。',
            'Enter a WebDAV folder URL, username and password. Omit credentials and query parameters from the URL.',
          )
    return tr(
      '请核对目录路径和读写权限，再重新测试。',
      'Check the folder path and permissions, then retry.',
    )
  }
  return {
    message: message(),
    compatible,
    code: code && Number(code) >= 300 ? code : undefined,
  }
}
