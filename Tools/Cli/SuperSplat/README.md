# SuperSplat（3D Gaussian Splat 编辑器 + WebMCP 桥接 MCP）

[SuperSplat](https://github.com/playcanvas/supersplat) 是 PlayCanvas 开源的 **3D Gaussian Splat 编辑器**（MIT）：在浏览器里检查、选择、裁剪、清理漂浮物、分层、变换、调色、相机关键帧与导入/导出。

SuperSplat 自身通过浏览器原生 **WebMCP API** 暴露 32 个编辑工具（没有独立 server / 监听端口 / MCP bridge）。本目录补上仓库侧的 **stdio MCP 桥接服务器** `supersplat_mcp.mjs`：用本地构建的 SuperSplat + 隔离 Chrome 启动编辑器，再通过 CDP 把页面里的 WebMCP 工具转发成标准 MCP 工具，供 pi / Claude / Codex 等客户端调用；另附两个本地便利工具（本地文件导入、指定目录导出）。

> 定位：实拍 / 扫描得到的 3DGS 场景编辑、裁剪、清理、压缩导出用 SuperSplat；硬表面建模用 Blender / [Sculta](../Sculta/README.md)；像素素材用 [PixelSearch](../PixelSearch/README.md)；概念图 / 抠图 / 混元 3D 2.1 图生 3D 模型用 [ComfyUI](../ComfyUI/README.md)。
>
> 跨工程完整流程（参考图 → `create_from_generator` / `import_local_file` 导入 3DGS → 检查清理裁剪 → `export_scene_to` 导出到游戏 → 记录 `docs/ASSETS.md`）见 [Tools/README.md](../../README.md)「高斯泼溅（SuperSplat）工作流」。

## 来源与版本

| 项 | 值 |
|----|----|
| 上游 | <https://github.com/playcanvas/supersplat> |
| 版本 / 提交 | `v3.10.2` / `ad944eb8aca6eb0eff8c8e9f0e1848b269761b13`（2026-12-04） |
| 本机安装位置 | `%USERPROFILE%\tools\supersplat`（源码 + `dist/` 构建产物；**不复制进本仓库**） |
| 本目录 | `supersplat_mcp.mjs`（零第三方依赖，用 Node ≥ 22 内置 `http` / `WebSocket` / `fetch`）、`package.json`、README |
| 浏览器要求 | Chrome 支持 WebGPU + WebMCP 实验特性（本机 Chrome 159 已验证）；桥接以 `--enable-blink-features=WebMCP,WebMCPTesting` 启动隔离 profile |
| 同步方向 | 上游 GitHub → 本机 `~/tools/supersplat`（`git pull` + `npm install` + `npm run build`）；本仓库包装器随仓库维护 |
| 许可 | SuperSplat 代码 MIT |

### 安装 / 构建（本机已完成）

```powershell
# 源码与构建（约 480 个 npm 包，构建产物在 dist/）
git clone --depth 1 --branch v3.10.2 https://github.com/playcanvas/supersplat.git "$env:USERPROFILE\tools\supersplat"
cd "$env:USERPROFILE\tools\supersplat"
npm install
npm run build

# 本地手动打开编辑器（浏览器直接访问 http://localhost:3000；可选）
npm run serve
# 让 Chrome 带 WebMCP 实验特性打开（手工会话与 MCP 桥接会话互相独立）：
& "C:\Program Files\Google\Chrome\Application\chrome.exe" --user-data-dir="$env:TEMP\supersplat-manual-profile" `
  --enable-blink-features=WebMCP,WebMCPTesting --no-first-run "http://localhost:3000/"

# 自检本仓库桥接服务器语法
cd Tools/Cli/SuperSplat
npm run typecheck
```

官方在线版：<https://superspl.at/editor>（不装本地也可用浏览器打开，但本仓库 MCP 桥接默认连接本机 `dist/`）。

## MCP 配置与启动

仓库根 [`.mcp.json`](../../../.mcp.json) 已注册 `supersplat` MCP：

```json
{
  "mcpServers": {
    "supersplat": {
      "type": "stdio",
      "command": "node",
      "args": ["D:\\QuickGameStudio\\Tools\\Cli\\SuperSplat\\supersplat_mcp.mjs"],
      "env": {
        "SUPERSPLAT_APP_DIR": "C:\\Users\\chengmin\\tools\\supersplat",
        "SUPERSPLAT_DOWNLOAD_DIR": "C:\\Users\\chengmin\\Downloads\\SuperSplat"
      },
      "description": "SuperSplat 3D Gaussian Splat 编辑器 MCP：场景检查 / 选择裁剪 / 清理 / 分层 / 变换 / 调色 / 相机时间线 / 导入导出"
    }
  }
}
```

- 手动运行：`cd Tools/Cli/SuperSplat && npm run mcp`（等价于 `node supersplat_mcp.mjs`，stdio 协议，日志走 stderr）。
- 桥接服务器启动后按需拉起本地静态服务器（随机端口）与隔离 Chrome profile，等 `window.editor` 与 WebMCP 就绪后响应 `tools/list` / `tools/call`；客户端退出时自动关闭 Chrome 并清理临时 profile。
- 环境变量：`SUPERSPLAT_APP_DIR`（SuperSplat 源码目录，默认 `~/tools/supersplat`，需存在 `dist/index.html`）、`SUPERSPLAT_DOWNLOAD_DIR`（默认导出目录，默认 `~/Downloads/SuperSplat`）、`CHROME_PATH`（Chrome 可执行文件，缺省自动探测）、`SUPERSPLAT_HEADLESS=1`（可选无头模式，WebGPU/WebMCP 兼容性视版本而定）。

## MCP 工具

### 内置 WebMCP 转发工具（32 个，名称与原契约一致）
来自 SuperSplat `docs/webmcp.md`，操作当前编辑器会话里的场景、选区、图层与撤销历史：

| 分类 | 工具 |
|------|------|
| 检查 | `get_scene`、`get_layer`、`get_histogram` |
| 选择 | `set_selection`、`select_region`、`select_rectangle`、`select_property` |
| 编辑 | `delete_selection`、`hide_selection`、`restore_splats`、`duplicate_selection`、`separate_selection`、`update_layer`、`transform`、`apply_color`、`reset_color`、`undo`、`redo` |
| 相机 / 渲染 | `set_camera`、`focus_camera`、`pick_points`、`render_view`、`set_view` |
| 时间线 / 相机关键帧 | `get_timeline`、`set_timeline`、`set_keyframes`、`move_keyframe`、`delete_keyframes` |
| 导入 / 生成 / 导出 | `import_url`、`create_from_generator`、`instance_layer`、`export_scene` |

编辑约定要点（完整契约见本机 `~/tools/supersplat/docs/webmcp.md`）：
- 先 `get_scene` 拿数值型 `layer` ID；名称只是标签，不能当 ID 用；编辑必须显式传 `scope: "selection"` 或 `"layer"`。
- 裁剪：`select_region`/`select_property` 传 `preview: true` 预检数量与包围盒，再 `preview: false` + `delete_selection`（`outside: true` 即删除要裁掉的区域外部分）。
- `render_view` 返回 JSON 文本里的 `image` 会被本桥拆成 MCP `image` 内容块（base64 不进文本摘要），可直接给模型看图检查。
- `export_scene` 只请求浏览器下载，实际保存目录受 `Browser.setDownloadBehavior` 控制；需要指定目标工程目录时用下面的 `export_scene_to`。

### 仓库自定义便利工具（2 个）

| 工具 | 参数 | 作用 |
|------|------|------|
| `import_local_file` | `path`（必填）、`filename?`、`lod?` | 把本地 `.ply/.spz/.sog/.splat/.ksplat/.compressed.ply` 等文件登记为本地 127.0.0.1 临时只读 URL，再调用 WebMCP `import_url` 导入（不上传外网，导入结束即撤销路由） |
| `export_scene_to` | `format`、`filename`、`scope`、`outDir`（均必填）+ `layer?`、`shBands?`、`sogIterations?`、`spzVersion?` | 先把 Chrome 下载目录切到 `outDir`，调用 WebMCP `export_scene`，等待下载落盘后返回实际 `downloadPath`；结束时恢复默认下载目录。支持 `ply` / `compressed-ply` / `splat` / `sog` / `spz` / `viewer-html` / `viewer-zip` |

## 使用示例（MCP 工具调用思路）

1. `get_scene` 查看当前场景（`totalLayers` / 图层列表 / 相机 / `viewport.viewToken` / 时间线摘要）。
2. `import_local_file({ "path": "GamePrograms/<工程>/assets/splats/scene.ply" })` 导入本地高斯场景（返回 `createdLayer`）。
3. 清理漂浮物：`get_histogram({ "property": "opacity" })` 看分布 → `select_property` 预检/选中低透明度 → `delete_selection`。
4. 裁剪：`select_region({ "layer": <id>, "shape": "box", "center": [0,0,0], "size": [4,3,4], "outside": true, "preview": true })` 预检后再 `preview: false` + `delete_selection`。
5. 看图检查：`render_view({ "mode": "color", "format": "png", "width": 768 })`，桥接会返回 MCP image 内容块 + 相机参数。
6. 导出到目标工程：`export_scene_to({ "format": "sog", "filename": "scene.sog", "scope": "visible_layers", "outDir": "GamePrograms/<工程>/public/splats" })`。
7. 错误处理：WebMCP 失败返回 `{ ok: false, error: { code, message } }`（如 `layer_not_found` / `stale_view` / `empty_selection` / `invalid_input`），MCP 侧标记 `isError: true`；`stale_view` 时重新 `get_scene` 拿新 `viewToken`。

## 输入 / 输出与副作用

| 项 | 内容 |
|----|------|
| 输入 | MCP 工具参数（会话图层 ID、选区形状、变换 / 颜色 / 相机 / 时间线参数、本地文件路径或输出目录） |
| 输出 | MCP `tools/call` 结果：WebMCP 的 JSON（`ok` + 计数 / 图层状态等），`render_view` 附带 image 内容块；`export_scene_to` 返回 `downloadPath` |
| 副作用 | 启动本地静态 HTTP 服务器 + 隔离 Chrome（仅 127.0.0.1）；修改隔离浏览器中的编辑器会话；导出时把文件下载到 `outDir`；`import_local_file` 仅在内存中登记临时文件路由；退出时清理临时 profile |

## 示例：程序化高斯角色生成器

[`examples/gufeng_character.mjs`](./examples/gufeng_character.mjs) 是一个可直接交给 SuperSplat WebMCP `create_from_generator` 的
splat-transform 生成器模块（导出 `class Generator`）：按古风短装女修三视图程序化生成约 1.7 万个高斯点，包含白抹胸、墨青短裤、
青色腰绳 / 玉佩、半透明水袖飘带、白短靴与黑长发高髻玉饰，坐标系 Y 向上、正面朝 +Z、脚底 y=0。

```text
# 调用 MCP 工具 create_from_generator，source 传入该文件全文（示例路径）；
# 生成后用 focus_camera / render_view 检查，用 export_scene_to 导出 .ply / .spz / .sog 到目标工程
MCP tool: create_from_generator({ "source": "<examples/gufeng_character.mjs 文件内容>", "name": "古风短装女修 · 高斯角色" })
```

示例产物已落在 `GamePrograms/yujian-arena/public/splats/gufeng-girl/`（`.ply` / `.spz` / `.sog`），
三视图预览在 `GamePrograms/yujian-arena/docs/concept/splat-gufeng-girl-*.png`。

## 限制

- SuperSplat 的 WebMCP 是**实验性浏览器 API**：需要 Chrome 支持 WebGPU 与 WebMCP 实验标志；桥接服务器会以 `--enable-blink-features=WebMCP,WebMCPTesting` 启动隔离 Chrome（本机 Chrome 159 实测可用）。
- 桥接服务器启动的 Chrome 是**隔离 profile 会话**，与你自己手动打开的 SuperSplat 页面不共享场景；交互式手工编辑请自行用 `npm run serve` + 带 WebMCP 标志的 Chrome 打开。
- `import_url` / `import_local_file` 需要浏览器能访问源 URL；本地文件走桥接服务器的 127.0.0.1 临时通道，单次导入完成后即失效。
- 默认导出下载到 `~/Downloads/SuperSplat`（可用 `SUPERSPLAT_DOWNLOAD_DIR` 改）；建议用 `export_scene_to` 显式写回目标游戏工程目录，避免资产落在下载目录。
- 首次启动需要等待 Chrome + SuperSplat 初始化与 WebGPU 就绪（通常数秒）；`render_view` 等 GPU 操作在后台标签页可能超时（桥接已启用焦点模拟，仍受机器 GPU 能力影响）。
- 仅用于高斯泼溅场景编辑与格式转换；不提供传统多边形建模 / 骨骼动画能力。
