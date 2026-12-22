# 续墨 0.0.2 共享工作区（试用）

只在可信小组使用。一个数据目录对应一个工作区，仅运行一个服务进程。持有有效令牌的设备都能查看组内笔记和设备信息、发布和编辑草稿。服务端保存明文内容和历史。桌面同步的加密设置不覆盖共享区。不要共享敏感笔记。

## 本机试用

用 Node.js 22，在解压后的目录执行。选择知识库、网盘和公开目录以外的新目录。每台设备单独签发，令牌只在签发时显示，勿发到聊天、截图或日志。

```sh
node ink-relay-server.cjs "$HOME/InkRelayGroup" issue MacA
node ink-relay-server.cjs "$HOME/InkRelayGroup" issue MacB
node ink-relay-server.cjs "$HOME/InkRelayGroup" serve 8787
```

在 Obsidian 命令面板选「共享笔记、协作草稿与设备」，填写 http://127.0.0.1:8787 和本机令牌。插件把令牌放入 Obsidian SecretStorage。服务只监听回环地址。跨电脑连接需自行在受控网络设置受信任的 HTTPS 反向代理并转发 Authorization。不要将数据目录作为静态网站公开。

- 发布前预览所选 Markdown。预览后任一方有变化，请重新预览。接收时另存副本。
- 同路径草稿是独立房间。首次创建以当时内容为起点，后加入者看到已有草稿。窗口约每 650 毫秒交换一次 [Yjs 更新](https://docs.yjs.dev/api/document-updates)，用[相对位置](https://docs.yjs.dev/api/relative-positions)展示其他人的光标。等待共享完成并另存新笔记后再关闭，未发出的修改可能丢失。普通编辑页仍按文件同步。
- 设备名用 1 到 48 位英文字母、数字、下划线或短横线。丢失令牌时撤销旧设备，再用新名字签发。撤销仅限制后续共享请求，无法收回副本或吊销独立 WebDAV 凭证。

```sh
node ink-relay-server.cjs "$HOME/InkRelayGroup" list
node ink-relay-server.cjs "$HOME/InkRelayGroup" revoke MacB
```

定期停服后备份整个数据目录。当前没有自动历史清理、细粒度权限、跨进程并发控制或公网运维保障。
