# Dust3D（低模建模桌面版 + 批量导出 CLI + Web MCP）

[Dust3D](https://github.com/huxingyi/dust3d) 是一款跨平台开源 **低模 3D 建模软件**（MIT）：用节点链扫掠成管并合并、缝合壳体、硬表面形状、包裹修改器，内置 **UV 展开、绑骨（rig）与程序化动画**，导出 **GLB / FBX / OBJ**。适合做低面角色、小怪、道具和自动绑骨动画。

> 定位：低模 / 程序化造型 / 自动绑骨动画用 Dust3D；硬表面参数化零件用 [Sculta](../Sculta/README.md) / Blender；高斯泼溅编辑用 [SuperSplat](../SuperSplat/README.md)；大立绘 / 概念图用 [ComfyUI](../ComfyUI/README.md)。**低多边形素材标准链路：ComfyUI MOSS 生成三视图 → Dust3D 按三视图建模 → 导出 GLB 到目标工程（见第 3 节）。**

## 来源与安装

| 项 | 值 |
|----|----|
| 上游桌面版 | <https://github.com/huxingyi/dust3d>（MIT，`1.1.6`，2026-06-08 发布） |
| 桌面版本机安装位置 | `%USERPROFILE%\tools\dust3d`（`dust3d.exe` + Qt5 DLLs，约 50MB；`dust3d-1.1.6.zip` 内层 `Dust3D-win32-x86_64.zip` 解压） |
| Web MCP 包 | npm [`dust3d-web-mcp@0.1.2`](https://www.npmjs.com/package/dust3d-web-mcp)（MIT，上游仓库 <https://github.com/tarwin/dust3d-web>，Dust3D Web 的第三方 AI 建模伴生服务） |
| MCP 安装位置 | 全局 npm（`%APPDATA%\npm\node_modules\dust3d-web-mcp`）；也可直接 `npx -y dust3d-web-mcp` |
| 仓库根 MCP 配置 | [`.mcp.json`](../../../.mcp.json)（注册 `dust3d` MCP） |
| 本目录 | `gen_dust3d_asset.mjs`（桌面版批量导出包装器，零依赖）+ `package.json` + README |
| 同步方向 | 上游/发布包 → 本机安装目录；本仓库包装器与文档随仓库维护 |

### 新机器安装 / 更新

```powershell
# 1. Dust3D 桌面版 v1.1.6（Windows 便携包）
$dir = "$env:USERPROFILE\tools\dust3d"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
curl.exe -L -o "$dir\dust3d-1.1.6.zip" "https://github.com/huxingyi/dust3d/releases/download/1.1.6/dust3d-1.1.6.zip"
Expand-Archive -Force "$dir\dust3d-1.1.6.zip" -DestinationPath $dir
Expand-Archive -Force "$dir\Dust3D-win32-x86_64.zip" -DestinationPath $dir

# 2. Web MCP（全局安装后可在任意目录启动；或由 npx -y dust3d-web-mcp 按需拉取）
npm install -g dust3d-web-mcp

# 3. 自检本目录包装器语法
cd Tools/Cli/Dust3D
npm run typecheck
```

## 1. 桌面版批量导出包装器（CLI）

Dust3D 桌面程序自身支持无窗口批量模式（`dust3d.exe <model.ds3> -output <out.glb>`；`-paste-xml <xml>` 从 snapshot XML 创建并导出；`-toggle-color <bool>`）。包装器把它规范成显式 `--out`，并自动清理 Dust3D 写到当前目录的 `application.log`：

```powershell
# .ds3 → GLB（在仓库根执行；--out 显式指向目标工程，父目录自动创建）
node Tools/Cli/Dust3D/gen_dust3d_asset.mjs `
  --input GamePrograms/<工程>/assets/models/monster.ds3 `
  --out GamePrograms/<工程>/public/models/monster.glb

# 输出 FBX / OBJ
node Tools/Cli/Dust3D/gen_dust3d_asset.mjs --input monster.ds3 --out monster.fbx
node Tools/Cli/Dust3D/gen_dust3d_asset.mjs --input monster.ds3 --out monster.obj

# 从 Dust3D snapshot XML 创建并导出（等价于 -paste-xml）
node Tools/Cli/Dust3D/gen_dust3d_asset.mjs --xml model.xml --out model.glb --color false

# 查看帮助
node Tools/Cli/Dust3D/gen_dust3d_asset.mjs --help
```

参数：

| 参数 | 说明 |
|------|------|
| `--input` / `-i` | `.ds3` 源模型（与 `--xml` 二选一） |
| `--xml` | Dust3D snapshot XML 文件（与 `--input` 二选一，传给 `-paste-xml`） |
| `--out` / `-o` | **必填**。输出模型路径；仅支持 `.glb` / `.fbx` / `.obj` |
| `--color <true\|false>` | 可选：透传 `-toggle-color` |
| `--exe <path>` | 可选：覆盖 `dust3d.exe` 路径（默认环境变量 `DUST3D_EXE` 或 `%USERPROFILE%\tools\dust3d\dust3d.exe`） |
| `--timeout <秒>` | 可选：批量导出超时，默认 `300` 秒，超时终止子进程 |

- 实测：`dust3d.exe biped/face.ds3 -output out.glb` 正常退出并生成 220KB GLB（Dust3D 自身日志走 stdout；包装器在临时目录作为 cwd 运行并在结束时删除，仓库与输出目录不留 `application.log`）。
- GUI 建模：直接运行 `%USERPROFILE%\tools\dust3d\dust3d.exe`，新建 / 打开 `.ds3` 后在界面里拖节点链、设部件选项、绑骨与预览动画，再导出 GLB / FBX / OBJ 到目标工程 `public/models/`。

## 2. Dust3D Web MCP（AI 建模 / 检查 / 绑骨动画 / 导出）

[`dust3d-web-mcp`](https://www.npmjs.com/package/dust3d-web-mcp) 是 Dust3D Web（浏览器 WASM 版，<https://dust3d.tarwin.art>）的 stdio MCP 伴生服务：AI 用 JSON spec 描述模型（节点链 + 半径扫掠成管、缝合壳体、硬表面、wrap 修改器、rig 与程序化动画），由打开的 Dust3D Web 标签页编译成 Dust3D 文档并生成，可实时看到模型、每步可 undo，并可导出 `.glb`（含骨骼与动画）或 `.ds3`。

```text
agent ⇄ stdio ⇄ dust3d-web-mcp ⇄ WebSocket 127.0.0.1:41783-41790 ⇄ Dust3D Web 标签页（WASM 引擎）
```

### 启动方式（必须打开浏览器标签页）

1. MCP 客户端按配置启动 `dust3d-web-mcp`（仓库根 `.mcp.json` / pi `mcp.json` 已注册，见下）。
2. 打开 <https://dust3d.tarwin.art>（或 `https://dust3d-web.netlify.app` / 自托管 Dust3D Web），点右上角 **Agent**，圆点变绿表示已连接到本地 `127.0.0.1:41783-41790` 的服务；也可以让 AI 直接调用 `open_editor` 自动打开并等待连接。
3. Chrome 询问“允许访问本地网络设备”时选择允许；服务只监听 `127.0.0.1`，文件读写由 MCP 服务端完成，不经过网页。

```powershell
# 手动运行 MCP 服务器（stdio，日志走 stderr）
dust3d-web-mcp            # 全局安装后的命令；或 npx -y dust3d-web-mcp
```

### MCP 工具（18 个）

| 工具 | 作用 |
|------|------|
| `get_guide`、`get_example` | spec 格式与干净接缝指南；8 个可运行示例（`bluebird` / `cargo_drone` / `cat_face` / `fox` / `goblin` / `goldfish` / `sword` / `trex`，随 npm 包在 `examples/`，指南在 `guide/GUIDE.md`） |
| `open_editor`、`get_status` | 打开 Dust3D Web 并连接标签页；查看已连接标签页与当前文档（名称 / 未保存更改 / 部件与三角形数 / rig / 动画） |
| `build_model` | 按 spec 建模（inline 或文件路径，支持 `extends` / `image` / `import`）；返回 lint、网格检查、接缝评分与四视图 |
| `patch_model` | 对当前模型做变体操作：recolor / remove / override / add / addTo / scale（一次 undo） |
| `get_model` | 读取当前文档为 spec 或 Dust3D XML |
| `render_views` | 正交 front / back / left / right / top / bottom 与三分之四视图，可显示骨骼或接缝标记 |
| `inspect_model` | lint、网格检查（pieces / watertight / slivers / symmetry / size）、接缝、rig 权重、clip 运动检查 |
| `check_seams`、`tune_seams` | 给每个合并接缝打分（含特写）；自动微调连接节点改善接缝 |
| `list_rigs`、`render_animation` | 列出 rig 类型 / 骨骼 / 动画类型与参数；渲染某段动画帧条 |
| `export_file`、`open_file` | 写出 `.glb`（网格 + 贴图 + rig + 全部动画）或 `.ds3`；打开磁盘上的 `.ds3` |
| `new_document`、`undo`、`redo` | 新建空文档；撤销 / 重做 |

### 环境变量

| 变量 | 默认 | 说明 |
|------|------|------|
| `DUST3D_WEB_URL` | `https://dust3d.tarwin.art` | `open_editor` 打开的 Dust3D Web 地址（自托管填自己的 URL） |
| `DUST3D_WEB_PORT` | `41783-41790` 中首个空闲端口 | 固定监听端口（多会话共享时用） |
| `DUST3D_WEB_ORIGINS` | 空 | 额外允许连接的页面来源（逗号分隔，用于自托管站点） |

## 3. 根据三视图制作低模（ComfyUI MOSS 三视图 → Dust3D）

低多边形角色 / 小怪 / 道具的标准素材工作流：先用 [ComfyUI](../ComfyUI/README.md) 的 MOSS 模型生成三视图参考图（正面 / 侧面 / 背面），再在 Dust3D 里按三视图塑形、绑骨并导出。

> **前提**：三视图只是给**人 / 具备视觉能力的模型**看的造型参考——Dust3D 桌面批处理与 Web MCP 都不接收参考图作为输入（Web MCP spec 的 `image` 字段是部件**贴图**，不是三视图）。纯文本模型只能依据文字描述建模，不能自动图生 3D。

### 步骤 1：生成三视图（ComfyUI MOSS）

详见 [`../ComfyUI/README.md`](../ComfyUI/README.md) 第 3 节。推荐 `--preset turnaround`（内置正交三视角模板，默认 `1024×576`，并写 `.prompt.txt` 生成记录）：

```powershell
node Tools/Cli/ComfyUI/gen_image.mjs --preset turnaround `
  --prompt "chunky stone golem with mossy shoulders, low poly game monster" `
  --seed 42 `
  --out GamePrograms/<工程>/assets/generated/models/monster-turnaround.png
```

建议同一 prompt 换 2~4 个 seed 各出一张，选三视图比例与朝向最一致的一张；把提示词 / 种子 / 模型 / 日期记进目标工程的 `docs/ASSETS.md`。

### 步骤 2：Dust3D 按三视图建模

**桌面版（参考图 Turnaround + 画管生成网格）**：

1. 启动 `%USERPROFILE%\tools\dust3d\dust3d.exe` 新建模型。
2. 在参考图 / Turnaround 入口导入参考图：用自带的裁图对话框（`Front View` / `Side View` / `Combined Preview`、`Swap Front/Side`）从三视图里分别裁出正面与侧面参考图；参考图支持叠加与透明度调节，用于对齐轮廓与比例。
3. 用「Draw a tube on reference image」在参考图上按轮廓绘制管线节点（或按三视图在 3D 视图里拖节点链），再用「Generate mesh from tubes」由管线生成低模网格；随后补部件、绑骨与程序化动画。
4. 保存 `.ds3` 源文件到 `GamePrograms/<工程>/assets/models/<name>.ds3`。

**Web MCP（具备视觉能力的模型读图写 spec 迭代）**：

1. 打开 Dust3D Web 标签页并开启 Agent（见第 2 节）。
2. 读取三视图后，`get_guide` / `get_example` 选最接近的示例骨架，按三视图写 JSON spec（比例、轮廓、部件分色与 `mirror` 对称）；可参考本目录示例 [`examples/gufeng_character.json`](./examples/gufeng_character.json)（按古风短装女修三视图编写的 56 部件 spec）。
3. `build_model` 生成 → `render_views` 对照三视图检查各视角 → `inspect_model` / `tune_seams` 修网格与接缝，通常 2~4 轮。
4. `export_file` 把 `.glb` 写到 `GamePrograms/<工程>/public/models/<name>.glb`（`.ds3` 写到 `assets/models/` 保留可编辑源文件）。

**建模时就要注意的约束**：

- **对称与绑骨**：优先左右对称造型；`mirror: true` 的部件不能跨 `x = 0` 中线（否则产生非流形边）；绑骨用 `list_rigs` 选 rig，用 `render_animation` 与 `inspect_model` 检查权重与 clip 运动。
- **坐标与尺寸**：Dust3D 为 `+Y up`、`+Z forward`、`+X 角色左侧`；动画参数按最大尺寸约 `1.0` 标定，建模时保持这一量级（rigged 模型自动落地，未绑骨模型需自行对齐脚底到 `y = 0`）。
- **材质**：部件 `color` 分区会烘成导出贴图；`metallic` / `roughness` / `emissive` 也会写入材质贴图。

### 步骤 3：导出、体检并落回游戏工程

```powershell
# 桌面版 .ds3 → GLB（在仓库根执行）
node Tools/Cli/Dust3D/gen_dust3d_asset.mjs `
  --input GamePrograms/<工程>/assets/models/monster.ds3 `
  --out GamePrograms/<工程>/public/models/monster.glb

# 导出后体检（三角面预算 / 贴图内嵌 / 骨骼动画 / 包围盒）
node Tools/Cli/Dust3D/glb_check.mjs `
  --input GamePrograms/<工程>/public/models/monster.glb --max-tris 3000
```

交付前清单：

- `glb_check.mjs` 报告：在三角面预算内（低模角色 / 小怪常规定 1000~3000，道具 500~1500）、无外部贴图依赖、包围盒尺寸与落地（Y min ≈ 0）符合预期；`--max-tris` 超预算时退出码为 1。
- `render_views` 四视图与三视图对照一遍；有动画时看 `render_animation` 帧条。
- 把模型路径登记到目标游戏工程（例如工程的 `docs/ASSETS.md` 或数据配置），并在游戏里实际加载确认朝向 / 尺度 / 材质；缺失时按工程约定回退程序化几何。
- 发布前人工过目 AI 生成素材，许可按模型 license 确认。

**风险与限制**：

- `.ds3` 里参考图路径可能是绝对路径，工程搬家后需在 Dust3D 里重新加载参考图。
- 生成前先启动 ComfyUI（`run_nvidia_gpu.bat`）；Web MCP 需保持 Dust3D Web 标签页打开并开启 Agent、首次允许本地网络设备。

产物归属约定：三视图参考图 → `<工程>/assets/generated/models/`；`.ds3` 源文件 → `<工程>/assets/models/`；游戏读取的 `.glb` → `<工程>/public/models/`。工具目录不留素材产物。

## 示例：古风短装女修低模（`examples/gufeng_character.json`）

[`examples/gufeng_character.json`](./examples/gufeng_character.json) 是根据参考三视图
`D:/Program/ComfyUI_windows_portable/ComfyUI/output/gufeng_turnaround_shorts_00001_.png` 编写的 Dust3D Web spec（56 个部件：
合并身体 + 分层 Uncombined 头发 / 五官 / 抹胸 / 短裤 / 腰封 / 玉佩 / 水袖 / 蕾丝袖口 / 短靴），可直接用于 `build_model`：

```text
# 1. Dust3D Web MCP：在已连接 Agent 的标签页里构建（返回 lint / mesh / seams 与四视图）
build_model { "path": "Tools/Cli/Dust3D/examples/gufeng_character.json", "mode": "replace" }
render_views { "views": ["front", "left", "back", "three_quarter"], "size": 512 }

# 2. 取回 Dust3D snapshot XML（在已连接标签页里 get_model { "format": "xml" }，保存为 gufeng_document.xml）
# 3. 用本目录包装器经 Dust3D 桌面版批量导出 GLB（避免依赖浏览器导出）：
node Tools/Cli/Dust3D/gen_dust3d_asset.mjs --xml gufeng_document.xml `
  --out GamePrograms/yujian-arena/public/models/gufeng-girl.glb
```

> 注：`-paste-xml` 路径会忽略 XML 中的 canvas origin 并重新居中，若模型使用 `mirror: true` 部件，mirror 平面可能偏移。
> 本次产出改为对桌面版生成的 `.ds3` 将 `canvas originX/Y/Z` 校正回 Web snapshot 的值（`0.276 / 1.134 / 0.6838`）后用 `-input`
> 方式打开导出，已校验 GLB bbox `0.3511 × 0.9983 × 0.1651` 与 Web 构建一致。

产物（已在 `GamePrograms/yujian-arena/`）：

- `public/models/gufeng-girl.glb`（1.47 MB，13,570 三角面 / 6,940 顶点，单材质烘焙贴图）
- `assets/models/gufeng-girl.ds3`（88 KB，Dust3D 可编辑文档，已校正 origin）
- `docs/concept/dust3d-gufeng-girl-turnaround.png`（Dust3D Web 四视图预览）

## 输入 / 输出与副作用

| 项 | 内容 |
|----|------|
| 输入（桌面包装器） | `.ds3` 或 Dust3D snapshot XML + 显式 `--out` 路径 |
| 输入 / 输出（`glb_check.mjs`） | 输入一份 `.glb`；输出控制台中文体检报告（`--json` 输出 JSON），不写文件；`--max-tris` 超出时退出码 1 |
| 输出（桌面包装器） | `--out` 指定的 `.glb` / `.fbx` / `.obj`（父目录自动创建） |
| 副作用（桌面包装器） | 启动 Dust3D 批量子进程；子进程 cwd 为临时目录并在结束后清理，不污染仓库；仅写输出文件 |
| 输入 / 输出（Web MCP） | 输入 JSON spec / 变体操作 / 文件路径；输出 spec、XML、视图图片、检查与接缝报告、`.glb` / `.ds3` 文件 |
| 副作用（Web MCP） | 监听 `127.0.0.1:41783-41790` WebSocket；连接并修改浏览器 Dust3D Web 标签页里的文档（每步可 undo）；`open_editor` 会打开默认浏览器；`export_file` 写工作目录内文件 |

## 限制

- Dust3D 的 Web MCP 是**第三方伴生服务**（非 Dust3D 官方仓库产出），依赖 Dust3D Web 标签页保持打开并开启 **Agent**；只启动 MCP 服务而不开标签页时，只有 `get_guide` / `get_example` 等本地工具可用，建模与导出会等待连接。
- 浏览器标签页与 MCP 服务通过 `127.0.0.1` 本地 WebSocket 相连；Chrome 首次可能弹出“访问本地网络设备”权限提示，需要允许。
- Dust3D Web 的 spec 不支持上游 game-kit 扩展键（equipment slot 网格、posed clips、clip events、三角面预算等会被忽略并报告）。
- 桌面版批量导出仅支持 `.glb` / `.fbx` / `.obj` 输出；不显示窗口，无法用 CLI 编辑参数，复杂建模请用 GUI 或 Web MCP。
- Dust3D 面向低模 / 程序化造型与自动绑骨，不适合高精度硬表面（用 [Sculta](../Sculta/README.md) / Blender）或写实大模型。
- 许可：Dust3D 本体及 `dust3d-web-mcp` 均为 MIT；`dust3d-web-mcp` 的 spec 格式与指南改编自上游 Dust3D `tools/agent_modeling`（MIT）。
