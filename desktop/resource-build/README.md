# 可页组件资源的维护

日常使用不需要安装开发工具。Agent 通过 `studio_catalog(section="resources")` 选择需要的资源。主页和编辑器的设置只供查阅，六项效果都能单独试用。

## 生成载荷

从这个目录运行。将锁文件和依赖描述复制到一个空的开发目录，下面用 `$vendor` 代表该目录的绝对路径。构建只访问锁定的包，更新依赖时请核对各上游包和许可。使用支持 ES2020 的 Node.js，当前验证环境为 Node 26。

```powershell
Copy-Item -LiteralPath './package.json','./package-lock.json' -Destination $vendor
npm ci --prefix $vendor --ignore-scripts --no-audit --no-fund
node ./build.cjs $vendor
node ./plane.cjs $vendor
```

`build.cjs` 输出清单、带许可文本的 gzip 资源、第三方声明和单文件使用的解压代码。可用第二个参数指定独立的输出目录并对比哈希。`plane.cjs` 用几何体生成设置预览的螺旋桨飞机，第二个参数可指定输出 GLB 的路径。

## 更新预览

设置 `KEYE_BROWSER_TOOLS` 指向开发环境的 `playwright-core` 模块，使用可提供 WebGL 2 的 Edge，执行 `python -B -X utf8 ./covers.py`。生成器使用软件的预览数据和沙箱在断网模式下截取六幅封面。所有场景均成功后才更新图片。封面用于列表和不支持交互的设备，打开单项时使用实际组件。

新增资源时同步核对 `component_resources.py` 中的 Agent 用法和预览、`ui/resource-previews` 对应示例、桌面构建检查、插件清单和浏览器回归。旧版本仍有文稿使用时保留原有版本的锁定记录，版本号不变时不可更换脚本字节。升级需同时核验历史文稿的导入、自动补齐、独立放映和再导出。
