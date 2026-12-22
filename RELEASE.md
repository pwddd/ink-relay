### 续墨 · InkRelay 0.0.2

- 设置分为连接、同步范围、数据保护、协作与提醒、高级五页，测试和保存按钮固定在下方。
- 移除厂商模板。WebDAV 按服务器的写入能力提供兼容建议，保留原有设置。
- 连接测试现在显示失败步骤与处理建议，检查临时文件的删除权限及已有同步索引的格式。


Obsidian 桌面同步插件，支持 WebDAV、S3 兼容存储和共享文件夹。提供同步预演、附件按需下载、冲突比较、保留两份和本机历史恢复。

**桌面安装**　下载 `ink-relay-0.0.2.zip`，解压到知识库的 `.obsidian/plugins/` 下，确认插件目录为 `ink-relay`。使用 Obsidian 1.11.4 或以上版本。首次同步前请独立备份，并核对同步范围。

**可选组件**　`ink-relay-server-0.0.2.zip` 是自托管协作服务，服务端明文保存共享内容。轻量试用包 `ink-relay-mobile-0.0.2.zip` 仅支持共享工作区，尚未通过手机真机验证。同一库只安装一种插件包。

[使用说明](https://github.com/pwddd/ink-relay/blob/0.0.2/README.md) · [冲突处理](https://github.com/pwddd/ink-relay/blob/0.0.2/CONFLICTS.md) · [协作服务](https://github.com/pwddd/ink-relay/blob/0.0.2/SERVER.md)
