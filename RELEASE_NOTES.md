# 可页 1.19.5

修复 WorkBuddy 断开后重新登记时仍显示上次工具数、原任务却找不到配对工具的问题。

- 首次登记或重新登记时，按引导核对并刷新本机配置，确认服务和工具已加载后再发送一次提示词。已连接的用户无需重复设置。
- 若「打开连接器」没有跳转，可从「发现 → 插件 → 我的 → 添加 → 自定义连接器」进入。看到 classpage 时请勿再添加同名服务。
- 引导只会请求你在 WorkBuddy 内核对信任。如果旧任务锁定了此前的工具列表，请先刷新服务，再在能加载新工具的任务里配对。

## 安装说明

下载 Windows x64 安装程序，退出可页后直接覆盖安装。安装程序与 SHA256SUMS.txt 见下方附件。

- 升级后若 Codex 旧会话提示 `Transport closed`，请退出并重新打开 Codex，原有 MCP 登记会保留。
- 如需卸载，请先关闭可页和接入的 Agent 客户端，避免运行中的服务占用文件。

[使用说明](https://github.com/BooksBoss17/Keye/blob/v1.19.5/README.md) · [Windows 构建](https://github.com/BooksBoss17/Keye/blob/v1.19.5/desktop/README.md)
