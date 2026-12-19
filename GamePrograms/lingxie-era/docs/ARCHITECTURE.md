# 架构说明

本工程由 `Tools/Cli/GameGen` 的 `game-3d` 模板生成，遵循 `TEMPLATE-SPEC.md` 的五层结构。
改动前先看本文件的数据流与契约，再看具体文件头部的定位注释。

## 1. 数据流

```
        ┌──────────────── ① kernel（纯数据 + 纯函数）────────────────┐
intent ─▶│ applyIntent(world, playerId, intent)                      │
        │   steer / target / clearTarget / cycleTarget / cast /      │
        │   gather / toggleModule / unlockModule                     │
        │ step(world, DT)   30 Hz 固定步长：潮汐→节点→玩家→怪物→投射物 │
        │   → 伤害、仇恨、Boss 贡献、境界突破、死亡回城、复活计时       │
        │ world: { players, monsters, nodes, projectiles, tide, rng } │
        └───────────────────────────┬───────────────────────────────┘
                                    │ snapshot(world) / snapshotFor(world, viewerId, AOI)（不含 events）
                                    ▼
        ┌──────────────── ② present（纯计算）───────────────────────┐
        │ Presenter.consume(events, selfId)  事件 → 火花 / 光环 / 消息 │
        │ Presenter.update(dt)               火花寿命、光环扩散、消息过期│
        │ Presenter.frame(cur, prev, alpha, { aspect, selfId }) → vm  │
        │   实体插值 + 45° 相机 + HUD 数据 + 技能/灵械视图 + 目标/潮汐  │
        └───────────────────────────┬───────────────────────────────┘
                                    │ vm
                                    ▼
        ┌──────────────── ③ render（three.js + DOM）────────────────┐
        │ scene.render(vm)   摆玩家/怪物/节点/投射物/特效，应用相机     │
        │ scene.pickGround() 屏幕坐标 → 地面世界点（点击拾取用）        │
        │ hud.update(vm)     角色面板、潮汐与首领、目标、灵械、技能栏    │
        └───────────────────────────────────────────────────────────┘
                                    ▲
        ④ client：input → intent、固定步长累加、本地世界 / socket 快照插值
        ⑤ server：同一份 kernel + 权威世界循环 + SSE 广播 + POST 意图 + 存档
```

依赖方向单向：`client → render → present → kernel`，`server → kernel`。`server` 不引 `present` / `render` / `three`。

## 2. 契约

### kernel（`src/kernel/index.ts`）

```ts
createWorld({ seed })                        // 世界，全部字段可 JSON 序列化
applyIntent(world, playerId, intent)         // 多人变体：按玩家 id 定位
step(world, dt)                              // 固定步长推进
drainEvents(world)                           // 取走本帧事件
snapshot(world)                              // 浅视图：全服实体 + 潮汐，不含 events
snapshotFor(world, viewerId, radius)         // 服务端按观察者 AOI 裁剪；保留 online / bossAlive 全局标记
hashState(world)                             // FNV-1a 摘要，用于复现对拍
parseIntent(raw): Intent | null              // 服务端 POST 意图结构校验
```

额外导出：
- `addPlayer / removePlayer / resetMonster / sanitizeName`（世界与玩家管理）
- `resolveSkill / playerMaxHp / playerAttack / realmFor / grantExp / expRatio / hasModule`（境界与灵械解析，present 与 rules 共用）
- `serializePlayer / parseSavedPlayer / restorePlayer`（存档序列化与恢复）
- `config.ts`：`REALMS`、`SKILLS`、`MODULES`、`MONSTERS`、`NODES`、`TIDE`、`HUB`、`RIFT`、`WORLD_BOUNDS` 等类型化内容表与常量

内核里**没有**：`three`、`document`、`Math.random`、`Date`、`fetch`、`async`。
时间只能由调用方通过 `step(world, dt)` 传入；随机只来自 `world.rng`（mulberry32，状态可序列化）。

### present（`src/present/`）

```ts
new Presenter().consume(events, selfId)
new Presenter().update(dt)
new Presenter().frame(cur, prev, alpha, { aspect, selfId }) → ViewModel
cameraHeightFor(aspect) / cameraPose(target, height) / cameraDigest(pose)
```

- 相机是**严格 45° 等距**：`position = target + (h/√2, h, h/√2)`，因此
  `hypot(dx, dz) === position.y - target.y`；横屏取高度 21 的探索视角，竖屏差异只在 `cameraHeightFor`。
- `ViewModel` 包含：`self`（境界/生命/护盾/修为进度/灵械核心/三技能/五灵械含解锁成本/装配数）、`players`（含远端血条比例）、`monsters`（含头顶血条抬高 `headY`）、`nodes`、
  `projectiles`、`camera`、`hud`（潮汐、当前目标、首领、采集提示、消息、全服在线人数）、`sparks`、`rings`、`floats`（世界空间飘字）。
- 技能名与冷却来自 `resolveSkill` + 玩家 `cooldowns`；目标/首领血量与潮汐倒计时都在 `present` 算好，HUD 只写 DOM。
- 特效资源上限：`MAX_SPARKS = 256`、`MAX_RINGS = 24`（与渲染层 `InstancedMesh` 容量对齐）。

### render（`src/render/`）

```ts
createScene(canvas) → { resize, render, project, pickGround, dispose }
createHud(callbacks, { netMode, isConnected }) → { update(vm, project?) }
```

只有这一层允许 `import three` 和写 DOM。
- 静态场景：地面 + 网格 + 边界矮墙 + 灵能路径 + 天工城（平台/金边/灵能环/青铜柱/牌坊）+ 坠星残境（暗盘/紫环/水晶簇/潮汐光柱）+ 边缘岩石水晶。
- **GLB 实体模型**：`render/models.ts` 维护实体 id → `public/models/*.glb` 目录，用 `GLTFLoader` 并发加载；
  首帧先用程序化几何，整批加载完成后 `version + 1`，`scene.render` 检测到版本变化就清空实体缓存并按当前可用模板重建。
  任一模型缺失 / 解析失败只打警告，该实体继续用程序化回退几何（`createPlayerGroup` / `createMonsterGroup` / `createNodeVisual` 里的 fallback 分支）。
  - 玩家：`player.glb`，远端玩家克隆后把 `PlayerBody` / `PlayerGlow` 材质染色；同一模板共享几何 / 材质。
  - 怪物：`monster-wolf/golem/wraith/boss.glb`，克隆后由 `def.scale` 统一缩放；`RingA` / `RingB` 命名节点用于 Boss 脉冲。
  - 节点：`node-spirit/rich.glb` 只提供晶体簇，程序化底座保留；整簇自转 + 浮动由 `syncNodes` 驱动。
  - GLB 由 `scripts/blender/build_models.py`（Blender 5.2 无头）生成，输出到 `public/models/`；材质名保留到 glTF。
- 动态实体按 id 复用：玩家 / 怪物 / 节点模板实例（Remote 染色、朝向、悬浮）；程序化回退几何保留原配色与结构。
- 对象池：火花、光环、投射物各一个固定容量 `InstancedMesh`；目标高亮环单实例复用。
- 世界空间浮层：`scene.project(x, y, z)` 把世界坐标投影到视口像素（在相机背后 / 视口外返回 null），HUD 维护三组按 id 复用的 DOM 池，逐帧只改 `transform`：
  - `#nameplates`：远端玩家名字 + 血量条（本地玩家不显示）
  - `#healthbars`：怪物头顶血条（仅受伤 / 精英 / 当前目标显示，精英金边、Boss 加宽）
  - `#floats`：伤害 / 受击 / 治疗 / 增益飘字（`MAX_FLOATS = 48`，随寿命上升并淡出）
- 颜色集中在 `palette.ts`，换风格只改这一处。

### client（`src/client/`）

- `input.ts`：WASD / 方向键 → 屏幕方向换算成世界方向；左键点击地面点（一次性）；
  `1/2/3`、`E`、`Tab` 一次性动作；窗口失焦清空按键，避免角色一直跑。
- `net.ts`：`resolvePlayerId / resolvePlayerName / rememberPlayerName` 管理 localStorage；
  `connectServer({ name, playerId })` 建立 SSE，按到达间隔估 alpha，轮询每帧返回 `{ prev, cur, alpha, events }`；
  `send(intent)` 走 `POST /api/input?sid=`。
- `main.ts`：固定步长循环；单机直接 `applyIntent` + `step`；联机只发意图并按快照插值。
  联机方向输入变化立即发、静止时每 1/30 秒心跳；动作按键立即发。点击目标由本地用快照怪物坐标解析成 `target` / `clearTarget`。

### server（`src/server/`）

- `worldHost.ts`：创建唯一 `World`，30 Hz `step`，每 2 tick 按连接分别发送 AOI 快照；`openStream` 读档 / 新建玩家并加入世界，
  发 `hello`（`snapshotFor(world, sid, AOI_RADIUS)`）；`broadcast` 对每个连接调用 `snapshotFor` 并用 `eventsForViewer` 过滤事件
  （个人日志只给本人，世界事件按 `AOI_RADIUS + AOI_EVENT_MARGIN` 过滤，全服公告所有人可见）；
  `handleInput` 做连接存在性 / 限流 100 次每秒 / `parseIntent` 校验后 `applyIntent`；
  断线存档并移除玩家（若没有新连接顶替）；5 秒周期保存在线玩家；关闭时保存并结束连接。
- `persist.ts`：`server/data/players/<sid>.json`，原子写（临时文件 + rename），坏档记警告并按新玩家处理。
- `app.ts`：`/api/stream`、`/api/input`、`/api/health` 路由 + `dist/` 静态托管；sid 用 `PLAYER_ID_PATTERN` 校验。
- `index.ts`：环境变量 `PORT`（默认 4531）/ `HOST`（默认 127.0.0.1）/ `SERVE_CLIENT`。

## 3. 关键系统流程

### 3.1 灵械改造功法

`toggleModule` 校验模块存在、归属（`ownedModules`）、灵械槽数量（2）与同功法槽冲突（仅 `passive` 可叠加）。
`unlockModule` 校验在天工城（`inHub`）、核心余额与 `MODULE_COSTS`，扣核心后写入 `ownedModules` 并推送个人提示与光环；
初始拥有 `DEFAULT_OWNED = ["rail-coil", "nano-pod"]`，其余模块需解锁。
`resolveSkill(player, slot)` 是唯一解析点：

| 槽位 | 基础 | 装配对应模块后 |
|------|------|----------------|
| 0 御剑术 | 追踪灵剑投射物（100% 攻击） | 电磁线圈 → 直线贯穿射线（135%）；子母机匣 → 3 枚追踪飞剑（每枚 60%） |
| 1 掌心雷 | 单体（150% 攻击） | 聚能电容 → 链式雷网（至多 4 目标，每个 95%） |
| 2 回春诀 | 回复 38% 最大生命 | 纳米修复舱 → 回复 60% 并附加 30% 护盾（8 秒） |
| 被动 | — | 过载芯片 → 全技能冷却 ×0.8，伤害 ×1.15 |

`rules.ts` 的 `castSkill` 只消费 `SkillSpec`，present 用同一份 `resolveSkill` 展示技能名/描述/冷却上限。

### 3.2 战斗与仇恨

- 怪物固定刷点；死亡后 `respawn` 倒计时复活满血（Boss 由潮汐控制，不自动复活）。
- 每次 `stepMonsters`：脱战判定（目标进安全区 / 超出 `leashRadius`）→ 索敌（范围内最近且不在天工城的玩家）→
  追击 / 近战 / 回刷点。被玩家技能命中但未死会立即把仇恨挂到攻击者（攻击者在安全区除外）。
- 怪物近战 → `damagePlayer`：护盾先吸收，生命 ≤ 0 时传回天工城重生、回满生命、清空冷却与所有仇恨，并在原位置
  产出一圈 `death` 光环 + 个人提示日志。
- 击杀普通怪物：按 `exp` 调用 `grantExp`，产出个人击杀日志；若突破则回满生命并产出 `levelup` 光环 / 金色公告。
- Boss 死亡：清空锁定目标、发出全服公告与 `bossDown` 光环、调用 `rewardBossContributors` 按贡献发奖。

### 3.3 灵脉潮汐

`stepTide` 同时管理阶段切换与场景开关：

- **平静 → 潮汐**：`timeLeft = TIDE.tideDuration`，清空贡献，激活所有 `rich` 节点，`resetMonster` Boss（陨星傀）并推送全服公告 + `tide` / `boss` 光环。
- **潮汐 → 平静**：`timeLeft = TIDE.calmSeconds`，清空贡献，关闭 `rich` 节点，Boss 退场（`alive = false`），推送全服公告 + 光环。
- 节点：`stepNodes` 在潮汐期间给被采的 `rich` 节点计时复活，在平静期强制沉睡；普通节点始终计时复活。
- 贡献：Boss 战期间每次对 Boss 的伤害计入 `tide.contributions[ownerId]`；潮汐期间采集 `rich` 节点 +6。
- Boss 击败结算：有贡献的在线玩家每人修为 +120，最后一击额外 +40，并各自收到个人奖励日志（可触发突破）。

### 3.4 战斗反馈与 AOI

- 内核在伤害 / 受击 / 治疗 / 采集时产出 `float` 事件（带世界 x/z 与文案、色调）；`present.consume` 把事件变成
  `floats` 数组（`MAX_FLOATS = 48`），`update(dt)` 推进上浮与寿命；HUD 用 `scene.project` 把 `floats` 投影到 `#floats`。
- 怪物头顶血条由 HUD 根据 `vm.monsters` 的 `alive / hpRatio / elite / isBoss / headY` 维护：只有受伤、精英或当前锁定目标才创建条。
- `AOI_RADIUS = 26`、`AOI_EVENT_MARGIN = 8`（`config.ts`）：`snapshotFor` 裁剪玩家 / 怪物 / 节点 / 投射物，
  但始终带 `online`（全服在线人数）与 `bossAlive`（陨星傀存活）两个全局标记，避免远端 Boss 不在视野时 HUD 误判「已被讨伐」。
- 本地开发模式仍用全量 `snapshot(world)`，不经过 AOI，方便调试和固定种子复现。

### 3.5 采集、经济与境界

`gatherNode` 找交互距离内最近激活节点：置为冷却、给修为 / 灵械核心（灵机矿 1、灵脉结晶 2）与（稀有 +6）贡献，
推送个人日志 + `gather` 光环/火花。击杀普通怪物时按 `MonsterDef.cores` 发放灵械核心并写入击杀日志；Boss 奖励由
`rewardBossContributors` 统一发放修为与核心（有贡献者 +20 核心，击杀者额外 +10）。玩家状态 `cores` 随存档落盘。
`grantExp` 循环处理逐级突破：每次充满 `expToNext` 就把境界 +1、修为归零、回满生命 / 清空护盾、推送
个人金色突破日志 + `levelup` 光环；已到最高境界时修为归零并显示「境界圆满」。

## 4. 运行模式

| 模式 | 命令 | 世界在哪 | 存档 | 说明 |
|---|---|---|---|---|
| 单进程（开发） | `npm run dev` | 浏览器进程 | 无 | 本地世界，改代码即时生效 |
| 双进程（上线） | `npm run serve` | node 进程 | 有 | 30 Hz 推进、15 Hz 按观察者 AOI 快照；客户端 `?net=server` 连它 |
| 开发前端 + 权威服务端 | `npm run dev` + `npm run serve`，访问 `:4530/?net=server` | node 进程 | 有 | `/api` 由 vite 代理到 4531 |

两侧引用**同一份** `src/kernel`：同种子 + 同意图序列 ⇒ 同 `hashState()`。

## 5. 已知取舍

| 取舍 | 原因 |
| --- | --- |
| AOI 半径固定 26、逐个观察者克隆并序列化快照，没有空间索引 | 原型阶段优先逻辑简单；连接数上量后可换空间哈希 / 分帧广播 / 压缩快照 |
| 客户端不做预测（`?net=server` 时） | 15 Hz 快照 + alpha 插值已够顺滑；预测需要回滚，小服原型不值 |
| 内容表写在 `kernel/config.ts` 而非 `public/data/*.json` | 类型安全且不需要异步加载与内容校验层；后续要外置 JSON 时只替换配置来源 |
| 初始仅开放电磁线圈与纳米修复舱，其余靠灵械核心 + 回天工城解锁 | 让核心经济有消耗口，同时保留「一进游戏就能看到功法变体」的展示效果 |
| 玩家死亡立即回城满血、无惩罚 | 小服探索原型优先降低摩擦 |
| 实体换成 GLB，静态地形 / 地标仍程序化；模型无骨骼动画 | 验证 GLB 资产管线与加载失败回退；朝向 / 悬浮 / 环脉冲由 `scene.ts` 驱动，不引入动画混合器 |
| 目标锁定/攻击只有 2D 平面距离 | 45° 固定俯视下判定与视觉一致，内核不需要高度维度 |
| 没有单测 / 无头模拟 | 仓库规则禁止测试代码；内核仍是纯函数，将来要跑随时可加 |
| 服务端只有一局世界 | 小游戏先跑通「能连上、能同步、能存档」；多线只需把 `world` 换成 Map |

## 6. 改玩法从哪下手

1. 数值与内容：`src/kernel/config.ts`（境界、技能、灵械与解锁成本、怪物刷点与核心掉落、节点、潮汐时序、地图边界、AOI 半径）。
2. 技能变体：`src/kernel/skills.ts` 的 `resolveSkill` + `src/kernel/rules.ts` 的 `castSkill`。
3. 规则：`src/kernel/rules.ts` 的 `applyIntent` / `step` / 各系统子函数；新状态加到 `world.ts` 的 `World` 并保证可序列化。
4. 表现：`src/present/presenter.ts`（插值、HUD 视图、事件特效）；相机只在 `camera.ts` 改。
5. 画面：`src/render/scene.ts`（场景与实体池）、`src/render/models.ts`（GLB 模型目录与加载回退）与 `palette.ts`（配色/容量）；
   模型源在 `scripts/blender/build_models.py`，改完重跑 Blender 无头脚本生成 `public/models/*.glb`。
6. UI：`src/render/hud.ts` + `hud.css` + `index.html` 的骨架元素。
