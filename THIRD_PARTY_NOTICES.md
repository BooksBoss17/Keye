# 第三方组件与素材

可页内置 Agent 使用 DeepSeek Harness 核心及其部分插件。具体组件与许可见下方清单。

The Keye ACP adapter adds scoped plugins, questions, goal completion and manual compaction to the upstream ACP entry point. Additional DeepSeek Harness modules (tool-todo, tool-ask-user, tool-goal, time-context and tool-skill) are version 0.3.0-rc.2, copyright 2026 DeepSeek, MIT. Each package includes its license. The image pipeline includes Sharp 0.35.5, @img/colour, detect-libc and the Windows x64 Sharp library. The latter includes dynamically linked libvips. Refer to native/THIRD_PARTY.txt and native/node_modules/@img/sharp-win32-x64/README.md for the component licenses and sources.

Desktop 1.26.36 includes a scoped DeepSeek Harness 0.3.0-rc.1 runtime with Node.js 24.22.3. See native/PACKAGES.json for exact package versions, native/THIRD_PARTY.txt for the bundled copyright, license and notice texts, and native/NODE-LICENSE for the Node.js distribution. Upstream projects include https://github.com/deepseek-ai/deepseek-harness and https://nodejs.org/.

源码树中的 `desktop/setup/dsh-acp-runtime.zip` 收录运行所需的文本文件。包内 `PACKAGES.json`、`THIRD_PARTY.txt` 和 `NODE-LICENSE` 分别保存包版本、上游声明和 Node.js 许可。安装后可在 `native` 目录查阅。Windows 平台文件、Sharp 及其运行依赖由构建器按 `native_packages.json` 中的来源和 SHA-256 获取并验证。

可页组件资源使用 Three.js 0.160.0（含 OrbitControls 和 GLTFLoader）、Apache ECharts 6.0.0、D3.js 7.9.0、Matter.js 0.20.0。资源解压使用 fflate 0.8.2。参见资源目录内的 `THIRD_PARTY_NOTICES.txt`。脚本按离线单文件要求打包、压缩、适配全局对象或提取所需解压函数，相应许可文本随各自的脚本保留。原始来源、版本与完整性信息见构建目录内的锁文件。

可页 项目自有代码使用 [GNU Affero General Public License v3.0 only](LICENSE)。以下组件和数据各自适用上游条款。

| 组件 | 版本及来源 | 发行方式 |
| --- | --- | --- |
| CPython | [3.13.11 Windows x64 嵌入版](https://www.python.org/downloads/release/python-31311/) | 保留原包的 `runtime/LICENSE.txt`。 |
| Microsoft WebView2 SDK | [1.0.3537.50](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3537.50) | Windows 发行包附 SDK 加载器、.NET DLL、`WebView2-LICENSE.txt` 和 `WebView2-NOTICE.txt`。 |
| PyYAML | [6.0.3，MIT](https://github.com/yaml/pyyaml/blob/6.0.3/LICENSE) | Windows 安装包附纯 Python 模块及 `setup/PyYAML-LICENSE.txt`。 |
| Microsoft .NET Framework 4.8 和 WebView2 Evergreen | [微软 .NET 下载](https://dotnet.microsoft.com/download/dotnet-framework/net48) · [WebView2 分发文档](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution) | 安装包内含微软原版签名的联网引导程序，按需要运行，适用微软条款。 |
| Inno Setup | [6.7.3](https://github.com/jrsoftware/issrc/blob/is-6_7_3/license.txt) | 安装包由该版本编译，保留上游安装引擎署名。源码仓库提供安装脚本。 |
| Natural Earth | [1:110m 陆地轮廓，公有领域](https://www.naturalearthdata.com/about/terms-of-use/) | 用于地球示例和预览。 |

WPS 演示、Chrome、Edge 和 Agent 客户端由使用者安装。其使用及许可适用各自供应方的条款。

中文备用字库采用 Noto Sans SC 和 Noto Serif SC。字体文件和对应的 SIL Open Font License 随软件置于 `app/ui/fonts`。导出文件内嵌字库时一并携带许可。[字体来源](https://github.com/google/fonts/tree/main/ofl)

Windows 安装包按构建清单校验并分发 mathtypejx 的 MTEF 读取模块、olefile 和 lxml。各库随附的许可证位于应用目录内对应模块及发行元数据目录。[MTEF 读取器](https://github.com/a917470154/mathtypejx/tree/7d90e7274c85cf56ac28d4d15e593044693d7e70) · [olefile](https://pypi.org/project/olefile/) · [lxml](https://pypi.org/project/lxml/)

## 本地附件读取

Windows x64 构建按 desktop/setup/attachment_packages.json 中的来源和 SHA-256 固定 PDFium、[pypdfium2 5.15.2](https://pypi.org/project/pypdfium2/5.15.2/) 和 [Pillow 13.0.0](https://pypi.org/project/pillow/13.0.0/) 的 wheel。pypdfium2 的许可证与 PDFium 及随附依赖的声明位于 app/pypdfium2-5.15.2.dist-info/licenses/，Pillow 的许可位于 app/pillow-13.0.0.dist-info/licenses/LICENSE。PDFium 在本机提取原文和渲染页面，Pillow 处理上传图片和文档内嵌图片。

## 文稿内嵌字体

可页使用 [mtx-decompressor 1.9.0](https://github.com/ChristopherVR/mtx-decompressor/tree/bb0e738720f36828aedb14c26667bdde0740355c) 解读原稿所带的 EOT 字体。该组件按 Mozilla Public License 2.0 提供。原始发行模块未经修改。来源、版本、校验值和许可全文分别收录在 `provenance.json` 与 `LICENSE` 中。两份文件在源码的 `ui/vendor/mtx-decompressor/` 目录和安装后的 `app/ui/vendor/mtx-decompressor/` 目录中均可查阅。上方链接指向对应版本源码。

组件与文稿中的字体分别适用各自许可。可页不在安装包中分发用户的字体。旧 HTMLPPT 中已有的 EOT 字形仅按文稿临时加载，不在系统安装。新 PPT 或 PPTX 转换不提取原件所带的字体文件。

## 可页内置开源字库

安装包提供以下原始字体文件。各字体独立采用 SIL Open Font License 1.1。完整版权、保留名称与许可条件随每个字族提供，见 app/ui/fonts 下的对应 OFL 文本。文件来源、版本提交和摘要见同目录 open-fonts.json。字体的许可与可页程序的 AGPL 许可分别适用。

- [Noto Sans SC](https://github.com/google/fonts/tree/main/ofl/notosanssc) 与 [Noto Serif SC](https://github.com/google/fonts/tree/main/ofl/notoserifsc)，保留 Adobe、Google 及相关权利人原声明。
- [霞鹜文楷](https://github.com/lxgw/LxgwWenKai)，Copyright 2021–2026 LXGW，Copyright 2020 The Klee Project Authors。仅对浏览器内显示的字形按随附许可的额外授权做子集化，不将子集制成可安装的桌面字体。
- [马善政毛笔楷书](https://github.com/google/fonts/tree/main/ofl/mashanzheng)，Copyright 2018 The MaShanZheng Project Authors。
- [Carlito](https://github.com/google/fonts/tree/main/ofl/carlito)，Copyright 2013 The Carlito Project Authors。原始字形按样式使用。
- [Comic Neue](https://github.com/google/fonts/tree/main/ofl/comicneue)，Copyright 2014 The Comic Neue Project Authors。
- [STIX Two Math](https://github.com/google/fonts/tree/main/ofl/stixtwomath)，Copyright 2001–2021 The STIX Fonts Project Authors。公式字库和数学排版表按原样保留。

[uharfbuzz 0.57.0](https://github.com/harfbuzz/uharfbuzz) 使用 Apache-2.0，许可位于 app/uharfbuzz-0.57.0.dist-info/licenses/LICENSE。其所带 [HarfBuzz 15.0.0](https://github.com/harfbuzz/harfbuzz/blob/15.0.0/COPYING) 的许可与版权说明位于 app/ui/fonts/HarfBuzz-LICENSE.txt。仅对已核对摘要的内置字库裁剪，离线网页无需外部字体服务。
