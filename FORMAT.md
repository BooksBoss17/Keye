# classpage/1

`.htmlppt` 与 `.html` 共用同一种 UTF-8 单文件 HTML 结构。安装版可关联 `.htmlppt`，浏览器离线放映可使用 `.html` 后缀。

HTML 以 application/json 脚本 classpage-data 保存 deck 和 assets。标题、原始文本、演讲备注和主序列在此处可直接提取。编辑器只解析该数据，导入现有 HTML 时不会运行其中的脚本。已发布的静态幻灯片可通过对应图片目录迁移。

## 页面与对象

普通单文件 HTML 导入后，页面的可选 `webPage` 字段保存原网页 UTF-8 资源的 SHA-256。资源随幻灯片内嵌，类型为 `application/octet-stream`。网页在编辑器和放映中使用隔离的独立视口，根据可用画布尺寸排版。页面的 `elements` 与 `order` 仍可容纳后来添加的对象或笔迹。

可页编辑器在公式对象中保存 Office Math XML 字段 `omml`，并保留 `text` 供编辑和兼容读取。分式在 OMML 中以 `m:f`、`m:num` 和 `m:den` 表示。旧文稿中的文本或 MathML 公式在读取时转换，再次保存或导出时携带 OMML。基本形状可以带有 `shape` 预设名，同时保留其基础对象类型和原有位置、大小、颜色等字段。

放映笔迹作为独立的 `ink` 对象保存在页面的 elements 和 order 中。通用位置、宽高、旋转、color 与 size 描述其版式和画笔外观。ink.view 记录采样坐标中的原始边界，ink.points 保存平滑曲线的点，ink.masks 保存局部擦除的轨迹、直径及其到采样坐标的仿射变换。重新编辑和缩放保留采样及擦除信息。

## 文稿黑板

文稿可选字段 `boards` 是按显示次序排列的黑板数组。缺省时没有已保存的黑板。每块黑板使用自己的 `width`、`height` 记录书写时的逻辑尺寸，白色底面上的 `elements` 和 `order` 只包含笔迹。没有单独尺寸的旧数据按幻灯片尺寸显示。黑板不计入幻灯片页数或动画步骤。

保存时，黑板、笔迹和原幻灯片写入同一个 HTMLPPT。已关联的 HTMLPPT 继续写回原文件。首次从 PPT、PPTX 或 HTML 创建合并文稿时，保留原件，优先在同目录生成 HTMLPPT。若有同名文件则使用未占用的编号。仅在本机库中的文稿保存到库内的 documents 目录，可以在主页右击文稿定位。独立浏览器放映通过下载合并后的 HTMLPPT 保存黑板。

## 幻灯片结构

文稿用 width、height 表示同一个逻辑画布上的单位。slides 是稳定页 ID 到页面的映射；order 表示页序。每页同样具有 elements 映射和 order，数组从底层到顶层。reference 是 WPS 全页 PNG 的 SHA256，backdrop 是独立背景。对象的 x、y、w、h 为编辑画布中的包围框，rotation 为顺时针角度。对象可以包含 asset、poster、Unicode 文本、字号及样式。导入对象的 original 记录初始样式，用于判断是否沿用原生外观。资源通过内容哈希去重。表格的换行分行，Tab 分列；图表使用名称与数值两列。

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

Agent 创作的公式以 Office Math XML 为源。原生对象使用 `type: "formula"` 与 `omml` 字段；分式使用 `m:f`、`m:num`、`m:den`，根元素声明 `xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"`。可从 `studio_catalog(section="authoring")` 返回的 `formulaExample` 复制完整对象。组件中用 `<script type="application/omml+xml">…</script>` 内嵌同样的 XML；代码也可调用 `container.replaceChildren(window.studioFormula(xml))`。网页显示层从 OMML 生成 MathML，以浏览器原生数学排版显示分子、分母。

创作指引适用于客户端发起的任务，沿用现行 HTMLPPT 文件格式。新建文稿返回 `authoring.canvas`、创作指引及结构示例。`studio_inspect` 返回实际画布尺寸。编辑器留言的 `context.scope` 缺省为 `page`，`scene` 使用同样的页面边界，`deck` 允许按文稿内路径安排多页。自适应使用 `scope=deck` 并附带 `adaptive=true`，按要求选择最小修改范围。`context.selection` 是发送时在 `context.slide` 选中的图层 ID 列表，关闭附带选中图层后为空。绑定会话通过 `studio_session_receive` 读取冻结的范围、画布和选区，再通过原留言回执提交修改。

用 `studio_catalog` 查询新幻灯片可选的动画效果 ID，编辑器与 Agent 共用这份清单。导入的既有效果 ID、轨迹、触发与计时继续按原记录回放。单文件 HTML 的播放目录仅随文稿收录实际使用的效果与切换。参数 `section` 支持 `effects`、`transitions`、`templates`。查询模板时增加 `name` 可取得源码、默认参数、封面资源 ID 和动作名称。在当前工作区创建对象时，补齐位置、宽高及通用样式字段，并将对象 ID 加入页面的 `order`。参数或源码修改沿用 `studio_edit` 的版本与字段冲突检查。

互动对象的 `type` 为 `component`，`html` 为自包含 HTML 字符串。可使用 SVG、Canvas、WebGL 和内嵌 JavaScript。`parameters` 保存数字、布尔值或文本，`actions` 保存组件实现的动作名。编辑态可选用 `poster` 指向本工作区已有图片素材。放映实例使用独立来源的沙箱 iframe，初始参数位于 `window.studioParams`。组件通过监听 `message` 处理 `event.source === parent`、`event.data.type === "studio-action"` 的消息，动作名在 `event.data.action`。同页前进保留实例，回退重建实例并重放此前的控制动作，离页释放实例。播放和快照时会运行组件代码，适合用户或协作 Agent 创建的自包含交互组件。

时间线动作举例：

```json
{"target":"lab","effect":"component","trigger":"click","action":"play","duration":0,"delay":0}
```

自定义路径以 `effect: "custom-path"` 和 `path: "M 0 0 C .1 -.2 .2 -.2 .3 0"` 表达，坐标按页面宽、高取比例。支持相对或绝对的 M、L、C、Q、Z 命令。可为具名路径指定独立的轨迹。文本入场和退场可设 `unit` 为 `object`、`paragraph`、`word` 或 `char`。位图文字逐词重排仅能使用对象文字和统一字体。媒体操作的书签秒数保存在 `bookmark`。跨页可为对应元素指定相同且唯一的 `morphKey`，帮助对象平滑切换。
