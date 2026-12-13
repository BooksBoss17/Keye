# 可页 1.19.1

连接 Agent 时，勾选「新建可打断专用会话」可在可页内开启独立对话。取消勾选即可复制配对提示词，继续使用已有聊天。

- 在「设置 → 协作与模型」开启「允许打断 Agent 编辑」后，支持专用会话的客户端会默认勾选。临时选择只在当前连接窗口内有效。
- 支持本机检测到的 WorkBuddy、Codex 和 Claude Code。DeepSeek Harness 仍通过原聊天配对。已有会话、待配对指令和 API 连接保持原样。
- 修复 Windows 上登记 WorkBuddy 时，配置文件被短暂读取可能导致写入失败的问题。每次重试都检查文件内容，发现其他修改就停止写入。

## 安装说明

下载 Windows x64 安装程序，退出可页后直接覆盖安装。安装程序与 SHA256SUMS.txt 见下方附件。

- 升级后若 Codex 旧会话提示 `Transport closed`，请退出并重新打开 Codex，原有 MCP 登记会保留。
- 如需卸载，请先关闭可页和接入的 Agent 客户端，避免运行中的服务占用文件。

[使用说明](https://github.com/BooksBoss17/Keye/blob/v1.19.1/README.md) · [Windows 构建](https://github.com/BooksBoss17/Keye/blob/v1.19.1/desktop/README.md)
