const en: Record<string, string> = {
  预演同步: 'Preview sync',
  按需下载附件: 'Download attachments',
  暂无待下载附件: 'No pending attachments',
  附件按需下载: 'On demand',
  '这台设备已长时间未同步，请核对远端更新和本机改动。':
    'This device has been offline for a long time. Review changes before continuing.',
  '同步预演。确认前不会发布或替换笔记。':
    'Preview only. Notes will not be published or replaced until you confirm.',
  '发现多份疑似加密或被改名的文件，请检查后继续。':
    'Multiple suspicious file extensions detected. Review before syncing.',

  '请输入完整的 43 位恢复密钥': 'Enter the complete 43-character recovery key.',
  '加密设置与远端不一致，请选择新的专用目录':
    'Encryption settings differ. Choose a fresh destination.',
  '远端已加密，请填写恢复密钥':
    'This destination is encrypted. Enter the recovery key.',
  恢复密钥不匹配或加密内容校验失败:
    'Wrong recovery key or damaged encrypted data.',
  '同步范围或删除策略与最近写入设备不同，请核对两端设置后再继续。':
    'Sync scope or deletion settings differ from the last writer. Review both devices before continuing.',
  '文件在执行期间发生变化，请重新核对。':
    'Files changed during sync. Review again.',
  等待下载: 'Pending download',
  等待上传: 'Pending upload',
  '其他设备已移除，本机仍保留': 'Removed elsewhere, kept locally',
  '操作完成，原有版本已保留。': 'Done. Previous versions remain available.',
  '本机历史已用超过 90%': 'Local archive at 90% or more',
  '本机历史已用超过 80%': 'Local archive at 80% or more',
  '本机历史已满，请先导出或增加容量。':
    'Archive full. Export versions or increase the limit.',
  '写入结果还无法确认，已暂停同步。请先核对服务器记录。':
    'Sync paused. Check the server before trying to save again.',
  '暂时不能安全写入。请检查其他设备是否还在同步。':
    'Waiting for a safe write. Check other devices.',
  '已释放 ': 'Freed ',
  '分块缓存 ': 'Block cache ',
  ' 打开续墨查看详情。': ' Open InkRelay for details.',
  '另一台设备移除了这篇笔记，你的版本已保留。':
    'Removed on another device. Your version is safe.',
  '请先核对移动后的文件，已保留原件。':
    'Check the moved file. The original is safe.',

  检查上次提交: 'Check last save',
  '已看到上次提交。': 'The last save is visible.',
  '服务器仍是上一版。': 'The previous version is still on the server.',
  '暂时无法确认提交结果。': 'Unable to confirm the last save.',
  '请先暂停其他设备，等待在途请求结束，再重试。持续占用时先备份远端目录，请管理员核对后处理。':
    'Pause other devices and wait for outstanding requests before retrying. If still blocked, back up the remote folder and contact your administrator.',
  取消检查: 'Cancel check',
  检查已取消: 'Check cancelled',
  清理缓存并重试: 'Clear cache and retry',
  本机历史待检查: 'Check local history',
  打开同步中心: 'Open sync center',
  '请先升级所有设备上的续墨，再重新连接。':
    'Update InkRelay on all devices before reconnecting.',
  '请改用 HTTPS，或在高级设置中为当前地址和账号允许 HTTP 明文传输。':
    'Use HTTPS, or explicitly allow HTTP for this address and account under Advanced.',
  '无法登录，请检查账号、密码和文件夹权限。':
    'Check your credentials and folder permissions.',
  '存储空间不足，请清理空间后重试。': 'Free some disk space and retry.',
  '无法验证服务器身份，请检查证书和连接地址。':
    'Check the server certificate and URL.',
  '请填写完整的 WebDAV 地址、账号和密码。':
    'Enter a valid address and credentials.',
  '服务器未通过安全写入检查，请查看连接设置。':
    'Safe write checks failed. Review connection settings.',
  '版本记录有异常。为保护笔记，已暂停这次同步。':
    'Unexpected version history. Sync paused to protect your files.',
  '暂时连不上服务器。你可以继续写，稍后会自动重试。':
    'Temporarily offline. Keep writing, sync will retry automatically.',
  同步目录与知识库不能互相包含: 'Use a separate folder outside the vault.',
  '本机历史空间不足，部分版本未归档。请导出历史或增加容量。':
    'Local history is full. Export old versions or increase the limit.',
  '这次同步未完成，请查看详情。': 'Sync did not complete. See details.',

  '保存到 Obsidian 密钥库。连接地址和账号不变时可以留空。':
    'Saved to Obsidian SecretStorage. Leave blank to reuse the same connection.',
  连接检查: 'Connection check',
  '在专用目录创建并清理临时探针，不上传笔记。':
    'Write and remove temporary test objects without uploading notes.',
  测试连接: 'Test connection',
  '已连接，服务器通过了写入检查。': 'Connected. Write checks passed.',
  同步附件: 'Include attachments',
  '关闭后仅同步 Markdown 笔记。': 'Turn off to sync Markdown files only.',
  单个文件大小上限: 'Maximum file size',
  不同步这些文件或文件夹: 'Excluded files and folders',
  '每行一个库内路径。不会删除已经上传的版本。':
    'One vault-relative path per line. Existing remote versions are kept.',
  '默认删除只影响本机。服务器历史和恢复副本不会自动清理。首次连接和异常批量变更会等待你在同步中心确认。':
    'Deletions are local by default. Remote history and recovery copies are retained. Review first sync and unusual batches before applying them.',
  查看旧版本和已移除的笔记: 'Older versions and removed notes',
  同步中心: 'Sync center',
  智能删除与移动: 'Propagate deletions and moves',
  '请在所有设备上分别开启。只传播运行期间收到的文件移除或改名事件。其他端仅自动回收已关闭且未改动的普通 Markdown。附件、白板和 .excalidraw.md 会保留原件。':
    'Enable on every device. Only live file events propagate. Only closed, unchanged ordinary Markdown files can be moved to recovery. Attachments and drawings stay in place.',
  移除保护期: 'Deletion grace period',
  ' 小时': ' h',
  保留最近快照数: 'Snapshots and local versions per file',
  ' 份': ' versions',
  本机编辑后的保护时间: 'Protect recent edits for',
  ' 秒': ' s',
  自动合并独立段落: 'Merge separate paragraphs',
  '默认关闭。只合并能确定位置的普通文本，先保存双方原稿。可在同步中心撤销。':
    'Off by default. Only aligned plain text is eligible. Both originals are saved. Undo in Sync center.',
  编辑与提醒: 'Editing and notifications',
  提醒方式: 'Notification style',
  '专注只提醒重要异常。标准会提示当前笔记的版本差异和同时编辑。协作还会显示其他设备的查看状态。':
    'Focus shows important issues. Standard includes conflicts and simultaneous edits. Collaboration also shows viewers.',
  专注: 'Focus',
  标准: 'Standard',
  协作: 'Collaboration',
  共享在线状态: 'Share presence',
  '默认关闭。开启后约每 3 秒共享设备别名、当前笔记路径的摘要和编辑状态。别名也会写入新版本记录。关闭后仍有冲突保护。':
    'Opt in to send your device alias, note path digest and activity every three seconds. New versions include the alias. Conflict protection works without presence.',
  这台设备的名称: 'Device name',
  '例如 办公电脑': 'Office computer',
  输入时共享行号: 'Share cursor line',
  '仅共享光标所在行与总行数，不表示写作完成度。':
    'Shows cursor line and total lines, not writing progress.',
  '允许当前地址和账号使用 HTTP': 'Allow HTTP for this address and account',
  '默认关闭。网络中的其他人可能读取或篡改笔记、窃取密码。仅在了解风险后开启，更改地址或账号后需要重新确认。关闭已授权的 HTTP 会立即暂停同步。':
    'HTTP exposes passwords and notes to others on the network. Only enable if you understand the risk. Changing the account or URL resets consent. Revoking it pauses sync.',
  '绿联 WebDAV 兼容模式': 'UGREEN WebDAV compatibility',
  '用于忽略条件写入的服务器。所有设备都要使用续墨。每次提交会多保存一份旧索引。':
    'For servers that ignore conditional writes. Use InkRelay on every device. Each commit also backs up the prior index.',
  自动调整检查频率: 'Adaptive polling',
  '协作时加快，空闲或后台时降低频率。保存事件仍会触发同步。':
    'Poll more while collaborating and less while idle. Saving still triggers sync.',
  检查服务器的间隔: 'Check interval',
  网络请求超时: 'Request timeout',
  '保存后如看到“查看同步计划”，点击状态栏核对变更。升级索引前请先更新其他设备。':
    'Review the plan from the status bar after saving. Update all devices before migrating the index.',
  同步受阻: 'Sync blocked',
  正在自动同步: 'Sync enabled',
  当前已暂停: 'Paused',
  保存并开启: 'Save and start',
  '当前同步完成后即可保存。': 'Wait for this sync to finish before saving.',
  暂停同步: 'Pause sync',
  取消: 'Cancel',
  '比较版本 · ': 'Compare versions · ',
  '正在读取两个版本…': 'Reading both versions…',
  ' 选择后会再次检查文件是否有变动。':
    ' Changes will be checked again before applying.',
  '这台电脑 · ': 'This device · ',
  ' 字节': ' bytes',
  服务器: 'Server',
  预览合并结果: 'Preview merge',
  '已找到互不重叠的修改 · 查看智能合并建议':
    'Separate edits found · Preview suggested merge',
  采用智能合并: 'Apply suggested merge',
  '合并后的笔记会同步到其他设备。两份原稿都会保留。':
    'The merged note will sync to other devices. Both originals will be kept.',
  这里没有内容: 'Empty',
  选左侧: 'Use left',
  选右侧: 'Use right',
  两段都要: 'Both',
  使用所选段落: 'Apply selection',
  合并所选段落: 'Merge selection',
  '请确认预览中的段落顺序和格式。两份原稿都会保留。':
    'Check order and formatting. Both originals will be kept.',
  '附件或较大的笔记请先查看副本。此处不会自动覆盖原文件。':
    'Review the copy first. Large files and attachments will not be replaced automatically.',
  打开服务器副本: 'Open server copy',
  稍后处理: 'Later',
  保留两份: 'Keep both',
  '这台电脑的版本保留原名，服务器版本将以另一文件名另存，两份都会同步。':
    'Keep the local name and save the server version under another name. Both will sync.',
  使用这台电脑的版本: 'Use local version',
  同步这台电脑的版本: 'Publish local version',
  '其他设备可能更新这篇笔记，服务器旧版仍可找回。':
    'Other devices may update this note. Previous versions remain in history.',
  使用服务器上的版本: 'Use server version',
  更新这台电脑的笔记: 'Update this device',
  '先保留本机副本，再用服务器内容更新当前笔记。':
    'Save a local backup before applying the server version.',
  重新检查: 'Recheck',
  最近活动: 'Activity',
  待确认: 'Review',
  已移除: 'Removed',
  未同步: 'Unsent',
  版本历史: 'History',
  设备: 'Devices',
  任务与性能: 'Performance',
  快照与空间: 'Snapshots',
  诊断: 'Diagnostics',
  '续墨 · 同步中心': 'InkRelay · Sync center',
  '搜索笔记、文件夹或设备': 'Search notes, folders or devices',
  刷新: 'Refresh',
  设置: 'Settings',
  同步已暂停: 'Sync paused',
  '! 同步已暂停': '! Sync paused',
  查看同步计划: 'Review sync plan',
  '↻ 正在同步': '↻ Syncing',
  请核对同步计划: 'Review the sync plan',
  已暂停: 'Paused',
  等待重试: 'Retry pending',
  正在检查笔记: 'Checking notes',
  '最近检查 · ': 'Last check · ',
  正在连接: 'Connecting',
  ' 共 ': ' Total: ',
  ' 项。确认将应用全部项目，包括搜索结果以外的文件。':
    ' items. Approval applies to all files, including filtered items.',
  确认并同步: 'Confirm and sync',
  '文件有变化，请重新核对计划。': 'Files changed. Review the plan again.',
  立即同步: 'Sync now',
  重新连接: 'Reconnect',
  继续同步: 'Resume sync',
  '当前两边都没有待传输的笔记。': 'No pending files.',
  显示更多: 'Show more',
  重新核对: 'Check again',
  等待处理: 'Pending',
  检查完整性: 'Verify integrity',
  查看缓存大小: 'Measure cache',
  清理分块缓存: 'Clear local cache',
  清理缓存: 'Clear cache',
  '只移除本机可重新下载的临时分块。':
    'Only temporary local blocks are removed.',
  另存快照: 'Export snapshot',
  '会占用额外本机空间，请确认磁盘容量。':
    'Check available disk space before exporting.',
  '已关闭在线状态共享。': 'Presence is off.',
  当前未连接: 'Offline',
  本机备注: 'Local label',
  保存备注: 'Save label',
  恢复提醒: 'Unmute',
  静音: 'Mute',
  移除记录: 'Remove entry',
  查看原稿: 'View original',
  撤销合并: 'Undo merge',
  '恢复这台电脑合并前的版本并同步，合并结果仍可从版本历史中找回。':
    'Restore and sync the local original. The merge remains in history.',
  另存为新笔记: 'Save as new note',
  批量保留两份: 'Keep both for batch',
  '本机保留原名，服务器版本将各自另存。逐项重新检查，已变化的项目会跳过。':
    'Keep local names. Save server versions separately. Changed files will be skipped.',
  查看差异: 'Compare',
  查看回收站原件: 'View original',
  查看新副本: 'View copy',
  查看历史: 'View history',
  重试: 'Retry',
  '没有符合条件的记录。': 'No matches.',
  '这里暂时没有记录。': 'No records yet.',
  '第一次同步前，请确认目录和文件范围。':
    'Confirm the folder and scope before first sync.',
  '发现大批量变动或文件内容明显减少，请核对后继续。':
    'Many files changed or shrank. Review before continuing.',
  '近期批量删除、缩小或集中修改文件，已暂停。请先检查其他同步服务和本机历史。':
    'Repeated deletions or changes detected. Check other sync tools and local history first.',
  '升级远端索引前请确认所有设备均已支持第 2 版索引。旧版将无法继续同步。':
    'Check that every device supports index format 2 before migration. Older clients cannot sync afterwards.',
  上传: 'Upload',
  下载: 'Download',
  无法读取: 'Unreadable',
  收到移除标记: 'Remote removal',
  删除与修改冲突: 'Deletion versus edit',
  本机缺失: 'Missing locally',
  移动: 'Move',
  空文件待确认: 'Empty file needs review',
  更新本机: 'Update local copy',
  保留附件两版: 'Keep both attachments',
  发布修改: 'Publish edits',
  保留双方: 'Keep both',
  内容一致: 'Identical',
  '两边的修改都已保留。': 'Both versions are safe.',
  '本机已移除，服务器有新修改。已在本机另存副本。':
    'Removed locally. A copy of the server edits was saved.',
  '已从本机移除，服务器仍保留副本。': 'Removed locally. A server copy remains.',
  '其中一份变成了空文件。请先检查内容。':
    'One version is empty. Check the contents first.',
  '你刚改过这篇笔记，另一台设备又有更新。请核对原文件和另存的版本。':
    'Another device changed your recent work. Compare the original and the saved copy.',
}
export function translate(language: string, text: string) {
  if (language !== 'en') return text
  if (Object.hasOwn(en, text)) return en[text]
  return text
    .replace(/^本机与服务器已核对 · /, 'Checked with server · ')
    .replace(/^上次检查 /, 'Last check ')
    .replace(/^有 (\d+) 项待确认$/, '$1 to review')
    .replace(/^(\d+) 项未同步$/, '$1 pending')
    .replace(/^(\d+) 份新副本$/, '$1 new copies')
}
