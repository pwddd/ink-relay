# InkRelay 项目交付

除非用户在当前任务中另有要求，每次完成本项目的更新后，主动提交并推送到 `pwddd/ink-relay` 的 `main` 分支。插件功能、界面和修复更新同时发布新的 GitHub Release，供 BRAT 用户更新。无需另行询问是否推送。

- 只提交本次任务涉及的项目文件。检查差异，排除凭据、私有路径、测试库、本机日志和无关改动。不要强推或移动已发布的标签。
- 插件更新默认递增补丁版本，保持 manifest.json、package.json、package-lock.json、versions.json、说明和 RELEASE.md 一致。版本标签使用纯数字三段式。
- 先完成相关场景验证。提交后运行 `bash scripts/publish.sh`，它会构建、测试并原子推送代码和版本标签。仅文档调整直接推送代码即可。
- 跟进 GitHub Actions，确认 Release 已公开，核验版本、校验和以及 BRAT 所需的 main.js、manifest.json 和 styles.css。交付时给出发布链接。失败时明确报告未完成的步骤。
