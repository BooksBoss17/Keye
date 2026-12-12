# 可页图标

主图标 `primary.svg` 用于 Windows 应用、安装程序、关于页和标签页。副图标 `secondary.svg` 用于 HTMLPPT 文件和应用内的品牌标识。小尺寸稿位于 `small/`，分别覆盖 16–24 和 32–48 像素。更大尺寸采用标准稿。

桌面端和安装包直接使用已导出的资源。仅修改图标时需要 Inkscape、Node.js 与 sharp。当前可复现的环境使用 Inkscape 1.4.4、Node.js 26 和 sharp 0.34.5。在本目录执行以下命令。也可通过 `--inkscape` 指定程序的完整路径，或通过 `NODE_PATH` 复用独立的 sharp 环境。

```powershell
npm install --no-save --no-package-lock sharp@0.34.5
python -B -X utf8 build_icons.py --check
```

编辑 SVG 后，移除 `--check` 可重新导出。脚本渲染六份矢量原稿，按像素覆盖面积缩小，组装应用和文件图标的十个尺寸，并同步界面、安装向导、站点图标与两份站点示例。站点编辑器截图需要从新版本实际截取。知识库插件的导出图标按其独立发布清单更新。
