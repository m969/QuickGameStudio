# Packages

外部依赖的**源码副本槽位**：以完整代码形式入库，供工具与游戏工程直接引用，不依赖包管理器现拉。

当前成员登记在 [`manifest.json`](./manifest.json)。

> 需要**本仓库还没装**的库或工具？先去生态索引 [GameStudioCatalog](https://github.com/m969/GameStudioCatalog) 的表格里找：
> 看中之后按「整份源码副本」拉进本目录并在 `manifest.json` 登记，不要用包管理器只拉引用。

## manifest 字段

`Packages/manifest.json` 是依赖槽的**唯一真相源**。每个条目的字段：

| 字段 | 含义 |
|------|------|
| `url` | 上游仓库地址 |
| `purpose` | 一句话说明「这是什么」，选型时先读它，不必进目录 |
| `use` | 「适合用来做什么」，写具体场景而不是形容词 |
| `form` | `app` = 可运行演示项目；`library` = 可被引用的代码库 |

`QuickStudioHub` 的依赖槽会把 `purpose` / `use` / `form` 直接列出来；旧版「`名 → URL` 字符串」格式仍兼容读取。

## 副本来源与同步

| 副本 | 来源 | 来源提交 | 同步方向 |
|------|------|----------|----------|
| `SkillPlayground/`（仓库根） | <https://github.com/m969/SkillPlayground.git> | `a182157` Add melee slash skill demos | 上游 → 本仓 |
| `SkillPlayground/SkillFlow/` | <https://github.com/m969/SkillFlow.git> | `9f900e9` | 上游 → 本仓 |
| `SkillPlayground/VFXTweens/` | <https://github.com/m969/VFXTweens.git> | `4947e2a` | 上游 → 本仓 |
| `pixel-vfx-codex/` | <https://github.com/888wing/pixel-vfx-codex.git> | `7636ee6` | 上游 → 本仓 |
| `Pixel-Art-Prototyping-CC0-Collection/` | <https://github.com/PixelRubro/Pixel-Art-Prototyping-CC0-Collection.git> | `16c69ce` | 上游 → 本仓 |

## 能力速查（新增工程时先看这里）

| 副本 | 是什么 | 适合用来做 | 技术形态 |
|------|--------|-----------|----------|
| `SkillPlayground/` | 技能特效的**实验场**（一组可运行 demo） | 抄视觉/手感、找「别人怎么做的」参考 | Vite + Three.js（SkillDemo 还带 Tauri 打包） |
| `SkillPlayground/SkillFlow/` | **技能 / 战斗流程解释器**：把技能写成可序列化的节点图，无状态 tick 推进 | 技能系统、连招、buff 流程、CD、事件等待（WaitEvent / Timeout / CancelScope） | C# 库 + ES module（npm 名 `@m969/game-skillflow` 1.0.0），零第三方依赖、不读系统时钟 |
| `SkillPlayground/VFXTweens/` | **代码 + 缓动组合的特效模板库** | 冲击环、地面波纹、弧形斩击这类程序化特效 | Unity 编辑器编参数 → 导出 JSON → Three.js 运行时播放（`vfx-tweens` 0.1.0） |
| `pixel-vfx-codex/` | **138 个像素风特效的参考库与调参站**：64 个经典技能特效 + 28 个原创必杀技 + 10 个群体法术 + 12 个十百千万规模法术 + 12 个反转法术 + 12 个附魔 / 召唤武器 | 做像素风技能特效时抄视觉、时间轴、色阶与命中反馈；借鉴 `engine/pxfx.js` 与 `fx/*.js` 实现；复制 Canvas / Three.js / Godot / Unity 的复刻 prompt | 静态站点 + 原生 ES module（零运行时依赖，Node 18+ 工具可选） |
| `Pixel-Art-Prototyping-CC0-Collection/` | **CC0 像素角色与原型素材合集**：Treasure Hunters 主角 Captain Clown Nose 带剑 / 空手全套动作（待机、跑、跳、落、受击、死亡、三段攻击、空中攻击、掷剑 + 剑特效）、The Crusty Crew（Crabby / Fierce Tooth / Pink Star）、商船 / 海盗船 / 棕榈岛 / 宝藏 / 陷阱 / 木纸风 UI，附 `.aseprite` 源文件；另有俯视图块模板、道具与手柄 UI 图 | 2D 像素游戏的角色动画、敌人、场景贴图、原型 UI；直接取 PNG 序列帧或参考 Aseprite 工程 | 约 1200+ 张 PNG 序列帧 + 21 个 `.aseprite` 源文件 + 少量图块 / UI 图（共 1233 文件、约 3.7M） |

**怎么用**：直接 `import` 仓库里的源码路径，不要走 npm 装（`Packages/` 的意义就是源码在库里）。
依赖方向单向：**游戏工程 / 工具 → `Packages/`**，`Packages/` 里的副本不认识任何游戏工程。

**选型提醒**（这三条能省掉重复造轮子）：

- 要做「技能/连招/流程控制」→ 先看 `SkillFlow` 的节点类型，别自己写状态机。
- 要做「技能特效」→ 先看 `VFXTweens` 已覆盖的范围（冲击环 / 地面波纹 / 弧形斩击），再决定自己画。
- 要做像素风技能特效 → 先看 `pixel-vfx-codex` 的 138 个特效、三相机对照与各引擎 prompt，可直接参考 `engine/pxfx.js` 的软件光栅化规则。
- 要做 2D 像素角色与场景素材 → 先看 `Pixel-Art-Prototyping-CC0-Collection` 的 Treasure Hunters 全套动作序列帧、The Crusty Crew 与 Aseprite 源文件。
- 要看「一个技能从头到尾长什么样」→ `SkillDemo` 有 17 个模板（蓄力地面冲击、格挡反击、连射飞弹、冰晶箭幕、疗愈脉冲、疾风突进…）。

### 同步记录

| 日期 | 副本 | 从 → 到 | 变化 |
|------|------|---------|------|
| 2026-10 | 三者一起 | — | 首次入库（扁平化为 `Packages/SkillPlayground/`） |
| 2026-10 | `SkillFlow` | `cc77501` → `b51c6de` | **去掉 32.32 定点（BigInt）计时，改用 `float` 秒数累计**；C# 侧同步去掉 `TrueSync.FP` 依赖。12 个文件、+95/−131 行 |
| 2026-12 | `SkillFlow` | `b51c6de` → `9f900e9` | 新增可运行示例 `samples/Game.SkillFlow.QuickStart/`（控制台程序，演示流程生命周期 / 事件等待 / 效果分发）。5 文件、+409/−1 行 |
| 2026-12 | `pixel-vfx-codex` | — → `7636ee6` | 首次入库：138 个像素风特效定义、三相机软件光栅化引擎、prompt 生成与 sprite sheet 导出工具；178 个文件 |
| 2026-12 | `Pixel-Art-Prototyping-CC0-Collection` | — → `16c69ce` | 首次入库：CC0 像素原型素材合集（Treasure Hunters 全角色动作序列帧 + Aseprite 源文件 + 图块/道具/UI）；1233 个文件、约 3.7M，剔除 `.DS_Store` |

> 已知问题（保留上游原样，未擅自修改）：`9f900e9` 把 `Game.SkillFlow/API-REFERENCE.md` 里的示例链接改成了
> `../samples/Game.SkillFlow.QuickStart/`，但该文件在 `Game.SkillFlow/` 下，正确相对路径应是 `../../samples/...`，
> 所以副本里这一处链接点不开。要修请到上游改，再同步下来。

> 注意：`b51c6de` 之后 SkillFlow **不再提供确定性定点时间**。若游戏内核要求"同输入 ⇒ 逐位相同"（例如联机回放对拍），
> 需要在调用方自己做定点化，或改用 `hashState()` 这类只比状态的摘要。

**扁平化说明**：三者在上游本是三层独立仓库（嵌套克隆）。为满足"整份源码副本入库"，其各自的 `.git` 已删除，合并为本仓库的普通目录；因此**不再保留上游历史**，也无法直接 `git pull` 更新。

## 更新流程

1. 在上游对应仓库拉到目标提交。
2. 覆盖本目录下对应子目录（保留本文件与 `manifest.json`）。
3. 更新上表的「来源提交」，并在提交信息里写清从哪个提交升到哪个提交。

## 已剔除的构建产物

原始克隆约 11G，其中绝大部分是生成物，入库前已排除（由根 `.gitignore` 覆盖）：

| 路径 | 体积 |
|------|------|
| `SkillPlayground/SkillDemo/src-tauri/target/` | 4.4G（Rust 编译产物） |
| `SkillPlayground/VFXTweens/PlayRuntime/src-tauri/target/` | 5.5G（Rust 编译产物） |
| 各 `node_modules/` | 191M |
| 各 `bin/`、`obj/`、`dist/`、`Temp/` | 其余 |

实际入库约 15M / 241 个文件（`SkillPlayground` 副本）；`pixel-vfx-codex` 副本约 4.2M / 178 个文件，含完整 `engine/`、`fx/`、`docs/` 与 `README`；`Pixel-Art-Prototyping-CC0-Collection` 副本约 3.7M / 1233 个文件，整包保留 PNG 序列帧与 `.aseprite` 源文件。首次使用前按各子工程的 README 重新 `npm install` / `cargo build` 即可。
