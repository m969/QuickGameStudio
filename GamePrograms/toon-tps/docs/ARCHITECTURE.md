# 架构说明

本工程由 `Tools/Cli/GameGen` 的 `game-3d` 模板生成，遵循 `TEMPLATE-SPEC.md` 的五层结构；
在其上改成**多真人房间的卡通 TPS 能量弹 PvP**。改动前先看本节的数据流与契约，再看具体文件头部的定位注释。

## 1. 数据流

```
        ┌──────────────── ① kernel（纯数据 + 纯函数）────────────────────┐
intent ─▶│ applyIntent(world, intent)  按 playerId 写入输入 / 冲刺 / 重开   │
        │ step(world, DT)             30 Hz：AI → 移动 → 分离 → 子弹 →     │
        │                              开火 → 重生 → 胜负，产出 events      │
        │ world: { players, bullets, time, timeLeft, phase, rng, ticks }  │
        └───────────────────────────────┬───────────────────────────────┘
                                        │ snapshot(world)（不含 events）
                                        ▼
        ┌──────────────── ② present（纯计算）───────────────────────────┐
        │ Presenter.consume(events, selfId)  事件 → 火花 / 击杀提示        │
        │ Presenter.update(dt)               表现时钟与粒子 / 提示衰减      │
        │ Presenter.frame(cur, prev, alpha, opts) → vm                    │
        │   多玩家 / 子弹插值 + 越肩 TPS 相机 + HUD / 排行 / 准星反馈        │
        │   事件 → 火花 / 提示 / vm.sounds（种类 + 衰减音量 + 声像）      │
        └───────────────────────────────┬───────────────────────────────┘
                                        │ vm
                                        ▼
        ┌──────────────── ③ render（three.js + DOM + WebAudio）─────────┐
        │ scene.render(vm)   相机、角色 / 掩体 / 子弹 / 火花、卡通 Shader  │
        │ scene.project()    世界坐标 → 屏幕像素（姓名牌）                  │
        │ hud.update(vm, project) 顶栏、积分榜、提示、姓名牌、结算层        │
        │ audio.update(vm)   按 vm.sounds 程序化合成音效（无音频文件）      │
        └───────────────────────────────────────────────────────────────┘
                                        ▲
        ④ client：键鼠 / 触屏输入 → Intent、固定步长累加、本地视角预测、Net 连接
        ⑤ server：多房间 roomHost：每房间一份 kernel World + SSE/POST + 静态托管
```

依赖方向单向：`client → render → present → kernel`，`server → kernel`。

## 2. 契约

### kernel（`src/kernel/index.ts`）

```ts
createWorld({ seed })               // 空世界，全部字段可 JSON 序列化
addPlayer(world, { id, name, isBot? }) // 加入玩家（分配配色与出生点）；removePlayer 清除
applyIntent(world, intent)          // { type:'input'|'dash'|'restart', playerId, ... }
parseIntent(raw)                    // 网络边界校验，返回 Intent | null
step(world, dt)                     // 固定步长推进
drainEvents(world)                  // 取走本帧事件
snapshot(world)                     // 浅视图：time/timeLeft/phase/winner/players/bullets
hashState(world)                    // FNV-1a 摘要，用于复现对拍
resetRound(world)                   // 保留席位与配色，重置对局
```

- 意图类型：

```ts
type Intent =
  | { type: 'input'; playerId; moveX; moveZ; yaw; pitch; fire; ads }
  | { type: 'dash'; playerId }
  | { type: 'restart'; playerId }
```

- 事件类型：`join / leave / dash / shot / hit / kill / impact / respawn / end / restart`。
- 内核里**没有**：`three`、`document`、`Math.random`、`Date`、`fetch`、`async`。
- 时间只能由调用方通过 `step(world, dt)` 传入；随机只来自 `world.rng`（`chooseSpawn` 使用；重生点选择与机器人 AI 为固定顺序，不消耗 rng）。
- 命中判定：子弹每步线段 `p0→p1` 扫掠，分别与场地圆边界、地面、圆柱掩体、玩家圆柱（`PLAYER.radius + BOLT.radius`，y 在 `hitMinY..hitMaxY`）求最近命中；掩体/边界先命中会挡下子弹。

### present（`src/present/`）

```ts
new Presenter().consume(events, selfId)
new Presenter().update(dt)
new Presenter().frame(cur, prev, alpha, { selfId, aspect, viewYaw, viewPitch, ads, room, online }) → ViewModel
cameraPose(subject, { ads, aspect }) → { position, target, fov }
```

相机是**越肩第三人称**（不是固定 45° 俯视）：

- 约定 `yaw = 0` 朝 `+Z`，正 yaw 左转，正 pitch 抬头；屏幕右侧向量 `(-cos yaw, 0, sin yaw)`。
- `forward = (sin yaw cos pitch, sin pitch, cos yaw cos pitch)`
- `position = 胸口(1.45) + 高度 - forward * 距离 + right * 越肩`；`target = position + forward * 12`；
  低于 `minY` 钳到 `0.35`。
- 开镜缩短距离与越肩并降低 FOV；竖屏（aspect < 1）只在这里补垂直 FOV。
- 本人视角用 `opts.viewYaw/viewPitch`（客户端预测），其余玩家与子弹按相邻快照 alpha 插值。

### render（`src/render/`）

```ts
createScene(canvas) → { resize, render, project, dispose }
createHud({ restart }, doc?) → { update(vm, project) }
createAudio() → { unlock, update(vm), toggle, isEnabled, dispose }
```

只有这一层允许 `import three`、写 DOM / GLSL 和碰 WebAudio。
`audio.ts` 用振荡器 + 噪声缓冲 + 指数包络 + StereoPanner 合成全部音效，
在用户手势里 `unlock()`（懒创建 AudioContext），`update(vm)` 消费 present 算好的 `vm.sounds`，
用 `performance.now()` 按种类节流，经主增益（0.55）→ 动态压缩器 → destination；`M` 或按钮切换静音。
渲染常量与配色在 `palette.ts`，
玩家 8 套配色来自 `present` 的 `PLAYER_PALETTES`（单一来源）。
角色按配色预建 8 套；子弹弹体与光晕、火花均为固定容量 `InstancedMesh`；姓名牌与击杀提示是固定容量 DOM 池。

## 3. 运行模式与在线房间

| 模式 | 入口 | 世界在哪 | 说明 |
|---|---|---|---|
| 本地演练 | `npm run dev`（无服务端）/ `?net=local` | 浏览器进程 | 1 真人 + 3 个确定性机器人；改代码即时生效 |
| 在线房间 | `npm run serve` 托管 dist；或 `npm run dev` + `npm run serve` + `?net=server` | node 进程（多房间） | 每房间最多 8 真人，30 Hz 推进 / 15 Hz 快照 |
| 模式探测 | 不带 `?net` | — | `GET /api/health` 返回 `rooms:number` 且 `?net` 未强制时默认在线，否则本地 |

服务端（`src/server/roomHost.ts`）：

- `rooms: Map<roomCode, Room>`；每个 Room 持有 `world`、`connections: Map<sid, {res, token}>`、`pendingEvents`、`tick`。
- 每 30 ms 推进所有有连接的房间；每 2 tick 广播快照 + 事件。
- `GET /api/stream?room=&sid=&name=`：房间满（8 人）返回 409；否则创建/加入玩家，发 `hello`（含 `selfId`）并广播 join 事件；
  断开时移除玩家、清其子弹、广播 leave；同 `sid` 重连顶替旧连接（token 防误删）。
- `POST /api/input?room=&sid=`：`parseIntent` 校验；服务端强制 `playerId = sid`；`restart` 只在终局后接受（否则 409）。
- `GET /api/health`：`{ rooms, connections, players, playing }`。
- 空房间暂停推进，30 分钟无活动清理；内存房间不落盘。

客户端（`src/client/`）：

- `input.ts`：键鼠（指针锁优先，失败回退拖拽）与触屏（左摇杆 + 右侧滑屏 + 开火 / 瞄准 / 冲刺按钮）统一输出 `InputFrame`。
- `net.ts`：`sid` / 昵称存 `localStorage`；SSE 收 `hello/snapshot` 维护 `prev/cur` 与插值 alpha；POST 意图串行发送。
- `main.ts`：
  - 固定步长累加（本地）；在线按 30 Hz 发送 `input` 意图，`dash/restart` 边沿立即发。
  - 本地预测 `viewYaw/viewPitch`：输入增量立即改预测视角，随意图发给服务端；
    在首次快照、重生、重开（时间回退或 `over → playing`）时用权威快照对齐。
  - 触屏辅助瞄准：按住开火 / 瞄准时把预测视角向准星附近（约 ±17°）最近敌人轻推，仅客户端。
  - 开始 / 加入房间遮罩：在线模式校验房间码（3~12 位大写字母数字）并写入 URL query 方便分享。

## 4. 已知取舍

| 取舍 | 原因 |
|---|---|
| 越肩相机替代固定 45° 俯视 | TPS 类型需要；公式集中在 `present/camera.ts`，render 不重算角度 |
| 本人视角预测、位置不预测 | 转向对延迟最敏感，先用最小改动解决手感；移动 / 命中的延迟由服务端权威承受 |
| 30 Hz 模拟 + 扫掠子弹判定 | 遵守模板固定步长；扫掠避免 36 单位/秒的子弹在 30 Hz 下穿透玩家 |
| 本地演练 3 个机器人，在线全真人 | 单进程开箱可玩 + 在线形态明确；机器人 AI 确定性、不占 rng |
| 服务端多房间，但无大厅 / 账号 | 房间码 + 链接分享已足够小范围开黑；房间状态只在内存 |
| 子弹从枪口方向（玩家右侧偏移）出膛，而非相机中心 | kernel 不依赖相机；贴脸不会因枪口前移过长而丢命中；远距离有轻微准星视差 |
| 触屏辅助瞄准放客户端 | 只影响输入视角，不改变内核规则与确定性 |
| 程序化音效放 render 层，present 只给 `sounds` 数据 | 与 DOM / three 同属输出层；kernel / present 保持纯数据与可复现，音频节点不污染规则 |
| 音效按种类节流 + 主增益 → 压缩器 | 多玩家同时开火时不堆节点、不爆音；无需音频资源就能有命中与空间反馈 |
| 无 GLB / 无后处理 / 无背景音乐 | 原型优先程序化几何与卡通 Shader；音效已覆盖射击 / 命中 / 击杀 / 重生 / 胜负 |
| 姓名牌 / 提示用 DOM 池，弹体 / 火花用 InstancedMesh | 数量有上限，避免每帧新建对象与 DOM |
| 无单测 / 无无头模拟 | 仓库规则禁止测试代码 |

## 5. 改玩法从哪下手

1. 数值：`src/kernel/config.ts`（移速、伤害、射速、重生、冲刺、掩体 / 出生点、回合时长与击败上限）。
2. 规则：`src/kernel/rules.ts` 的 `step()`；新状态加到 `world.ts` 的 `World` / `PlayerState` 并保证可序列化。
3. 事件表现：`src/present/presenter.ts` 的 `consume()`（火花 / 提示）；相机只在 `camera.ts` 改。
4. 画面：`src/render/scene.ts`（模型 / Shader / 池）与 `palette.ts`（配色）。
5. UI：`src/render/hud.ts` + `hud.css` + `index.html` 元素。
6. 音效：`src/render/audio.ts` 的 `playCue()`（合成配方）与 `THROTTLE`；
   新种类先在 `present/presenter.ts` 的 `SoundKind` 与 `consume()` 里产出，再在 `playCue()` 里实现。
7. 联机：`src/server/roomHost.ts`（房间生命周期与协议）+ `src/client/net.ts` + `main.ts` 的 `startNet`。
