# HTMLPPT 单文件格式

可页按文件用途选择封装。文稿、页 ID、对象 ID、动画和 Agent 编辑命令在两种封装中通用。封装版本与文稿中的 `classpage/1`、`classpage/2` 独立演进。

| 使用场景 | 文件 | 打开方式 |
| --- | --- | --- |
| 继续创作、批注、放映 | 新版 `.htmlppt` | 支持下述二进制封装的可页或插件。播放器和内置字体由可页提供。 |
| 浏览器离线放映、交给旧版可页 | `.html` | 自带播放器、样式和所需的内置字体。旧编辑器仍须支持文稿所用的功能。 |
| 打开历史文件 | 旧版 `.htmlppt` | 按原有单文件 HTML 读取。仅打开不会改写原件，修改后保存为 `.htmlppt` 时使用新版封装。 |

请使用“导出”或“另存为”完成格式转换。重命名后缀无法转换内容。Agent 通过 `studio_import`、`studio_inspect`、`studio_edit` 和 `studio_export` 操作文稿，不需要编辑二进制文件。MCP 导出默认使用 `html`，选择 `format="htmlppt"` 可导出新版工作文件。

## 可页二进制封装 keye-htmlppt/1

新版 `.htmlppt` 从 ZIP 本地文件头（十六进制 `50 4B 03 04`）开始。所有条目均为普通文件，名称区分大小写。下列是完整清单，读取时无需将文件解压到磁盘。

| 条目 | 内容 |
| --- | --- |
| `manifest.json` | UTF-8 JSON 对象。`format` 固定为 `keye-htmlppt/1`，`deckSha256` 为 `deck.json` 解压后原始字节的 SHA-256，`assets` 将每个素材的 SHA-256 映射到 MIME 类型。哈希均为 64 位小写十六进制串。可选 `copyId` 为 32 位小写十六进制副本标记，只用于区分副本。 |
| `deck.json` | UTF-8 JSON 文稿对象，等同于 HTML 中的 `pack.deck`。写入时使用 DEFLATE，保留组件源码、公式、备注、黑板与编辑数据。 |
| `assets/<sha256>` | 每个被引用的素材各一项，内容为原始字节。图片、GIF、音频、视频和离线组件库直接存放，无需 Base64 或媒体转码。未压缩的内嵌字体可用 DEFLATE 无损封装，已压缩的 EOT 和 WOFF 直接存放。 |

清单的素材键、实际文件名和文稿引用集合必须完全相同，包含页图、背景、网页、对象素材、封面、原始媒体、文稿自己的字体和组件依赖。MIME 范围见 `store.ASSET_MIMES`。已安装的组件库或以前导入的素材不能补齐文件中的缺件。可页提供的通用播放器和内置回退字体不随每份工作文件重复打包。

实现使用单卷 ZIP32，接受 STORE 和 DEFLATE，允许数据描述符。无加密、目录、额外字段、注释、重复名称、路径跳转和链接。上限为 32,768 个素材、4 MiB 清单、256 MiB 文稿 JSON、单项素材 256 MiB，整包及解包内容均小于 2 GiB。导入前核对目录和长度，逐项核对 CRC、摘要及文稿依赖。摘要用于一致性检查，不能证明文稿来源。未知封装版本应提示升级。

第三方读取器可用标准 ZIP 库取得文稿。写入器可参考 `htmlppt.stream_htmlppt`。文件对外发布前需完成全部校验。插件的“打包”工具仍生成含离线 HTML 和图片的独立交付包，与此工作文件分开使用。

## 离线 HTML 与早期 HTMLPPT

HTML 以 application/json 脚本 classpage-data 保存 deck 和 assets。标题、原始文本、演讲备注和主序列在此处可直接提取。编辑器只解析该数据，导入现有 HTML 时不会运行其中的脚本。已发布的静态幻灯片可通过对应图片目录迁移。

## 独立交付与资源库

资源库是制作工具。导出的 HTML 和 HTMLPPT 必须包含播放所需的资源，不能引用可页安装目录、知识库路径、在线 CDN 或开发机。内置的脚本不依赖 Node.js。系统字体、图形设备支持和用户自行嵌入的外部服务不由此规则提供。

- 没有组件库依赖时继续使用 `classpage/1`，不带入库脚本或解压器。
- 存在组件库引用时使用 `classpage/2`。单文件中的播放器直接读取内嵌字节。旧编辑器不能识别此格式，请用支持该版本的 App 和插件编辑。仅用浏览器放映可用同名 HTML。移除最后一个依赖后，新的保存和导出回到 `classpage/1`。
- 组件的 `dependencies` 是有序引用数组。编辑时可以交给服务一个名称数组，例如 `["orbit-controls", "gltf-loader"]`。服务依次补齐 Three.js、视角控制、模型加载，按版本去重。每项写入 `id`（如 `three@0.160.0`）和 `asset`（对应压缩包的 64 位小写 SHA-256 十六进制值）。避免同一个组件混用同名库的不同版本。
- 组件库使用带许可的 gzip 脚本。HTML 中的 `assets` 沿用 `data:application/octet-stream;base64,`。二进制封装直接存放相同的 gzip 字节，清单中标注 `application/octet-stream`。导出方必须收集完整依赖，导入时对照受信目录与实际字节核查，不接受未知名称、任意路径、版本不符或缺失项。独立浏览器播放时校验字节，再将库按顺序装入组件沙箱。每个组件维护自己的运行状态。
- 复制、另存、撤销、重做、回滚与放映批注都保留对应版本的引用。脚本在文稿内只存一份，不按页面重复。原有内联脚本继续使用原路径，不自动拆解旧脚本。替换资源必须显式改动引用，不得用同一版本名静默改写已交付的内容。

## 页面与对象

### 可编辑段落与行内公式

可页 1.9.0 在 `text` 和 `formula` 对象上增加可选的 `richText`。没有此字段的旧对象继续可用。版本 1 的结构示例如下。

```json
{
  "version": 1,
  "paragraphs": [
    {
      "id": "p1", "align": "left", "line": 1.5,
      "runs": [
        {"id":"r1","kind":"text","text":"比例","font":"宋体","latin":"Times New Roman","size":24,"color":"#0070C0"},
        {"id":"r2","kind":"math","omml":"<m:oMath xmlns:m=\"http://schemas.openxmlformats.org/officeDocument/2006/math\"><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>"},
        {"id":"r3","kind":"break"},
        {"id":"r4","kind":"text","text":"下一行","italic":true}
      ]
    }
  ]
}
```

段落和片段 ID 在对象内唯一，采用 1 至 80 个英数字、下划线或短横线。字符属性有 `font`、`latin`、`size`、`color`、`bold`、`italic`、`underline`、`shift` 和 `tracking`。字号和几何均使用画布单位，基线偏移以字号为单位。段落可设置 `align`、倍数行距 `line`、固定行距 `linePt`、`before`、`after`、`indent`、`left` 和 `right`。自动折行不产生新段落，手动换行使用 `break`。公式表格用 `grid` 和段落的 `cell` 记录行列归属。

读取时以 `richText` 为准，编辑服务派生 `text` 与整框 `omml`。正文、公式和段落在原对象中共享位置与动画。保留 `office` 中的导入属性和未知 XML 作为只读元数据。原稿的裁切图和原生排版仅供未改动的外观使用。有效编辑后以新的段落布局显示，更新动画段号，保留原形状 ID。旧稿关联的源 PPTX 需在本机存在且内容指纹、对象 ID 和内容匹配才用于恢复。仅有旧合成公式时尽量恢复段落和公式，缺失的字体与手动换行类型无法保证完全复原。

### Agent 局部写入

从 `studio_inspect` 读取页、修订号和真实 ID。用 `studio_edit` 或 `studio_session_reply` 传递下列 edits。下例将“比例”首字替换成“占”，再把分子从 1 改为 3。

```json
[
  {"path":["slides","p1","elements","label","richText","r1"],"value":{"start":0,"expected":"比","text":"占"}},
  {"path":["slides","p1","elements","label","richText","r2"],"value":{"slot":"num","expected":"1","text":"3"}}
]
```

`start` 按 Unicode 码位从零计，省略时匹配完整片段。公式可用唯一的 `slot`（num、den、sup、sub、deg、e），也可用 `leaf` 指定从零开始的 m:t 序号或传入完整 `omml`。修改样式用 `{"style":{"bold":true}}`，段落属性路径末项用段落 ID。新增片段、分段和合并需整体提交 `richText`，不重用无关 ID。不同片段的并发编辑可合并，过期目标或旧值不匹配时整批拒绝。新公式沿用 OMML 验证。已有公式和未改的段落无需重写。

普通单文件 HTML 导入后，页面的可选 `webPage` 字段保存原网页 UTF-8 资源的 SHA-256。资源随幻灯片内嵌，类型为 `application/octet-stream`。网页在编辑器和放映中使用隔离的独立视口，根据可用画布尺寸排版。页面的 `elements` 与 `order` 仍可容纳后来添加的对象或笔迹。

可页编辑器在公式对象中保存 Office Math XML 字段 `omml`，并保留 `text` 供编辑和兼容读取。分式在 OMML 中以 `m:f`、`m:num` 和 `m:den` 表示。旧文稿中的文本或 MathML 公式在读取时转换，再次保存或导出时携带 OMML。基本形状可以带有 `shape` 预设名，同时保留其基础对象类型和原有位置、大小、颜色等字段。

放映笔迹作为独立的 `ink` 对象保存在页面的 elements 和 order 中。通用位置、宽高、旋转、color 与 size 描述其版式和画笔外观。ink.view 记录采样坐标中的原始边界，ink.points 保存平滑曲线的点，ink.masks 保存局部擦除的轨迹、直径及其到采样坐标的仿射变换。重新编辑和缩放保留采样及擦除信息。

## 文稿黑板

文稿可选字段 `boards` 是按显示次序排列的黑板数组。缺省时没有已保存的黑板。每块黑板使用自己的 `width`、`height` 记录书写时的逻辑尺寸，白色底面上的 `elements` 和 `order` 只包含笔迹。没有单独尺寸的旧数据按幻灯片尺寸显示。黑板不计入幻灯片页数或动画步骤。

保存时，黑板、笔迹和原幻灯片写入同一个 HTMLPPT。已关联的 HTMLPPT 继续写回原文件。首次从 PPT、PPTX 或 HTML 创建合并文稿时，保留原件，优先在同目录生成 HTMLPPT。若有同名文件则使用未占用的编号。仅在本机库中的文稿保存到库内的 documents 目录，可以在主页右击文稿定位。独立浏览器放映通过下载合并后的离线 HTML 保存黑板，可再导入可页继续编辑。

## 幻灯片结构

文稿用 width、height 表示同一个逻辑画布上的单位。slides 是稳定页 ID 到页面的映射；order 表示页序。每页同样具有 elements 映射和 order，数组从底层到顶层。reference 是可选的 WPS 全页 PNG 的 SHA256，backdrop 是独立背景。对象的 x、y、w、h 为编辑画布中的包围框，rotation 为顺时针角度。对象可以包含 asset、poster、Unicode 文本、字号及样式。导入对象的 original 记录初始样式，用于判断是否沿用原生外观。资源通过内容哈希去重。表格的换行分行，Tab 分列；图表使用名称与数值两列。

1.13 原生导入的文稿记录 `pptEngine=native`、`pptImportVersion=3` 和检测到的 `pptFormat`。页面可含 `pptBackground`、平铺尺寸 `pptTile`、隐藏标志 `pptSkip` 和自动切页间隔 `pptAdvanceMs`。矢量绘制使用 `pptDrawing` 中的路径和画笔数据，裁切和镜像由 `pptCrop`、`pptFlip` 描述。内部跳转优先采用稳定的 `pptJumpId`。这些可选字段不依赖外部文件或 WPS 进程。

原生段落、表格和行内公式使用 `richText`。旧公式和嵌入文档可同时有 `original` 和 `asset`，以便未修改时显示原预览。更改文字或公式后使用当前数据重新排版。请按段落和片段 ID 修改，保留未修改的 OMML 节点。`importReport` 保存原生读取器给出的提示。

旧编码 MP4 转换成功时，视频对象的 `asset` 指向 H.264 播放副本，`pptOriginalMedia` 指向未经改写的原视频。两者与 `poster` 一样由文稿按 SHA-256 引用。无需转码的 MP4 只存一份。

仅为兼容已有文稿保留以下字段。新 PPT/PPTX 转换不复制原字体资源，按实际字体用途映射到随附开源字体，导出时将字库和许可保存在离线页面内。旧稿可选的 `pptFonts` 保存每个字形的 `family`、`bold`、`italic` 和 `asset`。每个资源引用指向该 PPTX 中原有的 EOT 数据，随文稿一并保存在素材集合里，以 SHA-256 校验。仅在文稿内临时加载，字体使用受原有许可约束。单份文稿最多保留 24 个字形，单项上限 24 MiB，合计不超过 72 MiB。此字段可省略，缺少时沿用本机和随附替代字体。

导入的带数据图表沿用 `chart` 对象的 `text`。一行表示一个类别，首列是标签，其余各列按系列顺序放数值，用 Tab 分隔，空值与 0 分开处理。`pptChart` 保存类型、标题、系列名称、配色及图例设置。播放器从当前文本重绘，不读取原 Excel 文件。旧版普通条形图仍使用两列文本。

steps 数组元素包含 target、effect、trigger、duration 和 delay。click 开启新的点击组，with 与前一个效果同起点，after 跟随前一个效果终点，再叠加 delay。首个点击之前的自动效果属于第 0 步。进入效果的对象在首次进入前隐藏。transition 与 transitionDuration 属于页面。播放、编辑和代理快照复用同一绘制模块。

## 原子编辑

读取当前 revision 后发送命令。request 是单次操作的唯一标识，重试同一命令时沿用。例：

```json
{
  "id": "幻灯片ID",
  "command": {
    "op": "edit",
    "base": 12,
    "request": "一次性请求ID",
    "actor": "agent",
    "edits": [
      {"path":["slides","p11","elements","s11-23","x"],"value":412},
      {"path":["slides","p11","transition"],"value":"fade"}
    ],
    "feedbackId":"待处理意见ID",
    "reply":"已移动箭头并设置页面淡入。"
  }
}
```

路径按 ID 定位；数组整体替换。添加元素时一并更新层序；删除元素时一并移除动画引用。服务端对整组操作做文档及资源校验。基础版本落后时，若命令涉及的属性仍与该版本一致，可以合并；冲突则整组退回。回复与编辑在同一事务中提交。撤销重做按幻灯片编辑历史恢复状态，反馈记录长期保存。不同使用者在同一受信任本机工作区进行协作。

## 动画与互动组件

图片可用可选字段 `entryMotion` 标记叠页入场。`stackBack` 先滑入，`stackFront` 稍后跟进。进入编辑画布或放映页面时播放一次，缩略图与减少动态效果模式保持静止。此效果不占用 `steps`，为同一对象添加动画步骤后优先使用该步骤。未识别此字段的播放器仍按图片原位显示。

Agent 创作的公式以 Office Math XML 为源。原生对象使用 `type: "formula"` 与 `omml` 字段；分式使用 `m:f`、`m:num`、`m:den`，根元素声明 `xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"`。可从 `studio_catalog(section="authoring")` 返回的 `formulaExample` 复制完整对象。组件中用 `<script type="application/omml+xml">…</script>` 内嵌同样的 XML；代码也可调用 `container.replaceChildren(window.studioFormula(xml))`。网页显示层从 OMML 生成 MathML，以浏览器原生数学排版显示分子、分母。

创作指引适用于客户端发起的任务，沿用现行 HTMLPPT 文件格式。新建文稿返回 `authoring.canvas`、创作指引及结构示例。`studio_inspect` 返回实际画布尺寸。编辑器留言的 `context.scope` 缺省为 `page`，`scene` 使用同样的页面边界，`deck` 允许按文稿内路径安排多页。自适应使用 `scope=deck` 并附带 `adaptive=true`，按要求选择最小修改范围。`context.selection` 是发送时在 `context.slide` 选中的图层 ID 列表，关闭附带选中图层后为空。绑定会话通过 `studio_session_receive` 读取冻结的范围、画布和选区，再通过原留言回执提交修改。

用 `studio_catalog` 查询新幻灯片可选的动画效果 ID，编辑器与 Agent 共用这份清单。导入的既有效果 ID、轨迹、触发与计时继续按原记录回放。单文件 HTML 的播放目录仅随文稿收录实际使用的效果与切换。参数 `section` 支持 `effects`、`transitions`、`templates`。查询模板时增加 `name` 可取得源码、默认参数、封面资源 ID 和动作名称。在当前工作区创建对象时，补齐位置、宽高及通用样式字段，并将对象 ID 加入页面的 `order`。参数或源码修改沿用 `studio_edit` 的版本与字段冲突检查。

互动对象的 `type` 为 `component`，`html` 为自包含 HTML 字符串。可使用 SVG、Canvas、WebGL 和内嵌 JavaScript。`parameters` 保存数字、布尔值或文本，`actions` 保存组件实现的动作名。编辑态可选用 `poster` 指向本工作区已有图片素材。放映实例使用独立来源的沙箱 iframe，初始参数位于 `window.studioParams`。组件通过监听 `message` 处理 `event.source === parent`、`event.data.type === "studio-action"` 的消息，动作名在 `event.data.action`。同页前进保留实例，回退重建实例并重放此前的控制动作，离页释放实例。播放和快照时会运行组件代码，适合用户或协作 Agent 创建的自包含交互组件。

### 场景的控制方式

每个 `component` 的顶层字段 `playbackMode` 独立生效。无该字段的旧文稿沿用原先的时间线与直接操作行为。更改方式保留原有动作数据。先考虑画面要揭示的变化、可操作的结果和接下来的内容，再选控制方式。同页可以混合使用。

| 值 | 何时使用 | 操作效果 |
|---|---|---|
| `auto` | 自动展示，如连续旋转的展品 | 加载即运行，循环与节奏由 HTML 内容决定。可选 `entryAction` 必须取自 actions，只在载入后发送一次。点击穿透，跳过时间线的组件控制动作。 |
| `step` | 按既定次序说明过程 | 下一步切换阶段。每段可独立播放，回退跨过该对象的阶段时重建。 |
| `interactive` | 自主比较、调整参数、切换视角或输入 | 操作由组件提供。翻页、同页回退均保留当前实例，不发送预设指令。 |
| `hybrid` | 需要按步引导也需要自由操作 | 首次手动操作后，此组件切换为自主控制。仅悬停或翻页键不会接管。特殊手势可显式调用 `window.studioTakeControl()`。 |

只过滤指向该组件的 `effect="component"`。跳过后为空的组不占下一步。同组其他对象、普通入场和答案揭晓照常执行。层内可用 `window.studioPlaybackMode` 读取方式。控制信息按当前页和 iframe 来源隔离。

**局部播放**　`auto` 和 `step` 可选顶层 `localPlayback`。省略时不添加按钮。`pause` 提供暂停和继续，`replay` 提供重播，`basic` 两者都有，`full` 还可切换 0.5、1、1.5、2 倍速。在组件右下角给按钮留出空间。画面仍能翻页，按钮只影响本段。局部操作会取消当前的定时翻页。跨段后局部时钟从零计时，保留暂停状态和倍率。重播从本段开头播放，不重复发送步骤。

在 Canvas、SVG 或 WebGL 的绘制循环中读取 `window.studioClock.now()` 获取本段秒数，按当前时刻计算画面。需要清理轨迹时监听 `studio-playback` 的 `event.detail.reset`。也可以在 CSS 动画元素本身添加 `data-studio-motion`。按钮仅在场景读过时钟或检测到标记的动画时显示，普通定时器和未标记的动画独立工作。

**开场与接管**　自主或混合组件可调用 `window.studioIntro(t => draw(t))`。每帧传入开场秒数，回调返回 `false` 时结束。手动介入、恢复已保存的状态或混合组件收到首个预设后，不再执行开场回调。其他渲染逻辑继续运行。自行调度的开场可检查 `window.studioIntroSignal.aborted`，并监听信号的 `abort` 事件取消待执行的任务。仅改变节奏的自定义控件可以标 `data-studio-transport`，其点击不接管混合演示。参数选择、拖动与输入保留正常接管语义。

自主和混合组件可选 `rememberState: true`。跨页默认重新进入。需要恢复时，操作后及时 `window.studioSaveState({index:2})`，初始化时用 `window.studioInitialState?.index ?? 0`。仅存放演示必需的非敏感数据，单组件 JSON 最长 16384 个 UTF-16 代码单元，传 null 清除。只保留在当次放映的内存中。宿主不会自动采集输入、DOM、脚本或截图。

跨页缓存按最近写入的页面更新，最多 128 页和 2,097,152 个 UTF-16 代码单元，达到上限时淘汰较早页面。该缓存和编辑器的网页持久存储分离。

本地已绑定的 MCP 会话先用 `studio_session_receive` 获取 `feedbackId`，用 `studio_session_ack` 的 `feedback_id` 确认，再通过 `studio_session_reply` 提交 `edits`。长内容可改用接收结果中的 `localDraft.path`，仅写 UTF-8 的非空编辑数组，最大 16 MiB，不存会话凭据。将最终文件字节的 SHA-256 作为 `draft_sha256` 传入，不同时传 `edits`。路径由文稿库和留言标识确定，不接受客户端指定路径。服务检查会话归属、摘要、范围、基础版本和完整文稿。成功后清理该临时草稿，相同请求可取回已有回执。校验失败时保留草稿供修正。无法使用本地目录时请直接传编辑数组。旧客户端看不到新参数时刷新该 MCP 的工具目录。

时间线动作举例：

```json
{"target":"lab","effect":"component","trigger":"click","action":"play","duration":0,"delay":0}
```

自定义路径以 `effect: "custom-path"` 和 `path: "M 0 0 C .1 -.2 .2 -.2 .3 0"` 表达，坐标按页面宽、高取比例。支持相对或绝对的 M、L、C、Q、Z 命令。可为具名路径指定独立的轨迹。文本入场和退场可设 `unit` 为 `object`、`paragraph`、`word` 或 `char`。位图文字逐词重排仅能使用对象文字和统一字体。媒体操作的书签秒数保存在 `bookmark`。跨页可为对应元素指定相同且唯一的 `morphKey`，帮助对象平滑切换。
