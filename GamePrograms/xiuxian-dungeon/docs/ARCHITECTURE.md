# 架构说明

本工程由 `Tools/Cli/GameGen` 生成（模板 `game-3d`），遵循 `TEMPLATE-SPEC.md` 的五层结构。
改动前先看数据流与契约，再看具体文件头部的定位注释。

## 1. 数据流

```
        ┌──────────────── ① kernel（纯数据 + 纯函数）────────────────┐
intent ─▶│ applyIntent(world, intent, playerId)                      │
        │   move   → 只写移动意图，由 step 消费                     │
        │   skill  → 立即结算伤害（动作游戏不等帧）                  │
        │ step(world, DT)  玩家移动/普攻 → Boss 状态机 → 胜负        │
        │ world: { players[], boss, hazards[], timeLeft, phase }     │
        └───────────────────────────┬───────────────────────────────┘
                                    │ snapshot(world)（位置/血量/动作比例）
                                    ▼
        ┌──────────────── ② present（纯计算）───────────────────────┐
        │ Presenter.consume(events)  命中→火花+飘字；前摇→提示       │
        │ Presenter.update(dt)       火花与飘字寿命                  │
        │ Presenter.frame(cur, prev, alpha, opts) → vm               │
        │   位置插值 + 45° 相机 + 预警投影 + 飘字算屏幕坐标          │
        └───────────────────────────┬───────────────────────────────┘
                                    │ vm
                                    ▼
        ┌──────────────── ③ render（three.js + DOM）────────────────┐
        │ scene.render(vm)   擂台、玩家（含剑光）、Boss、预警条、火花 │
        │ hud.update(vm)     Boss 血条、玩家血条、技能盘、飘字、结算  │
        └───────────────────────────────────────────────────────────┘
                                    ▲
        ④ client：摇杆/键盘 → intent、固定步长累加、把 vm 交给 render
        ⑤ server：骨架（milestone 3 接房间 + SSE）
```

依赖方向单向：`client → render → present → kernel`，`server → kernel`。

## 2. 契约

### kernel（`src/kernel/index.ts`）

```ts
createWorld({ seed, realmIndex, playerName })   // 一局战斗，全部字段可 JSON 往返
applyIntent(world, intent, playerId?)           // move / skill / restart
step(world, dt)                                 // 固定步长：移动、普攻、Boss AI、胜负
drainEvents(world)                              // 本帧事件
snapshot(world)                                 // phase/时间/玩家/Boss/预警
hashState(world)                                 // FNV-1a 摘要
```

内核里**没有**：`three`、`document`、`Math.random`、`Date`、`fetch`、`async`。
暴击用 `world.rng`，时间只由 `step(world, dt)` 传入。

### 战斗模型

```
玩家每帧：无敌/普攻/技能 CD 递减 → 按意图移动（夹进圆形场地、与 Boss 圆形碰撞推开）
         → 距离 ≤ 射程时自动普攻（0.55s）
技能：    校验 CD → 立即结算 → 起 CD
         line   = inCone(reach, halfWidth, 45°)
         dash   = 位移 + 无敌 + 路径命中
         circle = 距离 ≤ reach
Boss：    idle（缓慢靠近）→ warmup（1s，生成地面预警并锁定方向）
         → dash（12 单位/秒 × 0.75s，路径与玩家圆形相交时命中一次）
         → recover（0.9s）→ idle
```

**前摇锁方向**：预警亮起时就定死冲撞角度，玩家看条的方向就能闪——不追人，才有"读招"的余地。

## 3. 联机（里程碑 3）

```
客户端 A ──POST /api/input?code=7HML&pid=p1──▶ 服务端（房间内一份权威 kernel，30 Hz）
客户端 B ──POST /api/input?code=7HML&pid=p2──▶      │ step(world, DT)
        ◀──SSE /api/stream（15 Hz 快照 + 事件）──────┘
```

| 端点 | 作用 |
|---|---|
| `POST /api/room/create` | 建房，返回 4 位房号（去掉了 0/O/1/I 这些易混字符） |
| `POST /api/room/join?code=` | 占一个队伍位，返回 `playerId`；满了 409、无房 404 |
| `GET /api/stream?code=&pid=` | SSE：hello（全量快照）→ 15 Hz 快照 |
| `POST /api/input?code=&pid=` | 单条 intent，`applyIntent(world, intent, pid)` |

- **一房一世界**：`rooms: Map<code, Room>`，每个房间一个 30 Hz `setInterval`。房间空闲 5 分钟回收。
- **断线即移出世界**：SSE 的 `close` 里 `removePlayer`，否则队友会看到一具站着不动、也打不死的身体。
- **空房间不判团灭**：`createWorld` 会预置一位玩家，建房后清空；`step` 里全灭判定要求 `players.length > 0`。
- **不做预测**：客户端只按快照到达时间插值（`alpha = (now - lastAt) / interval`）。
  要预测就得处理回滚与纠偏，那是另一个量级的复杂度，等延迟真的成为问题再说。
- **输入节流**：移动按 20 Hz 上行，技能与重开立即发（节流会让技能手感变钝）。

## 4. 相机

严格 45° 等距，高度是常量 `CAMERA_HEIGHT = 24`，target 跟随玩家（`cameraTargetFor`）。
竖屏 aspect ≈ 0.462 时水平可见半宽 ≈ ±7.6，正好把半径 8 的擂台收进画面。

## 5. 已知取舍

| 取舍 | 原因 |
| --- | --- |
| 技能在 `applyIntent` 里立即结算 | 动作游戏差一帧手感就差一截；也省掉"意图队列" |
| 技能自动瞄准最近的敌人 | 手机上手忙脚乱，玩家该操心走位 |
| 冲撞判定用 Boss 实际位置，预警条只是视觉 | 玩家信的是"条从哪来"，不是抽象判定 |
| 每次冲刺每个玩家只吃一发（`hitPlayers`） | 曾经漏了这个判断，一撞就把 300 血打空 |
| 无客户端预测 | 先做插值；本地预测要回滚与纠偏，等延迟真成问题再上 |
| 模型加载失败回退程序化几何 | 缺资产不该黑屏；回退后玩法完全不受影响 |
| 每位玩家 clone 模型并重新染色 | 四个修士不该长得一模一样；共享原材质会导致改一个变四个 |
| 特效只用三个复用 Mesh | 同屏最多三种技能特效，池化比每次新建几何划算 |
| 受击闪白与前摇发光共用 emissiveIntensity | 一个通道表达两种含义（危险/挨打），省一套材质 |

## 6. 改玩法从哪下手

1. 数值：`src/kernel/config.ts`（境界、技能、Boss、场地）。
2. 新技能：`SKILLS` 加一条 + `castSkill` 里按 `kind` 分支（已有 line/dash/circle 三种）。
3. 新 Boss 技能：`BOSS_SKILLS` 加一条，并在 `advanceBoss` 里加对应状态分支。
4. 表现：`present/presenter.ts`（数据）、`render/scene.ts`（物体）、`render/hud.ts`（UI）。
