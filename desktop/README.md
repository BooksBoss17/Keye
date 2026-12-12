# 可页桌面版

## 1.9.0 文字与公式

双击文本框，选中文字后在“设计”中调整样式。Enter 新分一段，Shift+Enter 在段内换行，Ctrl+Enter 完成，Esc 放弃。光标处按 Alt+= 或选择“插入 → 公式”可插入行内公式，单击已有公式可修改分子、分母等输入项。没有文字光标时可插入独立公式。

“宋体”和“Times New Roman”使用本机字体。旧文稿能否恢复原字体和行距取决于保留的信息。建议先核对标记为部分恢复的文本框。保存或重新导出后，新播放器随文件一起交付。

适用于 Windows x64，需要 .NET Framework 4.8 和 Microsoft Edge WebView2 Runtime。程序包内附 CPython 3.13.11、WebView2 SDK 1.0.3537.50 的运行组件和对应的许可证。缺少 WebView2 时安装微软提供的 [Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。

- 解压整个压缩包，在同一目录双击 **Keye.exe** 打开操作台。无文件启动进入主页，点击最近幻灯片卡片继续编辑，或选择“新建幻灯片”“打开文件”；编辑时点左上角品牌返回主页，也可把可页 HTML、PPT、PPTX 拖到这个 exe 上打开。导入 PowerPoint 原件需要本机已注册 WPS 演示接口。
- 在编辑器点 **放映**，可在编辑器所在屏幕从当前页全屏放映。展开底部控制栏点「保存截图」，选择保存位置，即可得到包含当前笔迹的 PNG。保存或取消后继续当前放映。Esc 或「退出」返回编辑器。
- 安装后双击 `.htmlppt` 进入 可页编辑器，也可以将 `.htmlppt` 或 `.html` 幻灯片拖到 可页图标上打开。F5 从第一页放映，Shift+F5 从当前页放映。退出时可选择将本次笔迹保存到幻灯片库。
- 使用翻页笔时，建议选择 Page Up / Page Down 或左右键模式。它们对应上一步和下一步，按住时系统发送的重复按键不会连续推进。键盘 ↑ / ↓ 仍直接切换页面。互动动画用鼠标操作。
- 幻灯片库默认在 `%LOCALAPPDATA%/ClasspageStudio/studio.sqlite`，可用 `CLASSPAGE_STUDIO_HOME` 指定编辑工作区。最近打开记录保存在该库中，后台读取和独立放映不会改变排序。同名且文件内容相同的文件通过操作台再次打开时，会继续使用已保存的库内文稿。桌面操作台和指定同一工作区的 可页 MCP 可协同编辑。
- 每个应用进程仅监听本机回环地址，在关闭最后一个主窗口时退出后端。临时 WebView2 用户目录位于系统临时目录。幻灯片、动画和素材可离线工作，在线模型仅在用户配置后使用。

开发构建使用 64 位 Windows 上的 PowerShell，在源码目录调用 `desktop/build.ps1 -OutputDirectory <新的便携目录>`。首次构建会下载指定版本的两个官方依赖包并校验 SHA256。

### 在操作台与已有 Agent 聊天协作

点协作输入框下方的“＋ 文件”，或从文件夹拖入一个或多个文件。桌面版会把原文件的完整路径逐行放进草稿，可以补充说明、删除路径，或直接发送。任何扩展名都可以引用，Agent 需要有对应的文件访问权限。普通浏览器会先询问是否把文件复制到本机幻灯片库的 `feedback-files` 目录，随后使用副本路径。

1. 点编辑器下方的“连接模型”。默认页为“连接 Agent 软件”，右侧“连接 API”可填写模型接口。
2. 选择 WorkBuddy、DeepSeek Harness 或 Claude Code，点击「登记并复制配对提示词」，将提示词发送到目标聊天。已有工具可选「仅复制配对提示词」。Agent 优先配对，重试后仍需人工操作时再打开引导。WorkBuddy 点「打开连接器 → 自定义连接器」，核对服务后自己确认信任。若列表未加载，在「添加 MCP」中确认已有 classpage，按 Ctrl + End，补一个空格再保存，返回列表。Claude Code 请使用本机 Code，必要时在 Connectors → Reload → Reload servers 中重载。配对工具请求权限时由本人按需选择。
3. 关闭文稿会保留绑定。主页「设置 → 协作与模型」或编辑器「连接模型」中可以单独断开聊天，也可以断开该软件的可页 MCP。后者同时撤销该软件在所有本机幻灯片中的绑定和待配对请求，保留其他 MCP 服务和软件。若列表仍显示旧服务，请重载该客户端。升级时可页会核对登记记录，更新仍由可页管理的服务路径。
4. DSH 的会话通知使用宿主自己的会话 ID。WorkBuddy 窗口投递会核对配对指令或已确认的取件提醒，并保护正在输入的草稿。宿主离线、当前聊天无法验证或系统暂未允许窗口切换时，留言保留，也可复制面板中的手工取件指令。

Codex 也可在「连接模型」中登记并复制提示词，再发到目标聊天。只使用可页独立的 classpage 服务。点击「断开 MCP」只移除可页管理的登记。若工具没有刷新，按引导检查 MCP 设置，必要时保存工作后重开 Codex。

已能访问同一 Codex 共享服务时，可选择验证并启用空闲唤醒。此功能需要 Node 22+，准确的 Codex 线程 ID，以及目标线程中的本次配对提示词。

## 构建 Windows 安装包

在 Windows x64 上准备 Python 3.11 或更新版本、.NET Framework 编译器以及 [Inno Setup 6.7.3](https://github.com/jrsoftware/issrc/releases/tag/is-6_7_3)。运行下列命令，按实际安装位置填写 ISCC.exe 路径。

~~~powershell
python -m pip install PyYAML==6.0.3
powershell -NoProfile -ExecutionPolicy Bypass -File desktop/setup/build.ps1 -BuildRoot build/setup -Compiler "C:/Program Files (x86)/Inno Setup 6/ISCC.exe"
~~~

构建输出为 `build/setup/Keye-Setup-x64.exe`。首次构建需要下载上游依赖，或在本地构建缓存复用相同文件。桌面构建脚本检查 CPython 和 WebView2 SDK 的 SHA-256，安装器构建检查微软引导程序的数字签名。源码及第三方许可随包复制。
