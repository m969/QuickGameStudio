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
| [PlayStudio](./Apps/PlayStudio/) | Apps | 试玩台：按设备预设的逻辑分辨率试玩游戏工程（等比缩放 + 安全区参考线） | 通用 | `cd Tools/Apps/PlayStudio && npm run dev`（或双击 `start-dev.cmd`） | 原型 |
| [QuickStudioHub](./Apps/QuickStudioHub/) | Apps | 仓库装配工作台：三槽位总览、注册表漂移检测、索引表校验与派生 | 通用 | `cd Tools/Apps/QuickStudioHub && npm run dev`（或双击 `start-dev.cmd`） | 原型 |
| [StoryStudio](./Apps/StoryStudio/) | Apps | 剧本工作台（游戏栈实现）：节点树 / 节点表单 / 校验 + 实时试玩，读写 xiuxian-story 的 public/data/story.json，校验与试玩直接复用游戏内核 | 专用 · xiuxian-story | `cd Tools/Apps/StoryStudio && npm run dev`（或双击 `start-dev.cmd`） | 原型 |
| [StudioLauncher](./Apps/StudioLauncher/) | Apps | 启动器：本地游戏（GamePrograms/manifest.json）与本地编辑器（Tools/Apps）卡片列表，一键启动/停止（子进程独立存活）、打开与跳转 EditorStudio/PlayStudio；模板商城拉远程索引、把成品工程整包 zip 安装成新工程 | 通用 | `cd Tools/Apps/StudioLauncher && npm run dev`（或双击 `start-dev.cmd`） | 原型 |
| [TuningEditor](./Apps/TuningEditor/) | Apps | 数值工作台（游戏栈实现）：22 个参数摆成 3D 卡片板，点选拖动调值，写回工程的 data/tuning.json | 专用 · xiuxian-dungeon | `cd Tools/Apps/TuningEditor && npm run dev`（或双击 `start-dev.cmd`） | 原型 |
| [GameGen](./Cli/GameGen/) | Cli | 小游戏工程生成器：把 templates 下的五层骨架（2D / 3D）铺成 GamePrograms 下的可跑工程 | 通用 | `cd Tools/Cli/GameGen && node gen_game.mjs --name my-game` | 可用 |

<!-- gf:index:end -->

## 美术软件与 MCP（外部工具）

这些是**桌面软件 + 配套 MCP 服务器**，不是仓库内工程，因此**不进上面的 manifest 索引**
（`gf.mjs` 会校验 `path` 真实存在，外部软件没有仓内路径）。MCP 由使用者在自己的 MCP 客户端中配置，本仓库不内置客户端配置文件。

| 软件 | 用途 | 安装位置 | MCP 名 | 备注 |
|------|------|----------|--------|------|
| **Aseprite** | 像素画：图标 / 立绘 / 逐帧动画 / 图集 | `C:\Program Files\Aseprite\Aseprite.exe` | `aseprite` | 116 个工具；导出 PNG / spritesheet + JSON |
| **Blender 5.2** | 3D 建模与 GLB 导出（建筑 / 角色 / 场景） | `C:\Program Files\Blender Foundation\Blender 5.2` | `blender` | 需要 Blender 开着并启用 addon，端口 9877 |
| **Sculta** | 参数化 B-rep 硬表面（尺寸精确的设施 / 零件） | 由 npm `sculta-3d` 提供，无需桌面软件 | `sculta` | 输出 GLB/STEP/3MF/STL/OBJ/SVG + 四视图 PNG；不适合有机形 |
| **Krita 6.0.5** | 手绘 / 厚涂 / 背景插画（非像素） | `%LOCALAPPDATA%\Programs\Krita\bin\krita.exe` | `krita` | 配 **KritaPilot**（`pip install kritapilot`，98 个工具）；插件在 `%APPDATA%\krita\pykrita\kritapilot_plugin`，桥接端口 5679，工作目录 `~/KritaMCP` |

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
- 用哪个：像素 → Aseprite；3D → Blender；精确硬表面 → Sculta；**手绘/厚涂/背景插画 → Krita**。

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
