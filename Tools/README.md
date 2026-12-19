# Tools

QuickGameStudio 的**游戏制作工具集**。放"服务于小游戏快速开发"的工程与脚本，不放游戏本身。

游戏工程在 [`../GamePrograms/`](../GamePrograms/)；框架定位与槽位契约见 [根 README](../README.md)。

## 目录划分

按**形态**划分（形态决定怎么构建、怎么运行），用途不参与分类——用途写在下面的索引表里。

| 目录 | 放什么 | 构建 / 启动 |
|------|--------|-------------|
| `Apps/` | 本地 Web 工作台（vite 前端 + node:http 本地服务，浏览器里开） | `npm install` + `npm run dev` |
| `Editor/` | 引擎内扩展（Unity Editor 工作台、UPM 包、编辑器插件） | 用引擎打开工程后编译 |
| `Cli/` | 命令行生成 / 体检 / 打包 / 运行辅助脚本 | `node x.mjs` / `python x.py` |
| `Shared/` | 工具之间共享的代码（仅在出现第二份重复实现时才建） | 被上述三者引用 |

> `Editor/`、`Shared/` 目前为空，**不预建空目录**：第一个工具落地时再创建，避免被当成杂物区。
> 工具自带的模板 / 脚手架资源放在**工具自己的目录**里（例：`Cli/GameGen/templates/game-2d/`），不为模板单开槽位，也不放进 `GamePrograms/`。

## 工具索引

> 本区段由 [`gf.mjs`](./gf.mjs) 根据 [`manifest.json`](./manifest.json) 生成，**请勿手改**。
> 改完 manifest 后运行 `node Tools/gf.mjs docs`；`node Tools/gf.mjs docs --check` 可校验它是否为最新。

<!-- gf:index:begin 由 Tools/gf.mjs 生成，勿手改 -->

| 工具 | 形态 | 用途 | 专用 / 通用 | 启动命令 | 状态 |
|------|------|------|-------------|----------|------|
| [AssetStudio](./Apps/AssetStudio/) | Apps | 角色 / 武器元数据编辑、GLB 导入与 Three.js 预览 | 通用 | `cd Tools/Apps/AssetStudio && npm run dev`（或双击 `start-dev.cmd`） | 原型 |
| [ConfigStudio](./Apps/ConfigStudio/) | Apps | 通用配置工作台（当前承载持久世界规则：地图 / 角色 / 魔魂 / 炼丹房）+ Three.js 预览 | 通用 | `cd Tools/Apps/ConfigStudio && npm run dev`（或双击 `start-dev.cmd`） | 原型 |
| [EditorStudio](./Apps/EditorStudio/) | Apps | 编辑器工作台：自动发现 Tools/Apps 下的编辑器工程，下拉切换 + 桌面尺寸预览 + 一键启停它们的 dev server | 通用 | `cd Tools/Apps/EditorStudio && npm run dev`（或双击 `start-dev.cmd`） | 原型 |
| [PlayStudio](./Apps/PlayStudio/) | Apps | 试玩台：按设备预设的逻辑分辨率试玩游戏工程（等比缩放 + 安全区参考线）；同源代理加载嵌套 iframe（根路径转发游戏、/__playstudio/ 为自身），可直接抓 canvas 录屏下载 WebM | 通用 | `cd Tools/Apps/PlayStudio && npm run dev`（或双击 `start-dev.cmd`） | 原型 |
| [QuickStudioHub](./Apps/QuickStudioHub/) | Apps | 仓库装配工作台：三槽位总览、注册表漂移检测、索引表校验与派生 | 通用 | `cd Tools/Apps/QuickStudioHub && npm run dev`（或双击 `start-dev.cmd`） | 原型 |
| [StoryStudio](./Apps/StoryStudio/) | Apps | 剧本工作台（游戏栈实现）：节点树 / 节点表单 / 校验 + 实时试玩，读写 xiuxian-story 的 public/data/story.json，校验与试玩直接复用游戏内核 | 专用 · xiuxian-story | `cd Tools/Apps/StoryStudio && npm run dev`（或双击 `start-dev.cmd`） | 原型 |
| [StudioLauncher](./Apps/StudioLauncher/) | Apps | 启动器：本地游戏（GamePrograms/manifest.json）与本地编辑器（Tools/Apps）卡片列表，一键启动/停止（子进程独立存活）、打开与跳转 EditorStudio/PlayStudio；模板商城拉远程索引、把成品工程整包 zip 安装成新工程 | 通用 | `cd Tools/Apps/StudioLauncher && npm run dev`（或双击 `start-dev.cmd`） | 原型 |
| [TuningEditor](./Apps/TuningEditor/) | Apps | 数值工作台（游戏栈实现）：22 个参数摆成 3D 卡片板，点选拖动调值，写回工程的 data/tuning.json | 专用 · xiuxian-dungeon | `cd Tools/Apps/TuningEditor && npm run dev`（或双击 `start-dev.cmd`） | 原型 |
| [ComfyUI](./Cli/ComfyUI/) | Cli | 本地 ComfyUI 生图 / 抠图 / 3D 模型：MOSS-Image 文生图（gen_image.mjs 默认引擎，另支持 --engine sd）、Qwen-Image 2.1 纯文生图（--engine qwen，方图）与透明底抠图（gen_cutout.mjs）；混元 3D 2.1 参考图 → 白模 → 多视图 PBR 贴图 GLB（gen_model.mjs，可 --no-paint 只出白模）；--preset turnaround 低模三视图 / front-view 混元 3D 单主体正面全身参考图 / tile-texture 无缝地表贴图 / prop-texture 俯视场景表面贴图 / pixel-item / pixel-character 像素底图预设（像素预设默认 Qwen 2.1 文生图，可 --engine moss / sd 覆盖，自动写 .prompt.txt 记录），调用 127.0.0.1:8188 HTTP API 并落盘到目标工程；提供 comfyui stdio MCP 服务器（状态 / 模型 / 生成 / 抠图 / 3D 模型 / 队列 / 节点 / 中断） | 通用 | `cd Tools/Cli/ComfyUI && node gen_image.mjs --prompt "pixel art sword icon" --out <目标工程>/assets/generated/sword.png` | 可用 |
| [Dust3D](./Cli/Dust3D/) | Cli | Dust3D 低模建模工具链：桌面版 v1.1.6（~/tools/dust3d，MIT）低模 / 自动绑骨 / 程序化动画 GUI + 批量导出包装器 gen_dust3d_asset.mjs（.ds3 或 snapshot XML → GLB / FBX / OBJ）；Web MCP（dust3d-web-mcp@0.1.2）通过浏览器 Dust3D Web Agent 标签页提供 18 个建模 / 检查 / 绑骨动画 / 导出工具 | 通用 | `cd Tools/Cli/Dust3D && node gen_dust3d_asset.mjs --input <源模型.ds3> --out <目标模型>.glb` | 可用 |
| [GameGen](./Cli/GameGen/) | Cli | 小游戏工程生成器：把 templates 下的五层骨架（2D / 3D）铺成 GamePrograms 下的可跑工程 | 通用 | `cd Tools/Cli/GameGen && node gen_game.mjs --name my-game` | 可用 |
| [PixelSearch](./Cli/PixelSearch/) | Cli | 本地像素图检索：用中文 / 英文从 140 万张 CC0 16×16 像素图（Pixel Art Atlas 1.4M）按语义搜图，导出放大 PNG、整套道具图或拼图（gen_pixel_assets.mjs 包装本机 ~/.agents/skills/pixel-search-zh skill，零依赖 Node ≥ 22.6，强制显式 --out）；附像素素材 / Aseprite 图集静态体检 pixel_check.mjs（尺寸 / 颜色数 / 透明底 / 帧越界） | 通用 | `cd Tools/Cli/PixelSearch && node gen_pixel_assets.mjs kit "剑,盾牌,血瓶" --each 4 --out <目标工程>/assets/pixel-kit` | 可用 |
| [Sculta](./Cli/Sculta/) | Cli | Sculta 参数化 B-rep 硬表面建模：.sculta 脚本 → GLB / STEP / 3MF / STL / OBJ 与预览 PNG / 蓝图 SVG（gen_glb.mjs 包装 sculta-3d@0.4.6），并提供 sculta-mcp stdio MCP 服务（eval / inspect / tx / export） | 通用 | `cd Tools/Cli/Sculta && node gen_glb.mjs --script examples/example_hard_surface.sculta --out <目标工程>/public/models/part.glb --scene` | 可用 |
| [SuperSplat](./Cli/SuperSplat/) | Cli | SuperSplat 3D Gaussian Splat 编辑器 MCP 桥接：把本地构建的 SuperSplat（v3.10.2）+ 隔离 Chrome 的原生 WebMCP 32 个工具（场景检查 / 选择裁剪 / 清理 / 分层 / 变换 / 调色 / 相机时间线 / 导入导出）转发为 stdio MCP，附本地文件导入与指定目录导出工具，以及程序化高斯角色生成器示例（古风短装女修约 1.7 万高斯） | 通用 | `cd Tools/Cli/SuperSplat && node supersplat_mcp.mjs` | 可用 |

<!-- gf:index:end -->

## 美术软件与 MCP（外部工具）

这些是**桌面美术软件 / 外部 Skill + 配套 MCP 服务器**，外部软件本体不是仓库内工程，因此**不进上面的 manifest 索引**
（`gf.mjs` 会校验 `path` 真实存在，外部软件没有仓内路径）；仓库内的封装入口（[`Cli/Sculta`](./Cli/Sculta/README.md)、[`Cli/ComfyUI`](./Cli/ComfyUI/README.md)、[`Cli/PixelSearch`](./Cli/PixelSearch/README.md)、[`Cli/SuperSplat`](./Cli/SuperSplat/README.md)、[`Cli/Dust3D`](./Cli/Dust3D/README.md)）已登记在索引表里。
桌面软件的 MCP 由使用者在自己的 MCP 客户端中配置；仓库根 [`.mcp.json`](../.mcp.json) 注册了仓库内封装的 **Sculta MCP**、**ComfyUI MCP** 与 **SuperSplat MCP**，以及 Dust3D Web 的 **dust3d MCP**（见下）。

| 软件 | 用途 | 安装位置 | MCP 名 | 备注 |
|------|------|----------|--------|------|
| **Aseprite** | 像素画：图标 / 立绘 / 逐帧动画 / 图集 | `C:\Program Files\Aseprite\Aseprite.exe` | `aseprite` | 116 个工具；导出 PNG / spritesheet + JSON |
| **Blender 5.2** | 3D 建模与 GLB 导出（建筑 / 角色 / 场景） | `C:\Program Files\Blender Foundation\Blender 5.2` | `blender` | 需要 Blender 开着并启用 addon，端口 9877 |
| **Krita 6.0.5** | 手绘 / 厚涂 / 背景插画（非像素） | `%LOCALAPPDATA%\Programs\Krita\bin\krita.exe` | `krita` | 配 **KritaPilot**（`pip install kritapilot`，98 个工具）；插件在 `%APPDATA%\krita\pykrita\kritapilot_plugin`，桥接端口 5679，工作目录 `~/KritaMCP` |
| **ComfyUI 0.49.0** | 本地生图 / 抠图 / 3D 模型生成：MOSS 文生图（默认）、Qwen-Image 2.1 透明底抠图、SD checkpoint 文生图、混元 3D 2.1 参考图 → 白模 → PBR 贴图 GLB | `D:\Program\ComfyUI_windows_portable`（`run_nvidia_gpu.bat`，HTTP API `127.0.0.1:8188`） | `comfyui` | 仓库内封装 [`Cli/ComfyUI`](./Cli/ComfyUI/README.md)（零依赖 CLI + stdio MCP：`gen_image.mjs` / `gen_cutout.mjs` / `gen_model.mjs`）；模型与参数见该目录 README |
| **Pixel Search（pixel-search-zh）** | 本地像素图检索：中文 / 英文语义搜索 140 万张 CC0 16×16 像素图，导出放大 PNG / 道具 kit / 拼图 | `%USERPROFILE%\.agents\skills\pixel-search-zh`（skill，数据约 188MB，Node ≥ 22.6） | `—（Skill）` | 仓库内包装器 [`Cli/PixelSearch`](./Cli/PixelSearch/README.md)（`gen_pixel_assets.mjs` 强制显式 `--out`）；适合道具 / 小图标 / 小怪 / 地图块，不适合大立绘 |
| **SuperSplat 3.10.2** | 3D Gaussian Splat 编辑：检查 / 选择裁剪 / 清理漂浮物 / 分层 / 变换 / 调色 / 相机时间线 / 格式导入导出（ply / spz / sog / splat / html）+ 程序化高斯角色生成器示例 | `%USERPROFILE%\tools\supersplat`（源码 + `dist/`，MIT；Chrome 需 WebGPU + WebMCP 实验特性） | `supersplat` | 仓库内封装 [`Cli/SuperSplat`](./Cli/SuperSplat/README.md)：stdio 桥接原生 WebMCP 32 工具 + `import_local_file` / `export_scene_to` 两个本地工具 + `examples/gufeng_character.mjs` |
| **Dust3D 1.1.6** | 低模建模：节点链扫掠 / 缝合壳体 / 硬表面 + 内置 UV、绑骨与程序化动画，导出 GLB / FBX / OBJ | `%USERPROFILE%\tools\dust3d`（`dust3d.exe` + Qt5 DLLs，MIT；v1.1.6 便携包） | `dust3d`（npm `dust3d-web-mcp@0.1.2`） | 仓库内封装 [`Cli/Dust3D`](./Cli/Dust3D/README.md)（批量导出包装器 `gen_dust3d_asset.mjs`）；Web MCP 需浏览器 Dust3D Web 标签页（`https://dust3d.tarwin.art`，右上角 Agent） |

### Sculta（硬表面建模 CLI + MCP）

[Sculta](https://github.com/wrong-nebula/sculta) 以 npm 包 `sculta-3d`（纯 Rust / WASM，无需桌面软件）提供；仓库内封装在
[`Cli/Sculta/`](./Cli/Sculta/README.md)，参数化 B-rep 硬表面建模（尺寸精确的设施 / 零件 / 机关 / 建筑部件）走这里，**不适合有机形**
（角色 / 怪物 / 植物用 Blender，手绘插画用 Krita，像素画用 Aseprite）。

```powershell
cd Tools/Cli/Sculta
npm install                 # 安装本地依赖 sculta-3d（~0.8 MB WASM）
npm run version             # sculta 0.4.6 (WASM)
npm run spec                # Sculta-Pipe 语法速查

# 回到仓库根执行：目标路径用参数显式传入，不数相对目录层级
node Tools/Cli/Sculta/gen_glb.mjs --script Tools/Cli/Sculta/examples/example_hard_surface.sculta `
  --out GamePrograms/<工程>/public/models/part.glb `
  --render GamePrograms/<工程>/public/models/part.png `
  --scene --critique

# MCP 服务器（stdio）
npm run mcp                 # 等价于 sculta-mcp（本地依赖）；或 npx -y -p sculta-3d sculta-mcp
```

- 仓库根 [`.mcp.json`](../.mcp.json) 注册了 `sculta` MCP（`npx -y -p sculta-3d sculta-mcp`），支持
  `eval / inspect / tx / export` 4 个工具，可融合建模 + 导出 + 预览。
- CLI 包装器见 [`Cli/Sculta/gen_glb.mjs`](./Cli/Sculta/gen_glb.mjs)：`--script` 输入 `.sculta` 脚本，`--out` 输出
  GLB/STEP/3MF/STL/OBJ，`--render` / `--draw` 输出预览 PNG / 蓝图 SVG，`--scene` 导出全部命名部件；完整参数见工具 README。

### ComfyUI（本地生图 / 抠图 / 3D 模型生成 CLI + MCP + HTTP API）

本地 ComfyUI 便携版位于 `D:\Program\ComfyUI_windows_portable`（ComfyUI 0.49.0，监听 `127.0.0.1:8188`），
仓库内封装在 [`Cli/ComfyUI/`](./Cli/ComfyUI/README.md)：零依赖 Node CLI `gen_image.mjs`（MOSS 生图默认 / SD checkpoint / Qwen 2.1 纯文生图 可选）、
`gen_cutout.mjs`（Qwen-Image 2.1 透明底抠图）、`gen_model.mjs`（混元 3D 2.1 参考图 → 白模 → PBR 贴图 GLB）+ stdio MCP 服务器 `comfyui_mcp.mjs`；完整参数、模型清单与 API 细节见该目录 README。

```powershell
# 1. 先启动 ComfyUI：双击 D:\Program\ComfyUI_windows_portable\run_nvidia_gpu.bat
# 2. MOSS 文生图（默认引擎，1024x1024 / cfg 2.5 / er_sde；在仓库根执行，产物写回目标工程）
node Tools/Cli/ComfyUI/gen_image.mjs --prompt "pixel art sword icon, steel blade, gold hilt" `
  --width 768 --height 768 --seed 42 `
  --out GamePrograms/<工程>/assets/generated/sword.png

# 3. Qwen 抠图（去背景输出透明底 RGBA PNG）
node Tools/Cli/ComfyUI/gen_cutout.mjs --input GamePrograms/<工程>/assets/generated/sword.png `
  --out GamePrograms/<工程>/assets/generated/sword-cutout.png

# 4. 混元 3D 2.1 图生 3D（单主体正面参考图 → 白模 → PBR 贴图 GLB；--no-paint 只要白模）
node Tools/Cli/ComfyUI/gen_model.mjs --input GamePrograms/<工程>/assets/generated/models/hero-front.png `
  --out GamePrograms/<工程>/public/models/hero.glb --seed 42

# 5. MCP 服务器（stdio；仓库根 .mcp.json 已注册 comfyui）
cd Tools/Cli/ComfyUI
npm run mcp                 # 等价于 node comfyui_mcp.mjs

# 6. HTTP API 常用端点（回到仓库根或任意目录均可）
curl.exe http://127.0.0.1:8188/system_stats
curl.exe http://127.0.0.1:8188/models/checkpoints
curl.exe http://127.0.0.1:8188/queue
curl.exe -X POST http://127.0.0.1:8188/upload/image -F "image=@src.png" -F "overwrite=false" -F "type=input"
curl.exe -X POST http://127.0.0.1:8188/prompt -H "Content-Type: application/json" -d @prompt.json
curl.exe http://127.0.0.1:8188/history/<prompt_id>
curl.exe "http://127.0.0.1:8188/view?filename=<filename>&subfolder=&type=temp" -o out.png
```

- 仓库根 [`.mcp.json`](../.mcp.json) 注册了 `comfyui` MCP（`node Tools/Cli/ComfyUI/comfyui_mcp.mjs`）：
  `comfyui_status` / `comfyui_list_models` / `comfyui_generate_image`（engine=moss 默认 / sd / qwen）/ `comfyui_cutout_image`（Qwen 抠图）/ `comfyui_generate_model`（混元 3D 2.1 参考图 → 白模 → PBR 贴图 GLB）/ `comfyui_queue_status` / `comfyui_node_info` / `comfyui_interrupt` 8 个工具。
- 五条本地工作流：**MOSS 生图**（默认：`moss_image_sft_int8_convrot` + `qwen3.5_9b_w4a8_gptq`(type=moss_image) + `flux2-vae_small`，`EmptyFlux2LatentImage` + `er_sde`/`cfg 2.5`/25 步）；
  **Qwen 抠图**（`qwen_image_2.1_int8_convrot` + `qwen3vl_8b_int8_convrot`(type=qwen_image) + `qwen_image_2.1_vae_bf16`，`TextEncodeQwenImage21` + `QwenImage21Cache` + `euler`/`cfg 1.0`/25 步，输出 RGBA 透明底）；
  **Qwen 2.1 纯文生图**（`--engine qwen`，无参考图 `TextEncodeQwenImage21`，方图 / cfg 2.5 / euler / simple）；
  **SD checkpoint**（`--engine sd`，CheckpointLoaderSimple + EmptyLatentImage）；
  **混元 3D 2.1**（`gen_model.mjs`：原生 `ImageOnlyCheckpointLoader` 白模到 `SaveGLB`，再 `Hy3D21LoadMesh` → `Hy3DMultiViewsGenerator` → `Hy3DBakeMultiViews` → `Hy3DInPaint` 出 PBR 贴图 GLB）。
- API 接口：`GET /system_stats`、`GET /models/{folder}`、`GET /object_info/{节点类名}`、`POST /upload/image`（multipart 上传源图）、`POST /prompt`（API 格式工作流，返回 `prompt_id`）、
  `GET /history/{prompt_id}`、`GET /view?filename=&subfolder=&type=`（下载图片 / GLB，保留 alpha）、`GET /queue`、`POST /interrupt`、`POST /free`（释放模型与显存）、
  WebSocket `/ws?clientId=...`（实时进度；CLI 用 `/history` 轮询）。
- 限制：需先启动本地 ComfyUI；内置 MOSS / SD / Qwen 生图、Qwen 抠图与混元 3D 2.1 白模 + PBR 贴图；MOSS 编辑 LoRA、ControlNet、其它自定义 3D 节点等需自拼工作流调 `/prompt`。混元 3D 2.1 耗时数分钟且产物面数高，进游戏前需减面 / 重拓扑，详见下文「本地混元 3D 2.1 模型工作流」。

### SuperSplat（3D Gaussian Splat 编辑器 + WebMCP 桥接 MCP）

[SuperSplat](https://github.com/playcanvas/supersplat)（MIT）是浏览器里的 3D Gaussian Splat 编辑器：检查、选择/裁剪、清理漂浮物、分层、变换、调色、相机关键帧与格式导入导出。
本机已安装并构建在 `%USERPROFILE%\tools\supersplat`（`v3.10.2`，提交 `ad944eb`，构建产物 `dist/`）；
仓库内封装在 [`Cli/SuperSplat/`](./Cli/SuperSplat/README.md)：`supersplat_mcp.mjs` 用本地静态服务器 + 隔离 Chrome（`--enable-blink-features=WebMCP,WebMCPTesting`）+ CDP，
把 SuperSplat 原生 WebMCP 的 32 个工具转发成 stdio MCP，并额外提供 `import_local_file`（本地高斯文件导入）与 `export_scene_to`（导出到指定目录）。

```powershell
# 安装 / 重建（新机器）
git clone --depth 1 --branch v3.10.2 https://github.com/playcanvas/supersplat.git "$env:USERPROFILE\tools\supersplat"
cd "$env:USERPROFILE\tools\supersplat"; npm install; npm run build

# 手动打开本地编辑器（可选；默认 http://localhost:3000；需带 WebMCP 标志才能暴露 WebMCP）
cd "$env:USERPROFILE\tools\supersplat"; npm run serve
& "C:\Program Files\Google\Chrome\Application\chrome.exe" --enable-blink-features=WebMCP,WebMCPTesting "http://localhost:3000/"

# MCP 服务器（stdio；仓库根 .mcp.json 已注册 supersplat）
cd Tools/Cli/SuperSplat
npm run mcp                 # 等价于 node supersplat_mcp.mjs
```

- 仓库根 [`.mcp.json`](../.mcp.json) 注册了 `supersplat` MCP（`node Tools/Cli/SuperSplat/supersplat_mcp.mjs`，`SUPERSPLAT_APP_DIR` 指向本机源码目录，导出目录由 `SUPERSPLAT_DOWNLOAD_DIR` 控制，默认 `~/Downloads/SuperSplat`）。
- 工具：转发 32 个 WebMCP 工具（`get_scene` / `get_layer` / `get_histogram` / `set_selection` / `select_region` / `select_rectangle` / `select_property` / `delete_selection` / `hide_selection` / `restore_splats` / `duplicate_selection` / `separate_selection` / `update_layer` / `transform` / `apply_color` / `reset_color` / `undo` / `redo` / `set_camera` / `focus_camera` / `pick_points` / `render_view` / `set_view` / `get_timeline` / `set_timeline` / `set_keyframes` / `move_keyframe` / `delete_keyframes` / `import_url` / `create_from_generator` / `instance_layer` / `export_scene`）
  + 自定义 `import_local_file`（本地文件 → 127.0.0.1 临时只读 URL → `import_url`）与 `export_scene_to`（切 Chrome 下载目录到 `outDir` 后导出并返回实际 `downloadPath`）。
- 限制：WebMCP 为实验性浏览器 API；MCP 桥接启动的是隔离 Chrome profile 会话（与手工打开的编辑器不共享场景）；`export_scene_to` 应在目标游戏工程目录内显式指定 `outDir`；仅用于高斯泼溅编辑，不做传统多边形建模 / 骨骼动画。
- 高斯泼溅工作流（见下文同名小节）：`create_from_generator`（示例 [`examples/gufeng_character.mjs`](./Cli/SuperSplat/examples/gufeng_character.mjs)，约 1.7 万高斯的古风短装女修）/ `import_local_file` 导入 → 检查清理裁剪 → `export_scene_to` 导出 `.ply` / `.spz` / `.sog` / viewer；示例产物已落 `GamePrograms/yujian-arena/public/splats/gufeng-girl/` 与 `docs/concept/splat-gufeng-girl-*.png`。

### Dust3D（低模建模 + 批量导出 CLI + Web MCP）

[Dust3D](https://github.com/huxingyi/dust3d)（MIT）是跨平台低模建模软件：节点链扫掠成管 / 缝合壳体 / 硬表面，内置 UV 展开、绑骨与程序化动画，
导出 GLB / FBX / OBJ。本机桌面版 v1.1.6 安装在 `%USERPROFILE%\tools\dust3d`（`dust3d.exe`）；
仓库内封装 [`Cli/Dust3D/`](./Cli/Dust3D/README.md)：`gen_dust3d_asset.mjs` 包装 Dust3D 无窗口批量模式（显式 `--out`，仅在临时 cwd 运行并清理日志），
`dust3d-web-mcp@0.1.2` 作为 `dust3d` MCP 提供浏览器 Dust3D Web 的 AI 建模能力。

```powershell
# 1. 桌面版批量导出（在仓库根执行；--out 显式指向目标工程，支持 .glb / .fbx / .obj）
node Tools/Cli/Dust3D/gen_dust3d_asset.mjs `
  --input GamePrograms/<工程>/assets/models/monster.ds3 `
  --out GamePrograms/<工程>/public/models/monster.glb

# 2. 桌面 GUI 建模（可选）
& "$env:USERPROFILE\tools\dust3d\dust3d.exe"

# 3. Web MCP：先启动服务（仓库根 .mcp.json / pi mcp.json 已注册 dust3d）
npx -y dust3d-web-mcp
#    再打开 https://dust3d.tarwin.art → 点右上角 Agent（圆点变绿即连上 127.0.0.1:41783-41790）
```

- 新机器安装：下载 `https://github.com/huxingyi/dust3d/releases/download/1.1.6/dust3d-1.1.6.zip` 解压（内含 `Dust3D-win32-x86_64.zip`，再解压到 `%USERPROFILE%\tools\dust3d`）；`npm install -g dust3d-web-mcp`。
- 仓库根 [`.mcp.json`](../.mcp.json) 注册了 `dust3d` MCP（`npx -y dust3d-web-mcp`，pi 用户配置用全局 `dust3d-web-mcp` 的绝对路径）：18 个工具
  `get_guide` / `get_example` / `open_editor` / `get_status` / `build_model` / `patch_model` / `get_model` / `render_views` / `inspect_model` / `check_seams` / `tune_seams` / `list_rigs` / `render_animation` / `export_file` / `open_file` / `new_document` / `undo` / `redo`。
- 环境变量：`DUST3D_WEB_URL`（默认 `https://dust3d.tarwin.art`）、`DUST3D_WEB_PORT`（默认 41783-41790 首个空闲）、`DUST3D_WEB_ORIGINS`（额外允许的页面来源，自托管时用）。
- 限制：Web MCP 是第三方伴生服务，必须保持 Dust3D Web 标签页打开并开启 Agent；Chrome 首次需允许访问本地网络设备；桌面批量导出仅支持 `.glb` / `.fbx` / `.obj`，复杂编辑请用 GUI 或 Web MCP。
- 示例：`examples/gufeng_character.json`（按古风短装女修三视图编写的 56 部件 spec）；产物已落库 `GamePrograms/yujian-arena/public/models/gufeng-girl.glb`（13,570 三角面）、`assets/models/gufeng-girl.ds3` 与 `docs/concept/dust3d-gufeng-girl-turnaround.png`。

### 低多边形素材工作流（ComfyUI 三视图 → Dust3D 低模）

低多边形角色 / 小怪 / 道具的标准素材链路：**ComfyUI 的 MOSS 模型生成三视图 → Dust3D 按三视图制作低多边形模型 → 体检并导出 GLB 到目标工程**。

```powershell
# 1. MOSS 生成三视图参考图（--preset turnaround 内置正交三视角模板；产物写回目标工程）
node Tools/Cli/ComfyUI/gen_image.mjs --preset turnaround `
  --prompt "chunky stone golem with mossy shoulders, low poly game monster" `
  --seed 42 `
  --out GamePrograms/<工程>/assets/generated/models/monster-turnaround.png

# 2. Dust3D 按三视图建模（桌面版 GUI / Web MCP），保存 .ds3 到工程：assets/models/monster.ds3

# 3. 导出 GLB 并体检（在仓库根执行）
node Tools/Cli/Dust3D/gen_dust3d_asset.mjs `
  --input GamePrograms/<工程>/assets/models/monster.ds3 `
  --out GamePrograms/<工程>/public/models/monster.glb
node Tools/Cli/Dust3D/glb_check.mjs `
  --input GamePrograms/<工程>/public/models/monster.glb --max-tris 3000
```

- **三视图（步骤 1）**：`--preset turnaround` 固定正交投影、正面朝前 / 侧面朝右 / 背面并排、头脚对齐、浅灰底、无文字标注，默认 `1024×576`（16 的倍数）并写 `<输出名>.prompt.txt` 记录提示词 / 种子 / 模型；同一 prompt 换 2~4 个 seed 挑最一致的一张。不要用 Qwen 抠图改轮廓细节。三视图是给**人 / 多模态模型**看的参考——Dust3D 与 Web MCP 都不吃参考图（spec 的 `image` 是贴图）。
- **建模（步骤 2）**：桌面版用自带 Turnaround 裁图对话框（Front View / Side View / Combined Preview、Swap Front/Side）从三视图裁出正面与侧面参考图，用「Draw a tube on reference image」画管线再用「Generate mesh from tubes」生成低模；Web MCP（dust3d）由读图的模型按 `get_guide` / `get_example` 写 JSON spec → `build_model` → `render_views` 对照三视图 → `inspect_model` / `tune_seams` → `export_file`（可参考 [`Cli/Dust3D/examples/gufeng_character.json`](./Cli/Dust3D/examples/gufeng_character.json)）。
- **建模约束**：优先左右对称；`mirror: true` 部件不能跨 `x = 0` 中线；坐标为 `+Y up` / `+Z forward` / `+X 角色左侧`，最大尺寸保持约 `1.0`（动画参数基准）；部件颜色分区会烘成材质贴图。
- **交付检查（步骤 3）**：`glb_check.mjs` 报告三角面预算、贴图内嵌 / 外部依赖、骨骼与动画、世界包围盒与落地；再登记到工程 `docs/ASSETS.md` 或数据配置并在游戏内实际加载验证。
- **产物归属**：三视图参考图 → `<工程>/assets/generated/models/`；`.ds3` 源文件 → `<工程>/assets/models/`；游戏读取的 `.glb` → `<工程>/public/models/`。工具目录不留素材产物。
- **风险提示**：`.ds3` 内参考图路径为绝对路径时搬家后需重载；生成前先启动 ComfyUI，Web MCP 需保持 Dust3D Web 标签页开启 Agent；AI 生成素材发布前人工过目，许可按模型 license 确认。
- 细节见 [`Cli/ComfyUI/README.md`](./Cli/ComfyUI/README.md) 第 3 节与 [`Cli/Dust3D/README.md`](./Cli/Dust3D/README.md) 第 3 节。

### 像素素材工作流（AI 生成 → Aseprite 重绘 → 游戏）

像素规格：**16×16 小件（道具 / 图标 / 小怪 / 图块）+ 32/48 角色**；主路线是 ComfyUI（**默认 Qwen-Image 2.1 纯文生图**，`--engine moss` / `--engine sd` 可选）生成像素风底图 → Aseprite 缩网格 / 限色 / 逐像素重绘。CC0 素材包（`Packages/Pixel-Art-Prototyping-CC0-Collection`、PixelSearch 图库）用于补帧、参考与快出原型。

```powershell
# 1. 生成 1024x1024 像素风底图（--preset pixel-item / pixel-character 默认 Qwen 2.1 文生图；--engine moss / --engine sd 可覆盖）
node Tools/Cli/ComfyUI/gen_image.mjs --preset pixel-item `
  --prompt "wooden treasure chest with gold trim" --seed 42 `
  --out GamePrograms/<工程>/assets/pixel/ref/chest-raw.png

# 2. Aseprite 重绘导出 16x16 成品 PNG（或 spritesheet.png + spritesheet.json）

# 3. 体检成品（尺寸 / 颜色数 / 透明底 / 图集 JSON 帧）
node Tools/Cli/PixelSearch/pixel_check.mjs `
  --input GamePrograms/<工程>/public/assets/pixel/items/chest.png `
  --size 16 --max-colors 16 --require-transparent
node Tools/Cli/PixelSearch/pixel_check.mjs `
  --input GamePrograms/<工程>/public/assets/pixel/characters/ronin.png `
  --sheet GamePrograms/<工程>/public/assets/pixel/characters/ronin.json `
  --frame-size 48 --max-colors 32 --require-transparent
```

- **AI 生成（步骤 1）**：`--preset pixel-item`（16×16 小件）/ `--preset pixel-character`（32/48 角色，48×48 时在 `--prompt` 补 `48x48 sprite`）；默认 **Qwen-Image 2.1 纯文生图**、`1024×1024`（对比实测：颜色数最少 1.5–2.5 万、像素块最规整、轮廓最干净，Q 版粗描边角色最贴 32/48 sprite；图面留白偏大需先裁剪）。备选 `--engine moss`（小件也干净但角色写实精细、~3–5 万色）与 `--engine sd`（`pixelArtDiffusionXL_spriteShaper` 512×512，Q 版大色块但配色易跑偏、~4–7 万色）。生成图是**伪像素**（白底不透明、颜色数万、少量边缘半透明），不能直接进游戏；同对象换 2~4 个 seed 挑选，参数自动记在 `<输出名>.prompt.txt`。
- **Aseprite 重绘（步骤 2）**：外部软件 `aseprite` MCP（116 工具）常用链路：`import_image_as_layer` 导入底图 → `resize_canvas` 缩到 16×16 / 32×32 / 48×48 → `set_palette`（项目统一 16~32 色板，存 `<工程>/assets/pixel/palette.json`）+ `quantize_to_palette` 限色 → `erase_color` 去白底 → `draw_pixels` / `draw_line` / `fill_area` 重绘轮廓与明暗 → `outline_cel` 加 1px 描边 → 多帧用 `add_frame` / `copy_frame` / `set_frame_duration` / `set_tag` 做动画（`flip_layer` 做左右镜像）→ `validate_scene` / `audit_animation` 自检 → `export_sprite` 或 `export_spritesheet`（PNG + JSON）。
- **像素规范**：1x 原图落盘（不放大，渲染层最近邻整数倍放大），`imageSmoothingEnabled = false` + 虚拟低分辨率画布（参考 `GamePrograms/pixel-meadow`）；透明底保持硬边（不要半透明抗锯齿脏边）；全部素材共用同一色板。PixelSearch 检索 CC0 图进游戏用 `--scale 1`，不要用默认 `--scale 8` 预览图。
- **产物归属**：参考底图 → `<工程>/assets/pixel/ref/`；`.aseprite` 源文件 → `<工程>/assets/pixel/src/`；游戏读取的 1x PNG / spritesheet + JSON → `<工程>/public/assets/pixel/`；生成参数 / 来源 / 许可 / 日期记进工程 `docs/ASSETS.md`。工具目录不留素材产物。
- **体检（步骤 3）**：`pixel_check.mjs`（校验类，R-009）检查尺寸、可见颜色数、透明底与半透明脏边、Aseprite 图集 JSON 帧越界 / 帧尺寸 / meta 尺寸一致性；失败退出码 1。**不要用 Qwen 抠图处理像素素材**（生成式重绘会破坏像素网格）。
- 细节见 [`Cli/ComfyUI/README.md`](./Cli/ComfyUI/README.md) 第 4 节与 [`Cli/PixelSearch/README.md`](./Cli/PixelSearch/README.md)。

### 地表与场景贴图工作流（ComfyUI MOSS 俯视参考 → 程序化 / 手绘贴图 → 游戏）

通用地表 / 墙面 / 场景物件贴图的参考链路：**用 ComfyUI MOSS 生成俯视参考效果图，确定构图、元素密度与配色 → 在目标工程内复刻为可无缝平铺的运行时贴图（颜色 + 高度凹凸 / 法线）→ 进游戏目视验收**。参考图只作方向，不直接当平铺贴图（AI 图通常不无缝，且常带透视或阴影）。

```powershell
# 在仓库根执行
# 1. 无缝地表 / 材质参考（--preset tile-texture，MOSS 1024x1024）
node Tools/Cli/ComfyUI/gen_image.mjs --preset tile-texture `
  --prompt "dark mossy grass ground, damp earth patches, sparse grass tufts, small flat grey pebbles, thin cracks, muted nighttime valley palette" `
  --seed 42 `
  --out GamePrograms/<工程>/assets/generated/textures/ground-ref.png

# 2. 俯视场景物件 / 表面参考（--preset prop-texture，如营地圆形石台）
node Tools/Cli/ComfyUI/gen_image.mjs --preset prop-texture `
  --prompt "circular dark slate stone platform disc, concentric ring joints, radial flagstone seams, faint moss at the outer rim, muted nighttime valley palette" `
  --seed 77 `
  --out GamePrograms/<工程>/assets/generated/textures/platform-ref.png

# 3. 在目标工程内按参考图复刻运行时贴图并接入渲染、目视验收
```

- **生成参考（步骤 1）**：`tile-texture` 固定俯视正交、无缝材质、均匀漫射光、无阴影 / 无物件 / 无文字 / 无边框 / 无网格；`prop-texture` 固定单个居中设计、均匀光、无透视。`--prompt` 只写材质或物件与风格关键词（主体、斑块、碎石、裂纹、配色）；同一 prompt 换 2~4 个 seed 挑构图最清晰的一张。两个预设自动写 `<输出名>.prompt.txt`。
- **复刻贴图（步骤 2）**：优先程序化生成——固定种子噪声 + Canvas 2D / WebGL，颜色贴图与高度凹凸图共用同一套特征位置，所有特征按九宫格回卷绘制保证四边无缝；手绘路线用 Aseprite / Krita 画完后检查平铺衔接。配色、元素密度与参考图对齐，但运行时贴图不依赖参考图片。
- **产物归属**：参考图与 `.prompt.txt` 写到目标工程的 `<工程>/assets/generated/textures/`（或该工程既有目录约定）；运行时若由代码生成则不新增图片资产，若落盘图片放 `<工程>/public/...`；参数 / 种子 / 许可按工程记进该工程 `docs/ASSETS.md`。工具目录不留素材产物。
- **参考实现**：`xiuxian-world` 的 `src/render/groundTexture.ts`（地面草地 / 苔藓 / 裸土碎石 / 草叶 / 裂纹 + 营地石台环缝 / 苔痕，配色集中在 `palette.ts`），细节见 [`Cli/ComfyUI/README.md`](./Cli/ComfyUI/README.md) 第 5 节。

### 本地混元 3D 2.1 模型工作流（参考图 → 白模 → PBR 贴图 → 体检 → 游戏）

单张参考图生成带 PBR 贴图的 3D 模型：**ComfyUI MOSS 单主体正面全身参考图 → 本地混元 3D 2.1 生成几何白模 → 多视图 PBR 贴图（albedo + metallic-roughness）→ `glb_check.mjs` 体检 / 可选 Blender 减面或四边面重拓扑 → 落目标工程并存档**。工具入口在 [`Cli/ComfyUI`](./Cli/ComfyUI/README.md)（`gen_model.mjs` / MCP `comfyui_generate_model`，该目录 README 第 6 节）；本机已安装 `hunyuan_3d_v2.1.safetensors`（约 7.0 GB）与自定义节点 `ComfyUI-Hunyuan3d-2-1`（PBR 权重 `hunyuan3d-paintpbr-v2-1`，约 6.5 GB）。

```powershell
# 在仓库根执行；先启动 ComfyUI（run_nvidia_gpu.bat）
# 1. 单主体正面全身参考图（MOSS，--preset front-view 1024x1024；同目录写同名 .prompt.txt）
node Tools/Cli/ComfyUI/gen_image.mjs --preset front-view `
  --prompt "chibi cartoon xianxia sword cultivator boy, huge head small body, amber eyes, dark brown topknot with jade hairpin and teal ribbon, white inner robe, jade-green short outer robe, teal sash, brown boots" `
  --seed 42 `
  --out GamePrograms/<工程>/assets/generated/models/hero-front.png

# 2. 参考图 → 白模 → PBR 贴图 GLB（默认带贴图；加 --no-paint 只出白模）
node Tools/Cli/ComfyUI/gen_model.mjs `
  --input GamePrograms/<工程>/assets/generated/models/hero-front.png `
  --out GamePrograms/<工程>/public/models/hero.glb `
  --seed 42

# 3. 体检（三角面 / 材质贴图 / 包围盒）；按预算决定是否先减面
node Tools/Cli/Dust3D/glb_check.mjs `
  --input GamePrograms/<工程>/public/models/hero.glb --max-tris 40000
```

- **参考图（步骤 1）**：必须用**单主体、单视角的正面全身图**（均匀连续的纯色 / 浅灰底、完整轮廓、居中留边），推荐 `--preset front-view`（MOSS `1024×1024` 方图）；同一对象换 2~4 个 seed 挑构图最清晰的一张。**不要直接喂并排的三视图**：2026-12-19 实测 `--preset turnaround` 三视图会被混元 3D 2.1 识别成多个对象，产出三连模型（包围盒 X 宽 ≈ 3 倍身高）；**参考图也须接近 1:1 方图且背景连续**：380×576 竖图会被按方形中心裁剪（头顶发髻与脚部靴子丢失），裁片贴到异色新画布留下的竖直边会被重建成身后的竖板；**背景尽量用均匀纯灰**：同一张方图在默认体素 256 下还曾把灰色背景重建为整块背景板（727,160 面、约 22 分钟），`--octree-resolution 192` 才得到干净的 147,790 面单模型。不要用 Qwen 抠图重绘参考图（生成式重绘会改造型）。`--preset turnaround` 继续保留给 Dust3D 低模与人工三视图参考。
- **两段生成（步骤 2）**：`gen_model.mjs` 上传参考图后先跑原生 Hunyuan3Dv2 节点（`ImageOnlyCheckpointLoader(hunyuan_3d_v2.1.safetensors)` → `CLIPVisionEncode` → `Hunyuan3Dv2Conditioning` → `KSampler` → `VAEDecodeHunyuan3D` → `VoxelToMesh` → `SaveGLB`）出白模 GLB（写到 `ComfyUI/output/3d/`），再跑 `ComfyUI-Hunyuan3d-2-1` 自定义节点（`Hy3D21LoadMesh` → `Hy3D21MeshUVWrap` → `Hy3D21CameraConfig` + `Hy3D21LoadImageWithTransparency` → `Hy3DMultiViewsGenerator` → `Hy3DBakeMultiViews` → `Hy3DInPaint`）做 6 视角 PBR 贴图，最终把带贴图 GLB 写到 `--out`。`--comfy-dir` / `COMFYUI_DIR` 须指向本机 ComfyUI 目录（PBR 阶段按本机绝对路径加载白模）；16GB 显存切换阶段自动 `POST /free`；默认 `--timeout 1800` 秒。注意 PBR 阶段 `Hy3D21MeshUVWrap` 的 xatlas UV 展开是 CPU 阻塞操作：白模约 41 万面时 85 秒、约 71 万面时约 17 分钟，期间 `/history` 无响应但任务仍在运行（CLI 会等到 `--timeout` 总超时）；重面数白模建议加 `--timeout 2400`，不要过早中断或给 ComfyUI 并行提交其它任务。
- **关键参数**：默认 `--seed 42`、`--resolution 4096`、`--octree-resolution 256`、`--steps 30`、`--cfg 5.0`、`--sampler euler`、`--scheduler normal`；重面数白模可把 `--octree-resolution` 降到 `160`~`192` 减少三角面与 UV 展开耗时；贴图默认 `--paint-steps 10`、`--paint-guidance 3.0`、`--view-size 768`、`--texture-size 1024`（`--unwrap-mesh` 可选开启自动 UV 展开）。生成参数 / 种子 / 视图与日期记进工程 `docs/ASSETS.md`。
- **体检与减面（步骤 3）**：混元 3D 2.1 默认产物约 41 万三角面、带 albedo + metallic-roughness 两张 PBR 贴图（实测约 13.9 MB），先 `glb_check.mjs` 看面数 / 材质 / 贴图内嵌 / 包围盒；进游戏前通常在 Blender 里 `Decimate`（保留 UV + 贴图，本机已验证降到 40k / 20k tris）或 QRemeshify 全四边面重拓扑后重新 UV + 烘焙 1024 贴图，再跑 `glb_check.mjs --max-tris <预算>`。本机已验证实验记录在 `D:\Program\ComfyUI_windows_portable\hy3d_output\retopo\`（未入仓库）。
- **产物归属**：参考图与 `.prompt.txt` → `<工程>/assets/generated/models/`；入游戏 GLB → `<工程>/public/models/`；`ComfyUI/output/`、`ComfyUI/input/` 中的中间白模 / 临时贴图 / 上传参考图只作本机缓存，定期清理。工具目录不留素材产物。
- **适用范围与许可**：适合单张参考图快速出带贴图的中 / 高模（角色摆件 / 道具 / 怪物概念到可看模型），不直接产出游戏级低面数骨骼角色；需要低模 / 绑骨时走下方「低多边形素材工作流」（Dust3D）。混元 3D 2.1 权重（`tencent/Hunyuan3D-2.1`）与 `ComfyUI-Hunyuan3d-2-1` 自定义节点各有许可，商用前需确认；AI 生成模型发布前人工过目。
- 细节与两段节点图见 [`Cli/ComfyUI/README.md`](./Cli/ComfyUI/README.md) 第 6 节。

### 高斯泼溅（SuperSplat）工作流（3DGS 生成 / 导入 → 清理 → 导出 → 游戏）

3D Gaussian Splat（3DGS）场景与程序化高斯角色的标准链路：**生成 / 导入 3DGS（实拍扫描 `.ply`、程序化生成器 `create_from_generator` 或参考图造型）→ SuperSplat 检查 / 裁剪 / 清理漂浮物 / 分层 / 变换 / 调色 → 导出 `.ply` / `.spz` / `.sog` / 离线 viewer 到目标工程 → 游戏或展示页加载**。工具入口在 [`Cli/SuperSplat`](./Cli/SuperSplat/README.md)：stdio MCP 桥接本地 SuperSplat `v3.10.2` 的原生 WebMCP 32 个工具，并附 `import_local_file` / `export_scene_to`。

```powershell
# 0. 仓库根 .mcp.json 已注册 supersplat MCP（启动后自动拉起本地静态服务 + 隔离 Chrome）
cd Tools/Cli/SuperSplat
npm run mcp                 # 等价于 node supersplat_mcp.mjs

# 以下为 MCP 工具调用顺序（回到仓库根，由 MCP 客户端调用）
# 1. 参考图（可选；MOSS 生成三视图 / 概念图作为造型参考，落到目标工程）
node Tools/Cli/ComfyUI/gen_image.mjs --preset turnaround `
  --prompt "ancient jade-robed cultivator, white inner robe, teal sash, full body" `
  --seed 42 `
  --out GamePrograms/<工程>/assets/generated/models/splat-ref-turnaround.png

# 2. 生成 / 导入 3DGS（三选一）
#    a) 程序化生成器：MCP create_from_generator({ "source": "<examples/gufeng_character.mjs 文件内容>", "name": "..." })
#    b) 本地已有 3DGS：MCP import_local_file({ "path": "GamePrograms/<工程>/assets/splats/scene.ply" })
#    c) 在线 3DGS URL：MCP import_url({ "url": "https://..." })

# 3. 检查与编辑：get_scene → get_layer / get_histogram
#    → select_property / select_region（preview:true 预检）→ delete_selection / separate_selection / update_layer
#    → transform / apply_color → render_view 目视检查
# 4. 导出到目标工程（format 支持 ply / compressed-ply / splat / sog / spz / viewer-html / viewer-zip）
#    MCP export_scene_to({ "format": "sog", "filename": "hero.sog", "scope": "visible_layers", "outDir": "GamePrograms/<工程>/public/splats" })
```

- **生成路线（步骤 2）**：① **程序化角色**：把 [`Cli/SuperSplat/examples/gufeng_character.mjs`](./Cli/SuperSplat/examples/gufeng_character.mjs) 全文作为 `create_from_generator` 的 `source`（古风短装女修，约 1.7 万高斯，Y 向上 / 正面朝 +Z / 脚底 `y=0` / 固定种子 `20261218`；可改写参数生成别的造型）；② **已有 3DGS**：实拍 / 外部工具导出的 `.ply` / `.spz` / `.sog` / `.splat` 用 `import_local_file` 导入（走 127.0.0.1 临时只读通道，不上传外网）；③ **参考图**：用 MOSS / Qwen 生成三视图或概念图作造型参考，与 `gufeng_character.mjs` 配对，或配合外部图生 3DGS 流程（SuperSplat 自身不做图生 3DGS）。
- **清理裁剪（步骤 3）**：先 `get_scene` 取数值型 `layer` ID（名称只是标签，不能当 ID）；编辑必须显式传 `scope: "selection"` 或 `"layer"`。`select_property` / `select_region` 先 `preview: true` 看数量与包围盒，再 `preview: false`；删漂浮物用 `get_histogram({ "property": "opacity" })` 定位低透明度区间；裁剪用 `outside: true` 删除区域外部分；`render_view` 返回的 MCP image 内容块可直接目视检查；`stale_view` 时重新 `get_scene` 拿新 `viewToken`。
- **导出（步骤 4）**：需要指定目标工程目录时用 `export_scene_to`（显式 `outDir`，桥接会临时切换 Chrome 下载目录并返回 `downloadPath`）；游戏内实时加载优先 `.sog`（bundled 自压缩）或 `.spz`（Niantic 压缩），继续编辑保留 `.ply`，展示页可用 `viewer-html` / `viewer-zip`。`export_scene` 只触发浏览器默认下载，文件会落到 `SUPERSPLAT_DOWNLOAD_DIR`。
- **产物归属**：原始 / 参考 3DGS 源文件 → `<工程>/assets/splats/`；游戏读取的压缩产物 → `<工程>/public/splats/<名称>/`；离线 viewer 按工程需要放置；预览图 → `<工程>/docs/concept/` 或 `docs/`。生成器参数 / 种子 / 高斯点数 / 文件说明记进工程 `docs/ASSETS.md`。工具目录不留素材产物。
- **适用范围**：3DGS 是无拓扑 / 无骨骼的静态高斯点云，适合场景、摆件、过场展示与宣传，不适合直接做可动对战角色（需要骨骼动画时走 Dust3D / Blender / Sculta 的 GLB 路线）；SuperSplat 只编辑高斯泼溅，不做传统多边形建模。
- **限制**：WebMCP 与 WebGPU 为实验性浏览器特性，桥接会启动隔离 Chrome profile（与手工打开的编辑器不共享场景）；`import_local_file` 的本地路由只在导入期间有效；首次启动需等 Chrome + SuperSplat 初始化（数秒）。
- 示例产物：`GamePrograms/yujian-arena/public/splats/gufeng-girl/`（`.ply` / `.spz` / `.sog`）与 `docs/concept/splat-gufeng-girl-*.png`；细节见 [`Cli/SuperSplat/README.md`](./Cli/SuperSplat/README.md)。

### Pixel Search（本地像素图检索 Skill + CLI 包装器）

上游 [pixel-search-zh](https://github.com/nativejie/pixel-search-zh) 是给 AI 用的本地像素图检索 skill：图库 Pixel Art Atlas 1.4M
（1,409,404 张 16×16 透明底像素图、6194 类、**CC0**），支持中文词表（13000+ 中文叫法）按意思搜图并导出放大 PNG / 道具套图 / 拼图。
本机已安装在 `%USERPROFILE%\.agents\skills\pixel-search-zh`（commit `8de3a8b`，数据 5506 分页约 188MB，不复制进仓库）；
仓库内包装器在 [`Cli/PixelSearch/`](./Cli/PixelSearch/README.md)。

```powershell
# 在仓库根执行；--out 必填并显式指向目标游戏工程内
node Tools/Cli/PixelSearch/gen_pixel_assets.mjs search "红色的龙" --n 24 --scale 8 `
  --out GamePrograms/<工程>/assets/pixel-out
node Tools/Cli/PixelSearch/gen_pixel_assets.mjs kit "剑,盾牌,血瓶,钥匙,金币" --each 6 --scale 8 `
  --out GamePrograms/<工程>/assets/pixel-kit
node Tools/Cli/PixelSearch/gen_pixel_assets.mjs pick "1240488,1090627" --cols 8 --scale 8 `
  --out GamePrograms/<工程>/assets/pixel-pick
```

- 新机器安装 skill：`git clone --depth 1 https://github.com/nativejie/pixel-search-zh.git "$env:USERPROFILE\.agents\skills\pixel-search-zh"`；
  pi 会从 `~/.agents/skills/` 发现该 skill（`SKILL.md`，name=`pixel-search-zh`）。
- 每次输出 `result.json`（编号 / 类别 / 英文说明 / 中文转英文结果 `english`、`unknown`、`matched`）与 PNG；先看 `english` / `unknown` 再看 `sheet.png` / `kit.png` 挑选。
- 限制：每张仅 16×16，适合道具 / 图标 / 小怪 / 地图块，不适合大立绘；图库偏西式，搜不到时换英文具体词；图为 AI 生成，CC0 可商用但发布前建议人工过一眼。

**Krita / KritaPilot 的启动与自检**

```powershell
# 1. Krita 必须开着（插件随 Krita 自动拉起桥接）
# 2. 自检：插件 / 桥接 / 文档
kritapilot doctor
kritapilot status
# 3. 命令行直接用（不走 MCP 也能试）
kritapilot tools            # 列出 98 个工具
kritapilot snapshot out.png # 把当前画布存成 PNG
```

- 安装：`pip install kritapilot` → 关着 Krita 跑一次 `kritapilot install`（装插件并在 `kritarc` 里启用）。
- MCP 配置示例（在兼容 MCP 的客户端里注册）：
  `command = <Python311>\Scripts\kritapilot.exe`，`args = ["--transport", "stdio"]`。
- 用哪个：像素素材检索（16×16 小图标 / 道具 / 小怪）→ [`Cli/PixelSearch`](./Cli/PixelSearch/README.md)；像素画精修 → Aseprite；低模 / 自动绑骨 / 程序化动画 → [`Cli/Dust3D`](./Cli/Dust3D/README.md)；精细 3D 建模 → Blender；精确硬表面 → [`Cli/Sculta`](./Cli/Sculta/README.md)；高斯泼溅场景 / 程序化高斯角色生成、编辑、裁剪、导出 → [`Cli/SuperSplat`](./Cli/SuperSplat/README.md)；概念图 / 文生图 / 透明底抠图 / 单图混元 3D 2.1 生成带贴图模型 → [`Cli/ComfyUI`](./Cli/ComfyUI/README.md)；**手绘/厚涂/背景插画 → Krita**。

`gf.mjs` 是**框架自带的基础设施**，不属于工具槽成员，因此不登记在 manifest、不出现在索引表中。

> 需要**本仓库还没装**的工具？先去生态索引 [GameStudioCatalog](https://github.com/m969/GameStudioCatalog) 的表格里找，
> 拉进 `Apps/` / `Editor/` / `Cli/` 后在本文件的 manifest 登记。

## manifest 字段

[`manifest.json`](./manifest.json) 是工具槽的**唯一真相源**（索引表由它派生）：

| 字段 | 含义 |
|------|------|
| `form` | `app`（桌面 GUI）/ `editor`（引擎内扩展）/ `cli`（命令行脚本）。仅用于说明：表格里的「形态」列取自 `path` 的一级目录，不读此字段 |
| `path` | 工具目录，**相对本 manifest 所在目录**（即相对 `Tools/`） |
| `purpose` | 一句话用途（与上表「用途」列一致） |
| `scope` | `generic` = 通用；`game:<工程名>` = 只服务某款游戏 |
| `start` | 在 `path` 目录内执行的启动 / 构建命令 |
| `status` | `prototype` / `usable` / `frozen` |

新增工具的最小流程：放目录 → 在 manifest 登记一条 → 目录内写 `README.md`（输入 / 输出 / 启动命令 / 限制）→ 运行 `node Tools/gf.mjs docs`。

## 准入规则

1. **工具不进游戏工程**：所有工具放在 `Tools/` 下，不放进 `GamePrograms/`。工具定位目标工程靠参数（`--project <path>` / `--data-dir`），**禁止** `../../..` 数层数的相对路径——换游戏工程时工具不需要搬家。
2. **产物落回游戏工程**：工具目录内的 `data/`、`export/`、缓存只放工具自身的元数据；游戏资产与配置应导出到目标工程目录，否则游戏侧永远读不到（现状：`Apps/ConfigStudio` 的 `export/persistent-world-config.json` 尚无消费方）。
3. **外部依赖保留整份源码副本**：外部包/框架以**完整源码**形式入库放在 [`../Packages/`](../Packages/)（`../Packages/manifest.json` 仅作清单），不使用包管理器只拉引用。副本目录的 `README.md` 必须标注：来源 URL、来源 commit、同步方向（谁向谁同步）。
4. **一目录一工程**：每个工具目录自带构建入口（`package.json` / `.csproj` / `.slnx`），不依赖仓库根的脚本；启动脚本用 `%~dp0` 定位自身，保证整体搬目录后仍可用。
5. **命名**：目录名用 PascalCase 工具名；命令行脚本用 `gen_<对象>.<语言>`（生成类）或 `<校验项>_check.*`（校验类）。
6. **生成器只生成，不改注册表**：脚手架把工程铺到 `GamePrograms/` 后，在 `GamePrograms/manifest.json` 登记一条并运行 `node Tools/gf.mjs programs` 派生索引表——工具不代改 `developerOnly` 文件。
