# 架构说明

本工程是 **《像素原野》**——像素偏向的 2D 多人术法大乱斗原型，由 `Tools/Cli/GameGen` 的 `game-2d` 模板生成，
遵循 `TEMPLATE-SPEC.md` 的五层结构，并在渲染层使用低分辨率像素管线（虚拟画布 180 短边 + 最近邻整数倍放大 +
16×16 CC0 像素素材；素材来源、编号与许可见 `docs/ASSETS.md`，ASCII / 程序化占位作为加载失败回退）。

当前阶段（首版多人内核 + 本地演练）：支持 4~6 人自由乱斗（本地 1 真人 + 3 机器人；在线为单个共享世界）、
四选一灵根术法、通用灵矢普攻 / 草上飞位移 / 灵脉爆发奥义、灵草回血充能；房间码与多房间留待下一阶段。

## 1. 数据流

```
        ┌──────────────── ① kernel（纯数据 + 纯函数）────────────────┐
intent ─▶│ applyIntent(world, intent)  按 playerId 写入输入 / 施法边沿     │
        │ parseIntent(raw)            网络边界校验                       │
        │ addPlayer / removePlayer     玩家席位、配色、出生点与事件       │
        │ step(world, DT)             30 Hz：计时状态 → 机器人 AI →      │
        │                             冲刺 → 移动 / 分离 → 飞行物 → 区域 →│
        │                             灵草 → 普攻 / 术法 / 奥义 → 复活 → 胜负│
        │ world: { players[], projectiles[], zones[], pickups[], rng }    │
        └───────────────────────────────┬───────────────────────────────┘
                                        │ snapshot(world)（不含 events）
                                        ▼
        ┌──────────────── ② present（纯计算）───────────────────────────┐
        │ Presenter.consume(events)  事件 → 火花爆点 + 瞬时爆发特效         │
        │ Presenter.update(dt)       表现时钟 / 火花寿命与漂移 / 特效衰减   │
        │ Presenter.frame(cur, prev, alpha, {width,height,selfId}) → vm   │
        │   pixelVirtualSize(180 短边) + 正交投影到虚拟像素坐标            │
        │   多玩家 / 弹体 / 灵草插值 + 区域透传 + 朝向 + HUD（排名 / 冷却） │
        └───────────────────────────┬───────────────────────────────┘
                                    │ vm（坐标单位 = 虚拟像素）
                                    ▼
        ┌──────────────── ③ render（Canvas2D + DOM）───────────────┐
        │ 低分辨率离屏画布（vm.width × vm.height）                   │
        │   ① 逐像素噪声地面（草地 / 分段石环 / 土地 / 边缘过渡）+ 装饰│
        │   ② 16×16 素材 / 程序化：区域图标、石墩、灵草、火球、修士  │
        │   ③ 爆发特效素材、灵矢与火花像素方块、血条 / 状态 / 自身标记│
        │   ④ 桌面瞄准时：角色 → 准星的 1px 点虚线（石墩之上、角色之下）│
        │ 主画布：最近邻整数倍放大 + 居中留黑                         │
        │ scene.pickGround() 屏幕坐标 → 地面世界点                    │
        │ hud.update(vm)     灵根/生命/灵能、计时、排行、冷却、结算   │
        │ hud.onStart         开始界面的四张灵根卡片                   │
        └───────────────────────────────────────────────────────────┘
                                    ▲
        ④ client：input（键鼠 / 触屏）→ intent、固定步长累加、把 vm 交给 render
        ⑤ server：同一份 kernel + /api/stream + /api/input + 静态托管
```

依赖方向单向：`client → render → present → kernel`，`server → kernel`。

## 2. 契约

### kernel（`src/kernel/index.ts`）

```ts
createWorld({ seed })                       // 空世界（还没有玩家），全部字段可 JSON 序列化
addPlayer(world, { id, name, isBot?, rootId? }) // 加入玩家；满 6 人或 id 重复返回 null
removePlayer(world, playerId)               // 移除玩家并清掉其弹体 / 区域
applyIntent(world, intent)                  // { type:'input'|'cast'|'dash'|'ultimate'|'restart', ... }
parseIntent(raw)                            // 网络 / 外部输入边界校验，非法返回 null
step(world, dt)                             // 固定步长推进
drainEvents(world)                          // 取走本帧事件
snapshot(world)                             // 浅视图：time/timeLeft/phase/winnerId/winnerName/players/projectiles/zones/pickups
hashState(world)                            // FNV-1a 摘要，覆盖全部世界状态（排除 events）
```

内置配置（`config.ts`）：`ROUND_SECONDS=120`、`KILLS_TO_WIN=8`、`MAX_PLAYERS=6`、`ARENA_RADIUS=12`、
`SPAWN_POINTS`（8 点）、`OBSTACLES`（3 个石墩）、`PLAYER`（速度 7 / 半径 0.45 / 生命 100 / 复活 2s / 护体 1s）、
`PRIMARY`（灵矢）、`DASH`（草上飞）、`ENERGY` / `ULTIMATE`（灵能 100、奥义）、`GRASS`（灵草：上限 3 / 间隔 6s / 首株 1.5s /
回血 12 / 充能 25 / 拾取半径 0.75 / 6 个候选点）、`ROOTS` / `ROOT_IDS` / `ROOT_TUNING`（火 / 冰 / 木 / 雷四灵根）、
`MAX_PROJECTILES=64`、`MAX_ZONES=16`、`PLAYER_COLORS`（6 套身份配色）。

内核里**没有**：`three`、`document`、`Math.random`、`Date`、`fetch`、`async`。
时间只能由调用方通过 `step(world, dt)` 传入；随机只来自 `world.rng`（mulberry32，状态可序列化）。

### present（`src/present/`）

```ts
pixelVirtualSize(cssWidth, cssHeight)   // 短边 180，长边按比例 180~420
projectionFor(width, height)            // 虚拟像素正交投影
worldToScreen(projection, x, z) / screenToWorld(projection, screenX, screenY)
new Presenter().consume(events)
new Presenter().update(dt)
new Presenter().frame(cur, prev, alpha, { width, height, selfId }) → ViewModel
```

ViewModel 包含：`players[]`（屏幕坐标、配色、灵根、血比 / 灵能比、状态、朝向与插值移动标记）、
`pickups[]`、`projectiles[]`、`zones[]`、`obstacles[]`、`aim`（桌面指针正在瞄准且本人存活时的角色→准星屏幕连线，否则 null）、
预分配 `sparks[]`（容量 `MAX_SPARKS=128`）与
`effects[]`（容量 `MAX_EFFECTS=24`，施法 / 爆裂的语义特效类型与淡出透明度）、
`hud`（`timeLeft / seconds / ratio / killTarget / rank[] / self / winnerId / winnerName / isOver`）。
投影只在这一层实现一次：渲染层拾取时反向调用 `screenToWorld`，不另写换算。

### render（`src/render/`）

```ts
createScene(canvas) → { resize, render, pickGround, dispose }
createHud({ onStart, onRestart }) → { update(vm) }   // 同时生成带 16×16 图标的四张灵根卡片
loadPixelAssets() / drawPixelAsset(ctx, key, centerX, centerY, flipX, alpha)  // assets.ts
playerSprite(color, rootId) / drawSprite(ctx, sprite, centerX, centerY, flipX)  // sprites.ts（加载失败回退）
```

只有这一层允许碰 Canvas2D 与 DOM。低分辨率离屏画布尺寸跟随 vm 的虚拟像素尺寸；
主画布用整数倍最近邻放大居中显示；逐像素背景（外围草地 / 分段石环 / 踩实土地 / 内缘草地过渡）与地面装饰布点按虚拟尺寸缓存，运行期不重建；
石墩 / 灵草 / 角色 / 区域图标每帧以 1:1 像素素材绘制；火花数组预分配 128 项、瞬时爆发特效预分配 24 项。
素材全部在 `public/assets/pixel/`（1x 16×16 PNG，≤32 色，硬边透明），源码通过 `assets.ts` 统一键名与 URL；
加载失败时角色 / 灵草 / 石墩回退到 ASCII / 程序化占位。HUD 只把 vm 中的数值写入既有元素，不做规则判断。

### client（`src/client/`）

- `input.ts`：合并键鼠（WASD / 鼠标瞄准 / 左键 / 右键 / 1 / 空格 / Shift / 3 / Q / 2 / R）与触屏（画布拖拽摇杆 + 右下按钮）；
  持续状态（steer / aim / fire）与一次性边沿（skill / dash / ultimate / restart）分开输出，读一次清一次；
  触屏操作时清掉鼠标遗留瞄准点。桌面指针在画布上时更新 `#crosshair` 的屏幕位置（32px 像素准星）并给画布加 `crosshair-active` 隐藏系统指针，
  同时通过 `aimActive` 告诉 main 可以绘制距离线；离开画布 / 触屏 / 失焦时隐藏准星与距离线（`aimActive = false`）。
- `main.ts`：开始界面选择灵根后启动本地或在线模式；固定 30 Hz 累加器与最多 5 步追帧；
  桌面 aim 用鼠标世界点，触屏 / 自动瞄准用快照里最近的存活敌人（没有敌人时回退朝向前方）；
  仅当 `frame.aimActive` 为 true 时把 `aim` 传给 `presenter.frame({ aim })` 绘制角色→准星距离线，本地与在线模式一致。
- `net.ts`：`?net=server` 的 SSE 连接；客户端生成 `sid` 作为玩家 id，`GET /api/stream?sid=&name=&root=` 收 `hello` / `snapshot`，
  `POST /api/input?sid=` 发意图；不做预测，按快照间隔估 alpha 做插值。

### server（`src/server/`）

- 当前为单个共享 `World`：SSE 连接按 `sid` 调用 `addPlayer`（昵称与灵根来自查询参数，满员返回 409），断开即 `removePlayer`；
- `POST /api/input?sid=`：读取 JSON，用查询参数 `sid` 覆盖 `playerId` 后走 `parseIntent` 校验，再用 `applyIntent` 写入；
- 30 Hz 固定步长、每 2 tick（15 Hz）广播 `{ type:'snapshot', tick, snapshot, events }`；
- `GET /api/health`：`{ tick, phase, timeLeft, clients, players }`；
- 房间码、多房间、房间清理与重连状态继承留待下一阶段。

## 3. 运行模式

| 模式 | 命令 | 世界在哪 | 说明 |
|---|---|---|---|
| 单进程（开发） | `npm run dev` | 浏览器进程 | 本地 1 真人 + 3 名不同灵根机器人；改代码即时生效，无网络延迟 |
| 双进程（上线） | `npm run serve` | node 进程 | 30 Hz 推进、15 Hz 推快照；客户端 `?net=server` 连它；当前为单共享世界 |

两侧引用**同一份** `src/kernel`：同种子 + 同意图序列 ⇒ 同 `hashState()`。

## 4. 已知取舍

| 取舍 | 原因 |
| --- | --- |
| 虚拟画布短边固定 180 像素 | 低分辨率足够表现像素块与 4~6 人乱斗，同时保留可读的 HUD 信息密度 |
| 最近邻整数倍放大、居中留黑 | 非整数倍会让像素大小不均、边缘闪烁；宁可接受黑边 |
| 16×16 CC0 像素素材（PixelSearch 1x PNG）+ 保留 ASCII / 程序化回退 | 用现成高完成度像素素材提升观感；素材本地落盘、全部经 `pixel_check` 体检；回退保证加载失败不黑屏 |
| 同灵根角色共用素材，脚下玩家身份色环区分彼此 | 四个灵根用同系列四套造型一眼可辨；多人同灵根时仍能区分配色 |
| 背景改用逐像素值噪声 + 分段石环 + 有机草地过渡，地面装饰布点用确定性哈希生成；桌面用 32px 像素准星接管指针 | 不用 `Math.random`，同尺寸同背景，便于截图与复现；像素准星在草地与土色地面上都清晰可读 |
| 四灵根各只做 1 个主动术法 + 通用奥义 | 轻量首版先跑通多人内核与本地机器人手感，后续再扩被动词条与灵根专属奥义 |
| 落点范围伤害不检查石墩遮挡 | 2D 俯视小地图的落点控制保持可读；只有灵矢 / 炎符飞行弹被石墩阻挡 |
| 客户端不做预测（`?net=server` 时，输入每帧发送） | 15 Hz 快照 + alpha 插值已够顺滑；预测需要回滚，小游戏暂不做；后续可把输入节流到 30 Hz |
| 火花池固定 128、爆发特效 24、弹体 64、区域 16 | 事件量有上限，预分配避免 GC 抖动；超过容量时丢弃最旧的粒子 / 特效 |
| 开始界面四张灵根卡片由 `hud.ts` 生成 | 灵根名称 / 描述 / 配色只在 `config.ts` 维护一份，不在 HTML 重复写文案 |
| 没有单测 / 无头模拟 / 压测脚本 | 仓库规则禁止测试代码与测试流程；内核仍是纯函数，需要时可脱离浏览器验证 |

## 5. 改玩法从哪下手

1. 数值：`src/kernel/config.ts`（移动 / 普攻 / 位移 / 四灵根术法 / 奥义 / 灵草 / 场地 / 灵根配色与文案）。
2. 规则：`src/kernel/rules.ts` 的 `step()`；新状态加到 `world.ts` 的 `World` 并保证可序列化。
3. 事件表现与 HUD 数据：`src/present/presenter.ts` 的 `consume()` 与 `frame()`。
4. 像素美术：`src/render/assets.ts`（16×16 素材键名 / 预加载 / 绘制）、`src/render/sprites.ts`（ASCII 回退）、
   `src/render/palette.ts`（背景配色）、`src/render/canvas.ts`（逐像素地面、分段石环、装饰布点与实体绘制）；素材来源与体检见 `docs/ASSETS.md`。
5. UI：`src/render/hud.ts` + `hud.css` + `index.html` 的元素。
6. 网络 / 房间：`src/server/app.ts` 与 `src/client/net.ts`（下一阶段从单共享世界升级到房间码多房间）。
