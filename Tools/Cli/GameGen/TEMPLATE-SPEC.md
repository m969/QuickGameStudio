# GameGen 模板规范 v1

`templates/<模板名>/` 的**细则唯一真相源**。

> **上位约束**：仓库根 [`rules.json`](../../../rules.json) 的 **R-013 / R-014 / R-015** 三条硬条款钉住了
> 「必须有五层 + 单向依赖」「kernel / present 必须纯净」「改模板必须过 `template_spec_check`」。
> 本文件是那三条的展开细则，冲突时以 `rules.json` 为准。

本文件只写规范，不解释某款具体玩法；模板怎么落地、生成器怎么复制，看 [`README.md`](./README.md)。

条款分级沿用仓库 `rules.json` 的约定：**硬性** = 违反即模板不合格；**建议** = 偏离时在模板 README 里写明理由。

参考来源：`C:/MOGameFactory/GameProject`（灵墟·宗门录）的 kernel / present / render / client / server 五层实践与 `docs/ARCHITECTURE.md`。差异已在 §12 列出。

---

## 1. 目录结构（硬性）

每个模板必须给出这五层 + 一份架构说明，缺一层即不合格：

```
src/
  kernel/      ① 规则内核
  present/     ② 表现层
  render/      ③ 渲染层
  client/      ④ 客户端入口
  server/      ⑤ 服务端
docs/
  ARCHITECTURE.md
package.json
tsconfig.json
vite.config.ts
index.html
README.md
```

- 每层至少一个 `.ts` 文件；层内文件按职责拆，不建空目录（空层等于没这层）。
- 文件名 camelCase；类型定义跟随所在层，不建全局 `types.ts` 垃圾篓。
- **语言统一 TypeScript**，`tsconfig` 必须开 `strict` 与 `allowImportingTsExtensions`，见 §9。

## 2. 依赖方向（硬性）

```
client ──▶ render ──▶ present ──▶ kernel
   └────────────────────────────────▶ kernel
server ──────────────────────────────▶ kernel
```

| 允许 | 禁止 |
|------|------|
| `render` import `present` / `kernel` 的类型 | `kernel` import 任何其他层 |
| `present` import `kernel` | `present` import `render` |
| `client` import 全部 | `render` import `client` |
| `server` import `kernel` | `server` import `render` / `present` |

理由：`server` 一旦引到 `render` 就等同于把 three 拖进 node 进程；`kernel` 一旦引到上层就无法脱离浏览器验证。

## 3. 各层职责与禁令（硬性）

### ① `kernel/` 规则内核

- **装**：世界数据、数值表（`config.ts`）、纯函数规则、随机数、快照与摘要。
- **禁**：`three`、`document`/`window`、`Math.random`、`Date`/`performance`/`setTimeout`、`fetch`、`async`/`await`、`localStorage`。
- 时间只能由调用方通过 `step(world, dt)` 传入，内核不知道“现在几点”。
- 必须导出 §4 的六个入口。

### ② `present/` 表现层

- **装**：`world → view model` 的纯数据变换——插值、等距/透视投影参数、HUD 数值、飘字与粒子队列。
- **禁**：`three`、任何 DOM API、随机、时钟、网络。
- 入口固定为 `new Presenter()` + `consume(events)` / `update(dt)` / `frame(cur, prev, alpha, opts) → vm`。

### ③ `render/` 渲染层

- **装**：唯一碰渲染 API 与 DOM 的层。3D 模板用 `three`，2D 模板用 `Canvas2D`。
- **禁**：任何玩法规则（金币结算、胜负判定、合法性校验都属 kernel）、直接 import `kernel` 的规则函数来计算结果（可读类型）。
- 入口固定为两个工厂函数：
  ```ts
  createScene(canvas) → { resize(w, h), render(vm, dt), dispose() }
  createHud()          → { update(vm, dt) }
  ```
- 资产加载与**失败回退**都在这一层完成，见 §7。

### ④ `client/` 客户端入口

- **装**：`index.html` 指向的启动脚本、输入采集（→ intent）、固定步长循环、把 vm 交给 render。
- **禁**：直接改 world 字段（一切改动走 `applyIntent`）、写玩法规则。
- 允许 `document` / `requestAnimationFrame` / `performance` / `fetch`。
- 客户端进程内默认跑一份本地世界（开发期单进程），`?net=server` 时切到服务端权威，见 §9。

### ⑤ `server/` 服务端

- **装**：权威世界（**复用同一份 `src/kernel`**）、固定步长推进、快照流、静态托管。
- **禁**：`three`、DOM、复制一份规则实现。
- 接口固定：
  ```
  GET  /api/stream?sid=   SSE：hello（地图/初始化）→ snapshot（≤15 Hz，含 events）
  POST /api/input?sid=    单条 intent，与服务端 applyIntent 同构
  GET  /api/health        { tick, players, time }
  ```
- 出口固定为 `createAppServer({ root, serveStatic })` → `{ listen(port, host), close() }`，让 `scripts/dev.js` 与 `src/server/index.ts` 复用同一个 app。

## 4. 内核契约（硬性）

```ts
createWorld(opts: { seed: number }): World          // 全部字段可 JSON 序列化
applyIntent(world: World, intent: Intent): void     // intent 必须可序列化，带 type 字段
step(world: World, dt: number): void                // 固定步长推进
drainEvents(world: World): GameEvent[]              // 取出本帧事件，取完清空
snapshot(world: World): Snapshot                    // 网络/表现用的浅视图，不含大块静态数据
hashState(world: World): string                     // 逐 tick 摘要，用于复现对拍
```

- `World` 必须满足 `hashState(JSON.parse(JSON.stringify(world))) === hashState(world)`。
- 地图/静态配置只在握手时发一次，`snapshot` 里不重复携带。
- 事件由内核产出（建造完成、金币不足、达标……），`present` 消费成特效，`render` 不自己判规则。

### 相机 / 投影公式（硬性，3D 固定俯视模板适用）

固定俯视模板的相机位置**只能由公式给出**，禁止手调偏移量：

```ts
// 严格 45° 等距：水平偏移 = 高度 / √2，因此 hypot(dx, dz) === camera.y - lookAtY
const h = cameraHeightFor(aspect);          // 见 present/camera.ts
position = { x: target.x + h / Math.SQRT2, y: target.y + h, z: target.z + h / Math.SQRT2 };
```

- 公式放在 `present/`（纯函数，如 `cameraPose(target, height)`），`render` 只应用结果。
- 竖屏/横屏差异只允许体现在 `cameraHeightFor(aspect)` 一处，其它地方不再按比例调参。
- 这条同时是视觉正确性的判定式：`Math.hypot(dx, dz)` 必须恒等于 `camera.y - target.y`。

2D 模板不适用相机条款，但**投影同样归 `present`**：世界坐标 → 画布像素只在一个函数里实现（如 `projectionFor` / `worldToScreen`），
`render` 做点击拾取时反向调用 `screenToWorld`，禁止在渲染层另写一套换算。

### 对象池与实例化（硬性）

- 同种物体同时出现 **> 32 个**时，必须用 `InstancedMesh` 或按 kind 分池复用，禁止每帧 `new Mesh`。
- 一次性特效（飘字、火花）也用固定容量池 + 生命周期，不随事件无限增长。
- 池的容量写进 `kernel/config.ts` 或 `render/palette.ts` 常量，不散落在逻辑里。

## 5. 时间与帧（硬性）

- `kernel/config.ts` 定义 `TICK_HZ = 30` 与 `DT = 1 / TICK_HZ`，全工程只认这两个常量。
- `client` 用累加器推进：`acc += dt; while (acc >= DT) { step(world, DT); acc -= DT }`，`alpha = acc / DT`。
- 渲染一律用 `alpha` 在 `prev` / `cur` 之间插值，**禁止**用可变 `dt` 直接改世界。
- 单帧 `dt` 上限 `0.05`（切标签页回来时不跳）。
- 服务端按自己的 `TICK_HZ` 推进，与客户端帧率无关。

## 6. 随机与确定性（硬性）

- 随机只能来自 `world.rng`（mulberry32 一类，状态可 JSON 序列化），禁用 `Math.random`。
- 布局、掉落、刷点、bot 决策全部走 `rng`，保证“同 seed + 同意图流 ⇒ 同 `hashState()`”。
- 需要“每次都不一样”的入口（首局种子）由 `client`/`server` 在创建世界时给，内核不自取。

## 7. 资产与美术

### 资产约定（硬性）

- 模型放 `public/models/<name>.glb`；`catalog` 或 `config` 里声明路径，**内核只存 id 与逻辑尺寸，不存 URL**。
- 建模比例：**1 格 = 1 世界单位**；底面贴 `y = 0`；朝向 `-Z`；单文件建议 ≤ 200 KB。
- 加载失败**必须**回退到程序化几何（`render` 层负责），不得让缺资产导致黑屏。

### 默认美术风格（建议）

沿用参考工程的取向，改动需在模板 README 说明：

- 圆角方块拼装（`RoundedBoxGeometry`）+ 纵向渐变顶点色，`MeshStandardMaterial` roughness ≈ 0.95 / metalness = 0。
- `NoToneMapping` 保持纯色不发灰；软阴影 + 接触阴影贴片给重量感。
- HUD 用 DOM，不把文字画进 3D（屏幕坐标投影到 DOM 层）。

## 8. 文档（硬性）

- `docs/ARCHITECTURE.md`：数据流图、五层职责、内核契约签名、已知取舍。模板自带，生成时原样复制。
- 模板 `README.md` 必须有一节 **「架构决策 → 条款对应」** 表：每条实现决定映射到本规范的具体条款（或说明为何偏离），让人不必读完代码就能审。
- 每个源文件头部写清：**定位 / 输入 / 输出 / 副作用**（注释即文档）。
- `README.md`：定位、启动、构建、操作、目录表、限制。

## 8.5 竖屏 UI 约定（硬性，竖屏模板额外适用）

- 根容器用 `100dvh`（不用 `100vh`，避免移动端地址栏顶掉底部操作区），四周留 `env(safe-area-inset-*)`。
- 分区固定：顶部 HUD（数值 + 进度）／中间可点区域（场景）／底部操作区（卡片按钮）。**操作区不得压住可点地图**，两者用 `grid` 分行而不是绝对定位叠放。
- 任何弹层必须能用 `Esc` 或点遮罩关闭，且弹层出现时屏蔽底层点击。
- 主操作按钮为胶囊形（`border-radius: 999px`），最小可点尺寸 `44×44` CSS 像素。
- 触摸环境下 `touch-action: none` 只作用于画布，不对整页生效（否则滚动与缩放被彻底掐死）。

## 9. 构建入口与脚本（硬性）

`package.json` 固定提供：

| 脚本 | 内容 | 说明 |
|------|------|------|
| `dev` | `vite` | 单进程开发，客户端跑本地世界 |
| `build` | `tsc && vite build` | 出静态 `dist/` |
| `preview` | `vite preview` | 预览构建产物 |
| `serve` | `node src/server/index.ts` | 双进程：权威服务端 + 静态托管 |
| `typecheck` | `tsc --noEmit` | 替代语法检查，作为提交前门禁 |

- **不提供 `test` / `simulate`**：本仓规则禁止测试代码与测试流程，模板不预置。
- `tsconfig.json` 必须开：`strict`、`noUnusedLocals`、`noUnusedParameters`、`noEmit`、`allowImportingTsExtensions`。
- **所有相对 import 带 `.ts` 扩展名**：Vite 与 node 的 TS 类型擦除都能直接解析，服务端可零依赖运行（node ≥ 22.18）。
- TS 只用可擦除语法：**禁 `enum`、`namespace`、参数属性、装饰器**（node 直接跑 `.ts` 不支持它们）。

## 10. 最小可玩闭环（硬性）

模板本身必须可玩：`npm install && npm run dev` 打开就是一个完整循环（输入 → 规则 → 表现 → 渲染 → 结算 → 重开）。
不允许“只有分层骨架、画面不动”的模板——模板是别人的起点，起点必须能跑。

## 11. 校验

静态检查交给脚本（把本节条款变成可执行断言）：

```powershell
node Tools/Cli/GameGen/template_spec_check.mjs game-3d   # 单个模板
node Tools/Cli/GameGen/template_spec_check.mjs --all     # 全部模板
```

覆盖 10 项：五层目录与文件、kernel/present 无 three 与 DOM 与随机源与时钟、依赖方向、六个契约入口、
相对 import 带 `.ts`、`package.json` 脚本集合、tsconfig 四个开关、`docs/ARCHITECTURE.md`、README 的决策表、
`index.html` 指向 `src/client/main.ts`。

脚本覆盖不了的，改完模板必须手工过一遍：

1. `npm run typecheck` 通过。
2. `npm run dev` 能玩（画面动、输入有反应、结算能重开）。
3. `npm run build && npm run serve`，`?net=server` 能连上且操作生效（服务端 `score` / `health` 有变化）。
4. `docs/ARCHITECTURE.md` 与实际实现一致。

## 12. 与参考工程的差异（有意为之）

| 项 | 参考工程 | 本规范 | 原因 |
|---|---|---|---|
| 语言/构建 | 纯 JS，import map 直跑 ESM，无打包器 | TypeScript + Vite | 内核契约靠类型约束；且与既有模板一致 |
| 测试 | `test/*.test.js` + `scripts/simulate.js` | **不提供** | 本仓 [`docs/CODING-STANDARDS.md`](../../../docs/CODING-STANDARDS.md) 禁止测试代码与测试流程 |
| 多区域 | `kernel` 内三区域（city/sect/wild） | 单场景；需要时在 `kernel` 内加 `zone` 字段 | 小游戏先做单场景，加区域不改分层 |
| 代码校验 | `node --check` 逐文件 | `tsc --noEmit` | TS 的静态检查已覆盖语法与类型 |

## 13. 迁移状态

| 模板 | 五层重构 | `template_spec_check.mjs` |
|------|----------|---------------------------|
| `game-3d` | ✅ 已完成 | ✅ 10/10 通过 |
| `game-2d` | ✅ 已完成 | ✅ 10/10 通过 |

旧结构（`src/game.ts` + `src/input.ts` + `src/main.ts` 平铺）的工程不再维护：
出现改不动的问题时按模板重新生成，不手工迁移。
