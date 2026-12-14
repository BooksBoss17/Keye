# 可页 1.19.4

在「连接模型」取消勾选新建专用会话，按引导完成首次确认，再把复制的指令发到目标聊天一次。看到「已绑定」表示配对成功。

- 修复完成首次引导后，编辑器失去焦点导致提示词未自动复制，以及切回可页的第一次点击可能失效的问题。
- 更新 WorkBuddy 的重新保存和信任引导。Claude Code 区分空白新会话与已有聊天，补充右侧栏的 Config changed、Reload servers 和重新连接步骤。首次接收准备期间可以直接将留言排队。
- 修复收到回复后直接点击「断开 MCP」失败的问题。其他客户端的登记和已完成的答复保留。
- 连接指令明确要求会话编号未知时留空，避免为查找编号执行多余的命令。

## 安装说明

下载 Windows x64 安装程序，退出可页后直接覆盖安装。安装程序与 SHA256SUMS.txt 见下方附件。

- 升级后若 Codex 旧会话提示 `Transport closed`，请退出并重新打开 Codex，原有 MCP 登记会保留。
- 如需卸载，请先关闭可页和接入的 Agent 客户端，避免运行中的服务占用文件。

[使用说明](https://github.com/BooksBoss17/Keye/blob/v1.19.4/README.md) · [Windows 构建](https://github.com/BooksBoss17/Keye/blob/v1.19.4/desktop/README.md)
