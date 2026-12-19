# 架构说明

本工程由 `Tools/Cli/GameGen` 的 `game-2d` 模板生成，遵循 `TEMPLATE-SPEC.md` 的五层结构。
本文说明 Hex 连阵的数据流、契约、AI 与在线房间模型，以及关键取舍；改动前先读这里，再读各文件头部的定位注释。

## 1. 数据流

### 本地模式（人机 / 本地双人）

```
        输入（指针 / 键盘）
              │ 按当前棋盘布局 click → scene.pickCell → index
              ▼
        ┌──────────────── ① kernel（纯数据 + 纯函数）────────────────┐
click ─▶│ applyIntent(world, {type:"place", index}) / swap / restart  │
        │ step(world, dt)     回合制只累计时间步数（保留固定步长契约）   │
        │ world: { size, cells, turn, phase, winner, winPath, ... }   │
        └───────────────────────────┬───────────────────────────────┘
                                    │ snapshot(world)（不含 events）
                                    ▼
        ┌──────────────── ② present（纯计算）───────────────────────┐
        │ Presenter.consume(events)   place / swap / restart 动画    │
        │ Presenter.update(dt)        表现时钟、动画寿命              │
        │ Presenter.frame(cur, prev, alpha, {width,height,hoverCell})│
        │   → ViewModel：布局 layoutFor / 格子 cells / 悬停 / 动画 / hud│
        └───────────────────────────┬───────────────────────────────┘
                                    │ vm
                                    ▼
        ┌──────────────── ③ render（Canvas2D + DOM）────────────────┐
        │ scene.render(vm)     画背景、边带、六边形格、棋子、淡入环、胜利线│
        │ scene.pickCell()     屏幕坐标 → 格子索引（调用 present 几何）   │
        │ hud.update(vm, meta) 顶栏 / 状态栏 / 等待与结算浮层 / 大厅     │
        └───────────────────────────────────────────────────────────┘
```

人机模式下 `client` 在轮到 AI 时调用 `kernel/ai.ts` 的 `chooseAiAction(world, difficulty)`，
把返回的 Intent 交给 `applyIntent`；不修改内核数据以外的任何东西。

### 在线模式（服务端权威房间）

```
浏览器 A / B / 观战者                         node 服务端（src/server）
  EventSource GET /api/stream?room&sid       roomHost.openStream
        ◀──── hello / snapshot（SSE） ────────── 广播：players + snapshot + events
  POST /api/input?room&sid                   roomHost.handleInput
        ──── place / swap / restart ─────────▶ 校验座位/轮次/合法性 → applyIntent → drainEvents → 广播
```

- 每个房间持有自己的一份 `World`，由服务端唯一修改；客户端只发意图、渲染服务端快照。
- 在线事件（place / swap / win / restart）随快照一起广播给所有连接（含观战者）。

### PinPlay 第三方接入（web_embed，可选）

```text
浏览器 /play?pinplay_ticket=...
  → GET /api/pinplay/bootstrap（服务端向 PinPlay POST exchange 兑换一次性票据）
  → 返回第三方 sessionKey（页面存 sessionStorage，刷新用 sessionKey 恢复）
  → GET /api/pinplay/stream?sessionKey=  → roomHost.openStream(..., { forcedColor })
  → POST /api/pinplay/input?sessionKey=   → 角色/终局校验 → roomHost.handleInput
  → roomHost.onUpdate → pinplay.handleRoomUpdate（phase=over 且胜者颜色）→ session.completed
  → 定时 sweep：双方都曾同时在线后同时断线超宽限期 → session.aborted
```

- 角色固定座位：`host` → 黑(1)、`player` → 白(2)、`spectator` → 只读(0)；`roomHost.openStream` 仅在新建 sid 时应用 `forcedColor`，已存在 sid 保留当前颜色（重连 / Swap 后）；目标座位被其它 sid 占用返回 409。
- PinPlay `roomId` 稳定哈希成内部房间码（`PP` + 8 位大写十六进制），`userId` 稳定哈希成内部 `sid`（`pp` + 16 位小写十六进制），HTTP 会话凭据为随机 `sessionKey`，不经 URL 暴露内部 sid/房间码。
- 生命周期回调通过 HMAC-SHA256 签名，规范 JSON 与 PinPlay 服务端逐字节一致（对象键 `localeCompare` 排序）；重试复用同一事件对象与签名；`PINPLAY_WEBHOOK_SECRET` 未配置时跳过回调并告警。
- PinPlay 对局结束后 `/api/pinplay/input` 拒绝后续操作与 `restart`，页面隐藏「再来一局 / 返回大厅」；嵌入观战（`pinplay_embed=1`）只保留棋盘舞台与等待/结算浮层。

## 2. 契约

### kernel（`src/kernel/index.ts`）

```ts
createWorld({ seed, size?, swapEnabled? })   // 创建对局，黑方先手
applyIntent(world, intent)                   // place / swap / restart（唯一写入口）
step(world, dt)                              // 回合制只累计 time / ticks
drainEvents(world)                           // 取走事件
snapshot(world)                              // 浅视图（cells / turn / phase / winner / winPath / ...）
hashState(world)                             // FNV-1a 摘要（排除 events，时间取微秒）
parseIntent(raw): Intent | null              // 服务端结构校验
isLegalPlace(world, index): boolean          // 空点与范围检查
```

额外模块：
- `hex.ts`：`neighborsFor / findWinningPath / hasWon / shortestPathCost / centerDistance / rowOf / colOf / indexOf / countEmpty / INFINITE_COST`
- `ai.ts`：`chooseAiAction(world, difficulty) / connectionDistance / TARGET_EDGES`
- `config.ts`：棋盘尺寸、颜色常量（`EMPTY=0 / BLACK=1 / WHITE=2`）、难度枚举、房间码与 sid 正则、`normalizeBoardSize / oppositeColor / colorName`

内核里**没有**：`three`、`document`、`Math.random`、`Date`、`fetch`、`async`。
AI 的随机性来自 `makeRng(world.seed ^ Math.imul(world.moveCount + 1, 0x9e3779b1))`，可由 seed 复现。

### 棋盘坐标与胜负

- 格子索引 `index = row * size + col`，`row/col ∈ [0, size-1]`
- 视觉：pointy-top 六边形；轴向坐标 `x = √3 R (col + row/2)`，`y = 1.5 R row`
- 邻接（opposite 方向成对）：`(dr, dc)` 六组 `(0,±1)`、`(±1,0)`、`(-1,+1)`、`(+1,-1)`
- 黑方（1）连接 `row=0` 与 `row=size-1`；白方（2）连接 `col=0` 与 `col=size-1`
- 落子后 `findWinningPath` 从起点边所有己方棋子做 BFS，首次抵达终点边即返回路径（用于高亮），无路径返回 null
- 胜负判定在 `applyIntent(place)` 内同步完成：一旦连通就置 `phase="over"`、`winner`、`winPath`、清空 `swapAvailable`

### Swap 交换规则

状态字段：`swapEnabled`（设置开关）、`swapAvailable`（当前是否可换）、`swapped`（本局是否用过）。

1. 黑方第一手落子后，若 `swapEnabled` 为 true：`turn = WHITE` 且 `swapAvailable = true`
2. 白方 `applyIntent({type:"swap"})`：`swapAvailable=false`、`swapped=true`，棋盘不变、`turn` 仍为 WHITE
3. 谁改执什么颜色由上层交换：
   - 人机客户端：交换 `localHumanColor` / `localAiColor` 变量；内核仍轮到白方，所以旧黑方（现在执白）落子
   - 在线服务端：交换房间里两名坐着玩家的 `color`（1↔2），旧黑方变成白方，正好轮到其落子
4. 白方若选择直接落子，`swapAvailable` 清零，正常轮到黑方

### AI（`src/kernel/ai.ts`）

纯函数、固定搜索量、不修改传入的 `World`（搜索时临时改写 `world.cells` 并立即还原）：

| 阶段 | 做法 |
|------|------|
| 交换决策 | 白方 AI 面对 `swapAvailable`：黑方首手到中心的六边形距离 ≤ `size * ratio`（easy 0.16 / normal 0.24 / hard 0.3）则返回 `{type:"swap"}` |
| 必胜 / 必挡 | 扫描所有空点，模拟落子后调用 `findWinningPath`；有己方必胜点直接取中心优先；否则若有对手必胜点，在其间选 `scoreMove` 最高的一手 |
| 落点评估 | `scoreMove` = `dOpponent - dSelf`（`shortestPathCost` 0-1 BFS 算出双方连通所需空格数） + 中心偏好 0.02 + 相邻己方 0.05 |
| 简单 | 在评分前 4 的候选里用确定性 rng 选一个 |
| 普通 | 选评分最高分（平局靠中心距离、索引） |
| 困难 | 对评分前 8 的候选做两步极小化：遍历对手所有应手，取对手视角评估最高的一手作为应手，比较己方最坏情况；`evaluateFor` 是零和的（一方分数 = 另一方分数相反） |

### present（`src/present/presenter.ts`）

```ts
layoutFor(size, width, height): HexLayout   // pointy-top 布局与半径（含 padding）
cellCenter(layout, index): {x,y}
screenToCell(layout, x, y): number | null   // 最近格子中心，半径 0.96R 判定
new Presenter().consume(events) / update(dt) / frame(cur, prev, alpha, {width,height,hoverCell}) → ViewModel
```

- `ViewModel`：`width / height / layout / board（cells, turn, phase, winner, winPath, lastMove, swapAvailable, swapped...）/ hoverCell / time / animations / hud`
- 动画上限 `MAX_ANIMATIONS = 32`：place（落子扩散环）与 swap（交换闪环，围绕最后一手）；restart 清空
- 不引 Canvas / DOM；渲染层负责把 `layout` 和 `board` 画出来

### render（`src/render/`）

```ts
createScene(canvas) → { resize, render, pickCell, dispose }
createHud(callbacks, doc?) → { update(vm, meta), openLobby, closeLobby, setLobbyBusy, showLobbyError, notify }
```

- `canvas.ts`：DPR 适配；背景渐变与光晕；四条目标边带（上/下青色、左/右金色）；六边形格与悬停高亮；
  黑曜石 + 青边 / 象牙 + 金边棋子；悬停半透明预览；最后一手金点；胜利路径呼吸发光连线；place / swap 动画环
- `hud.ts`：大厅（模式页签、尺寸/执子/难度 chips、Swap 开关、房间码随机与校验、错误提示、忙碌态）；
  顶栏（双方名字/执子归属/当前回合高亮/胜者高亮、Swap 按钮、房间码复制、大厅）；等待浮层；结算浮层；
  底部状态条；轻提示 toast；PinPlay 入口错误遮罩 `showPinPlayError`；DOM 写入带缓存
- 大厅完全由 HUD 管理，main 通过 callbacks 接收开局参数；`HudMeta` 提供模式、AI 思考中、双方名字/在线连接态；
  `OnlineView.pinplay` 标记 PinPlay 角色与模式标题，驱动隐藏房间码/大厅/重开按钮与角色文案；`body.pinplay-mode` / `body.embedded-view` 控制 PinPlay 与 iframe 观战布局

### client（`src/client/`）

- `input.ts`：`pointermove / pointerleave / pointerdown(left)` 与键盘 `R`；输入框聚焦时不触发快捷键
- `net.ts`：`resolvePlayerId / resolvePlayerName / rememberPlayerName`（localStorage），`connectRoom({room,sid,name,size,swapEnabled,pinplaySessionKey?})`；
  设置 `pinplaySessionKey` 时 SSE 走 `/api/pinplay/stream`、意图走 `/api/pinplay/input`，否则走 `/api/stream` 与 `/api/input`；
  EventSource 接收 `hello / snapshot`，维护最新快照、玩家列表、房间信息与待消费事件；`take()` 取更新；
  `status()` 返回 `connecting / open / error / closed`；`send(intent)` POST 到对应端点
- `main.ts`：
  - 状态机：`mode = ai | local | online`，`lobbyOpen`、`gameToken`（让旧 AI 定时器失效）
  - 本地：`step(localWorld, dt)` 每帧；`applyIntent` 后 `drainEvents` 给 `presenter.consume`
  - 人机：`scheduleAiMove` 在轮到 AI 时延迟 260ms 计算并应用；AI swap 时同步交换人类/AI 执子变量
  - 在线：轮询 `net.take()`，收到首份状态关闭大厅；未收到首份快照前连接报错在 modal 里提示并恢复按钮；
    落子 / 交换 / 重开全部走 `net.send`
  - PinPlay 入口：检测 `pinplay_ticket / pinplay_embed / pinplay / pinplay_room_id / sessionKey` 参数后跳过普通大厅，
    自动调用 `/api/pinplay/bootstrap`（票据失败且同房间有恢复记录时回退 `sessionKey`），存 `sessionStorage` 并清理入口 URL；
    `sessionStorage` 恢复不需要重新兑换票据；启动失败显示 `#pinplay-error` 遮罩；PinPlay 模式下禁止 `R` 重开与大厅入口
  - 可操作性：`canHumanActNow()` / `canSwapNow()` —— 在线要求 `net.status()==="open"`、两份座位都在线、轮到自己
  - 悬停：`scene.pickCell` 得到格子，仅当能落子且为空点时把 `hoverCell` 传给 present

### server（`src/server/`）

- `roomHost.ts`：
  - `Room { code, world, players: Map<sid, {id,name,color,connected}>, connections: Map<sid, conn>, lastActivity }`
  - `openStream`：按 sid 重连恢复原座位；新 sid 依次分配黑(1)/白(2)/观战(0)；写 SSE 头、`retry: 1500`、`hello`，
    并把玩家列表变化广播给房间其他连接；连接关闭只置 `connected=false` 并广播，保留座位
  - 广播负载：`{ type, room:{code,size,swapEnabled}, players:[...按颜色排序], snapshot, events }`
  - `handleInput`：房间与连接存在 → 观战 403 → `parseIntent` 400 → 两人都在线 409 → 轮次 / 合法点 / 阶段校验 →
    `place` 直接落子；`swap` 应用后交换双方颜色；`restart` 仅终局可用，重置后交换双方颜色；
    `drainEvents` 后广播 204
  - 保活 ping 每 15 秒；房间 30 分钟无连接且无活动后清理；`close()` 结束全部连接与定时器
- `pinplay.ts`：PinPlay 配置加载与校验、服务端票据兑换（`POST /api/v1/game-integrations/launch-tickets/exchange`）、
  `GameLaunchContext` 字段校验（gameId/version/modeId/role/scopes/expiresAt）、随机 `sessionKey` 签发、
  `roomId → 内部房间码` / `userId → sid` 稳定哈希映射、HMAC 规范化 JSON 签名与退避重试、
  `session.started` / `session.completed`（映射胜者颜色 → PinPlay userId）/ `session.aborted`（双方都曾在线后同时断线超宽限期，定时 sweep）
- `app.ts`：校验房间码 `ROOM_CODE_PATTERN` 与 sid `PLAYER_ID_PATTERN`；`GET /api/stream`、`POST /api/input`、
  `GET /api/health`；PinPlay 路由 `GET /api/pinplay/bootstrap`、`GET /api/pinplay/stream`、`POST /api/pinplay/input`；
  `dist/` 静态托管（含路径穿越防护，`/play` 回退 `index.html`）
- `index.ts`：`PORT`（默认 4541）、`HOST`（默认 127.0.0.1）、`SERVE_CLIENT`、`PINPLAY_URL`、`PINPLAY_GAME_ID`、
  `PINPLAY_GAME_VERSION`、`PINPLAY_WEBHOOK_SECRET`、`PINPLAY_ABORT_GRACE_SECONDS` 环境变量

## 3. 运行模式

| 模式 | 命令 | 世界在哪 | 说明 |
|---|---|---|---|
| 单前端（人机 / 本地） | `npm run dev` | 浏览器进程 | 不需要服务端；修改即时生效 |
| 开发前端 + 在线服务端 | `npm run dev` + `npm run serve` | node 进程 | 前端 4540，`/api` 由 vite 代理到 4541 |
| 生产一体 | `npm run build` + `npm run serve` | node 进程 | 4541 同时托管 `dist/` 与 `/api/*` |

## 4. 已知取舍

| 取舍 | 原因 |
|---|---|
| 房间只在内存中，服务端重启清空 | 原型阶段先跑通实时对局与座位/交换/观战逻辑；后续可接文件或 SQLite 棋谱 |
| PinPlay 适配层独立于内核与房间广播 | PinPlay 只负责平台房间 / 身份 / 票据 / 回调；Hex 规则与房间模型不改动，不把平台概念渗进 kernel |
| PinPlay 角色固定座位（host=黑 / player=白 / spectator=观战） | 观众先进入也不会占座；观战操作在服务端 403 拒绝；Swap 后座位颜色互换但身份映射不变 |
| PinPlay 对局终局后禁止重开 | 平台房间在 `session.completed` 后结束；新一局应由 PinPlay 重新建房间启动 |
| 事件驱动而非 15 Hz 定时广播 | 回合制落子频率低；事件驱动同源且零空转（`step` 仍保留以符合内核契约） |
| 落子不等待网络动画 / 客户端不做预测 | 回合制无需插值；在线先发后等广播，弱网下操作有 RTT 延迟 |
| `pickCell` 直接遍历 169 个格子中心找最近点 | 棋盘小，代码简单且没有六边形坐标舍入误差 |
| 困难 AI 只做两步搜索，不用 MCTS | 固定搜索量保证内核不碰时间 API 且可复现；两步已能处理必杀/反杀与关键点 |
| 本地双人不启用 Swap | 同一设备轮流落子时交换会改变"谁执哪色"的语义，容易造成困惑 |
| 无账号 / ELO / 计时 / 聊天 | 原型聚焦规则、AI 与在线对局闭环 |
| 没有单测 / 无头模拟 | 仓库规则禁止测试代码；内核仍是纯函数，将来要跑随时可加 |

## 5. 改玩法从哪下手

1. 规则与尺寸：`src/kernel/config.ts`、`src/kernel/world.ts`、`src/kernel/hex.ts`（邻接/边判定）、`src/kernel/rules.ts`
2. AI：`src/kernel/ai.ts`（评分、难度策略、交换阈值）
3. 视觉：`src/render/palette.ts`（配色）、`src/render/canvas.ts`（棋盘/棋子/特效）、`src/present/presenter.ts`（布局与拾取）
4. 界面：`index.html`、`src/render/hud.css`、`src/render/hud.ts`（大厅、顶栏、浮层）
5. 联机：`src/server/roomHost.ts`（房间/座位/广播）、`src/client/net.ts`、`src/client/main.ts`
