<h1 align="center">
  <img src="./docs/assets/qgs-logo.png" alt="QuickGameStudio" width="380" />
</h1>

**快速开发小游戏**的组装式工作台。

目标只有一个：把「想到一个玩法 → 屏幕上有东西能动 → 改到爽」的循环压到最短。玩法原型应该是分钟级的，不是一周工程期的。

框架本身只提供**槽位**与**契约**；装哪套小游戏工程、哪些工具、哪些依赖，由开发者自行决定，可随时装入、替换或移除。仓库不预设"必须有哪些成员"。

## 运行环境

- **Node.js ≥ 22.18**（服务端直接用 `node src/server/index.ts` 运行 TypeScript，依赖 Node 原生类型擦除）
- **npm**（各工具 / 游戏工程在自己的目录内安装依赖）
- 当前工具与启动脚本主要在 **Windows** 下验证（`start-dev.cmd` 使用 `%~dp0` 定位自身）；Node 脚本本身跨平台

## 界面预览

<img src="./docs/assets/playstudio-xiuxian-world.png" alt="问道九州 · PlayStudio 横屏试玩" width="820" />

《问道九州》：横屏固定 45° 俯视的修仙题材小服级 MMO 探索原型（示例游戏，五层结构 + SSE/POST 联机），上图通过 PlayStudio 的「横屏 844×390」预设打开。

<img src="./docs/assets/studiolauncher.png" alt="StudioLauncher 启动器" width="820" />

StudioLauncher：本地游戏与编辑器的卡片式入口，一键启停、打开与跳转试玩 / 编辑器。

<img src="./docs/assets/template-mall.png" alt="StudioLauncher 模板商城" width="820" />

模板商城：拉取远程模板索引，把成品工程整包 zip 安装为新的游戏工程。

<img src="./docs/assets/playstudio.png" alt="PlayStudio 试玩台" width="820" />

PlayStudio：按设备预设逻辑分辨率试玩游戏工程（示例为《岛屿工坊》）；设备框、安全区参考线、等比缩放。

<img src="./docs/assets/quickstudiohub.png" alt="QuickStudioHub 仓库装配工作台" width="820" />

QuickStudioHub：仓库装配工作台，查看三槽位装载、注册表漂移与索引表校验。

## 快速开始

```powershell
node Tools/Cli/GameGen/gen_game.mjs --name my-game                 # 2D 骨架（默认）→ GamePrograms/my-game
node Tools/Cli/GameGen/gen_game.mjs --name my-3d-game --template game-3d   # 3D 骨架
cd GamePrograms/my-game
npm install
npm run dev                                                        # 2D 打开 http://localhost:4330，3D 是 4331
```

骨架已经是可玩闭环（输入 → 规则 → 绘制 → 结算），采用五层结构（`kernel` / `present` / `render` / `client` / `server`），
改玩法从 `src/kernel/rules.ts` 与 `src/kernel/config.ts` 下手，层间契约见生成后的 `docs/ARCHITECTURE.md`。

工具入口：本地游戏 / 编辑器卡片式管理用 [`Tools/Apps/StudioLauncher`](./Tools/Apps/StudioLauncher/)；
仓库装配总览用 [`Tools/Apps/QuickStudioHub`](./Tools/Apps/QuickStudioHub/)；模板规范见
[`Tools/Cli/GameGen/TEMPLATE-SPEC.md`](./Tools/Cli/GameGen/TEMPLATE-SPEC.md)。

## 槽位与契约

| 槽位 | 装什么 | 契约（装进来的成员必须满足） |
|------|--------|------------------------------|
| `GamePrograms/` | 小游戏工程 | 可独立构建；自带构建入口（`package.json` / `*.csproj` / `*.slnx`） |
| `Tools/` | 制作工具 | 一目录一工程；自带 `README.md` 说明输入输出；定位目标工程用参数（`--project` / `--out` / `--data-dir`），不用跨目录相对路径 |
| `Packages/` | 外部依赖 | 保留整份源码副本或登记来源 URL；副本需标注来源与 commit |

`Tools/` 内部按**形态**再分一层（形态决定怎么构建运行）：`Apps/`（桌面 GUI）、`Editor/`（引擎内扩展）、`Cli/`（命令行脚本）、`Shared/`（工具间共享代码）。子目录按需创建，不预建空目录。

## 仓库结构

```
QuickGameStudio/
  GamePrograms/      槽位：装载的小游戏工程（五层结构，各自独立构建）
  Tools/             槽位：制作工具
    Apps/            本地 Web 工作台（vite + node，自带 README 与启动脚本）
    Cli/             命令行脚本（GameGen、gf.mjs 等）
  Packages/          槽位：外部依赖的整份源码副本
  docs/              仓库文档与资源
  rules.json         顶级规则条款的唯一真相源
  AGENTS.md          规则入口与导读（含 AI 协作者读取顺序）
```

## 小游戏的默认形态

不是硬约束，只是当前骨架的取向——省掉每次重新选型：

| 维度 | 取向 | 理由 |
|------|------|------|
| 技术栈 | 2D：Vite + TypeScript + Canvas 2D（零运行时依赖）；3D：Vite + TypeScript + three.js | 装完就能跑；不引引擎，改一行看一行 |
| 操作 | 键盘 + 指针拖拽同时支持 | 桌面试手感、手机直接开链接验证 |
| 交付 | `npm run build` 出纯静态 `dist/`，`base: "./"` | 丢到任意静态服务器即可分享，不必配后端 |
| 工程结构 | 五层：`kernel`（纯规则）/ `present`（world→vm）/ `render`（唯一碰渲染 API）/ `client` / `server` | 规则可脱离浏览器调数值；换渲染不动玩法；单进程开发、双进程上线同一份内核 |
| 代码量 | 每层一到两个文件，玩法集中在 `kernel/rules.ts` | 分层只为隔离，不为抽象；没有多余接口与基类 |

两个模板操作与玩法形状一致，只在维度上分叉——先用 2D 验证手感，需要立体表现再换 `--template game-3d`。

模板必须满足 [`Tools/Cli/GameGen/TEMPLATE-SPEC.md`](./Tools/Cli/GameGen/TEMPLATE-SPEC.md)（五层结构、内核纯净、固定步长、对象池、竖屏 UI 等硬条款），
改完用 `node Tools/Cli/GameGen/template_spec_check.mjs --all` 自检。要别的新形态，按同一规范加模板即可，不推翻现有槽位。

## 当前装载

不在本文件维护清单 —— 以注册表为准：

- 工具：[`Tools/manifest.json`](./Tools/manifest.json) → 索引表 [`Tools/README.md`](./Tools/README.md)
- 依赖：[`Packages/manifest.json`](./Packages/manifest.json) → 说明 [`Packages/README.md`](./Packages/README.md)
- 游戏工程：[`GamePrograms/manifest.json`](./GamePrograms/manifest.json) → 索引表 [`GamePrograms/README.md`](./GamePrograms/README.md)

## 规则与文档

| 文档 | 内容 |
|------|------|
| [`rules.json`](./rules.json) | 顶级硬条款（槽位契约、产物归属、模板五层与内核纯净性等），唯一真相源 |
| [`AGENTS.md`](./AGENTS.md) | 规则入口与读取顺序（面向人类与 AI 协作者） |
| [`Tools/README.md`](./Tools/README.md) | 工具目录划分、manifest 字段、准入规则 |
| [`GamePrograms/README.md`](./GamePrograms/README.md) | 游戏工程槽位规则与新建方式 |
| [`Packages/README.md`](./Packages/README.md) | 外部依赖副本来源、同步流程与能力速查 |
| [`docs/CODING-STANDARDS.md`](./docs/CODING-STANDARDS.md) | 通用编码规范（语言偏好、注释即文档、C#/Unity 兼容性、禁止测试代码等） |
| [`Tools/Cli/GameGen/TEMPLATE-SPEC.md`](./Tools/Cli/GameGen/TEMPLATE-SPEC.md) | 模板五层结构、内核契约、相机/时间/对象池/竖屏 UI 细则 |

## 装配

1. 把工程放进对应槽位（`GamePrograms/<名>/`、`Tools/<形态>/<名>/`、`Packages/<名>/`）。
2. 工具 / 依赖在对应 `manifest.json` 登记一条（字段含义见 [`Tools/README.md`](./Tools/README.md)）。
3. 在该目录写 `README.md`：定位、输入、输出、启动命令、限制。

小游戏工程用生成器铺，`README.md` 随之生成；之后按槽位规则在 `GamePrograms/README.md` 补一句定位与启动方式。

## 卸载

1. 删除目录。
2. 删除 `manifest.json` 中对应条目。
3. 全局搜索一遍工程名，清掉残留引用。

移除不需要动框架本身；框架里没有任何"必须存在的工具或依赖"。

## 约定

- 每个工程在自己的目录内自带构建入口，**仓库根不放统一构建脚本**。
- 工具槽的索引表由 [`Tools/gf.mjs`](./Tools/gf.mjs) 从 `Tools/manifest.json` 派生：`node Tools/gf.mjs docs` 重新生成、`--check` 校验。该脚本是**框架基础设施**，不计入工具槽。
- 工具不放进 `GamePrograms/`；游戏工程不反向依赖具体工具。
- 贡献流程与提交前自检见 [`CONTRIBUTING.md`](./CONTRIBUTING.md)。

## 交流群

QuickGameStudio 交流 QQ 群：**1078560731**

<img src="./docs/assets/qq-group.jpg" alt="QuickGameStudio QQ 群二维码：1078560731" width="280" />

扫码加入群聊，反馈问题、交流玩法与工具。

## 许可

本项目以 [MIT License](./LICENSE) 开源。

`Packages/` 中的外部依赖副本保留各自原有的许可证文件（见各副本目录下的 `LICENSE`），其版权归原作者所有。
