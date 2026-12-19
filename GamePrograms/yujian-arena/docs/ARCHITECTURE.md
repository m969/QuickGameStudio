# 架构说明

本工程由 `Tools/Cli/GameGen` 的 `game-3d` 模板生成，遵循 `TEMPLATE-SPEC.md` 的五层结构；
在其上重做为**横屏修仙题材多真人房间 TPS**：三种剑气武器 + 三种防御法器 + 五种五行灵器（各含主动 + 被动）+ 阵亡选装 + 天雷 / 御风，
支持**自由混战（ffa）**与 **4v4 四象对阵（team4v4）**两种模式与两套地图。

## 1. 数据流

```
        ┌──────────────── ① kernel（纯数据 + 纯函数）────────────────────┐
intent ─▶│ applyIntent(world, intent)  按 playerId 写入输入 / 冲刺 / 选装 / 重开 │
        │ step(world, DT)             30 Hz：AI → 移动 → 分离 → 飞行物 →      │
        │                    地面区域/灼烧 → 施放剑气/灵器/天雷 → 重生 → 胜负  │
        │ world: { mode, players(team/weapon/artifact/spirit/shield/状态),     │
        │          bullets, zones, … }                                        │
        └───────────────────────────────┬───────────────────────────────┘
                                        │ snapshot(world)（不含 events）
                                        ▼
        ┌──────────────── ② present（纯计算）───────────────────────────┐
        │ Presenter.consume(events, selfId)  事件 → 火花 / 冲击波 / 提示 / 音效 │
        │ Presenter.update(dt)               表现时钟与粒子 / 冲击波 / 提示衰减 │
        │ Presenter.frame(cur, prev, alpha, opts) → vm                    │
        │   多玩家 / 飞行物插值 + 区域透传 + TPS 相机 + 双模式掩体 + HUD / 排行  │
        └───────────────────────────────┬───────────────────────────────┘
                                        │ vm
                                        ▼
        ┌──────────────── ③ render（three.js + DOM + WebAudio）─────────┐
        │ scene.render(vm)   按 vm.mode 切换两张地图；角色/掩体/剑气/五行区域 │
        │ scene.project()    世界坐标 → 屏幕像素（姓名牌）                  │
        │ hud.update(vm)     状态栏 / 队伍比分 / 排行 / 冷却 / 阵亡选装 / 结算 │
        │ audio.update(vm)   按 vm.sounds 程序化合成音效                    │
        └───────────────────────────────────────────────────────────────┘
                                        ▲
        ④ client：键鼠 / 触屏输入（含 1/2/3 键）→ Intent、固定步长、视角预测
        ⑤ server：多房间 roomHost：按首次连接 mode 建房 + SSE/POST + 静态托管
```

依赖方向单向：`client → render → present → kernel`，`server → kernel`。

## 2. 契约

### kernel（`src/kernel/index.ts`）

```ts
createWorld({ seed, mode? })                  // mode: "ffa" | "team4v4"
addPlayer(world, { id, name, isBot?, team?, spiritId? }) // 4v4 自动平衡分队；分配配色/队伍/默认装备
removePlayer(world, playerId)                 // 同时清掉该玩家的飞行物与地面区域
resetRound(world)                             // 保留席位/队伍/配色/装备，重置分数/位置/区域与状态
chooseSpawn(world, team?)                     // 按模式/队伍选点
clampToArena(x, z, radius, mode?)
applyIntent(world, intent)                    // input / dash / loadout / restart
parseIntent(raw)                              // 网络边界校验（loadout 含 weaponId / artifactId / spiritId）
step(world, dt)
drainEvents(world)
snapshot(world)                               // 带 mode / winnerTeam / 玩家队伍装备灵器护盾状态 / 子弹 weaponId / zones
hashState(world)
hasLineOfSight(x0, z0, x1, z1, time, mode?)   // XZ 线段 vs 当前模式掩体圆柱
obstaclePose(obstacle, time)                  // 掩体（含移动）在任意世界时间的位置
```

- 意图类型：

```ts
type AimRay = { x; y; z; dx; dy; dz } // 准星射线：相机位置 + 单位视线方向，由客户端从 cameraPose 生成随 input 上报
type Intent =
  | { type: 'input'; playerId; moveX; moveZ; yaw; pitch; fire; spirit; thunder; aim: AimRay }
  | { type: 'dash'; playerId }
  | { type: 'loadout'; playerId; weaponId: WeaponId; artifactId: ArtifactId; spiritId: SpiritId }
  | { type: 'restart'; playerId }
```

- `loadout` 只在 `world.phase === "playing" && !player.alive` 时生效：更新 `weaponId` / `artifactId` / `spiritId`，
  重生时按新法器设置护盾（护体玉符 25 / 玄龟甲 0 / 回春葫芦 0），减伤（玄龟甲 ×0.75）与击杀回血（回春葫芦 +30）在 `applyDamage` 中结算；
  五行灵器槽 `spiritId` 对应主动技能与常驻被动，重生时冷却清零。
- 数值表（`config.ts`）：
  - `MODE_CONFIGS`：`ffa`（半径 28、10 击败、150s、无队伍）/ `team4v4`（半径 34、队伍累计 24 击败、150s、每队 4 人）
  - `WEAPONS`：`qingfeng`（拂云：20 伤害 / 0.22s / 36 速 / 单发）、`chongyue`（镇岳：46 / 0.62s / 30 速 / 半径 0.42 / 视觉 ×1.45）、
    `liuguang`（流光：12×3 三向散射 ±0.13 rad / 0.34s / 40 速 / 视觉 ×0.78）
  - `ARTIFACTS`：`huyu`（护盾 25）、`xuanjia`（减伤 25%）、`huichun`（击杀回血 30）
  - `SPIRITS` / `SPIRIT_TUNING`：五行灵器表（`metal` 太白剑匣 / `wood` 青帝灵种 / `water` 玄冥灵珠 / `fire` 离火灵符 / `earth` 后土灵印），
    含主动数值（冷却 / 半径 / 伤害 / 延迟等）与被动系数；`MAX_ZONES = 48` 为同屏地面区域上限；`BOT_SPIRIT_COOLDOWN_SCALE = 1.75`
  - `OBSTACLES`（ffa 13 个）/ `TEAM_OBSTACLES`（4v4 14 个），统一 `obstaclesFor(mode)` 取表；`obstaclePose(def, time)` 统一求位姿
  - `SPAWN_POINTS`（ffa 外圈 8 点）/ `TEAM_SPAWN_POINTS`（A 队 z<0 四点、B 队 z>0 四点，180° 对称），`spawnPointsFor(mode, team)`
  - `TEAM_COLOR_INDICES`：A 队冷色 [0,7,3,2]，B 队暖色 [1,4,5,6]
- 飞行物：仅生成剑气（`BulletState.kind = 'sword'`；类型保留 `'talisman'` 以兼容既有实例池渲染），
  `weaponId` 决定剑气的伤害 / 碰撞半径 / 寿命 / 视觉缩放。扫掠线段分别与当前模式场地边界、地面、`obstaclesFor(mode)`、玩家圆柱求最近命中。
  剑气发射时俯仰强制为 0（`vy = 0`、枪口高度固定为 `SWORD.muzzleHeight`），只沿水平面飞行。
- 五行灵器主动 / 天雷落点：`resolveAimTarget` 取 `player.input.aim` 与地面（`y = 0.05`）及当前模式掩体（含移动掩体当前位姿，有限高竖直圆柱侧面 + 顶面）的最近交点，
  落点 x/z 夹进场地（`AIM.clampMargin`）；射线指向天空或未收到射线时回退到沿 `player.yaw` 水平前方（各灵器 22~26 / 天雷 14 单位）地面。
  灵器主动在 `castSpirit` 中施放并写入 `world.zones`（`vines` / `ice` / `fire` / `swordArray` / `rockfall`）；
  天雷在交点直接结算 `thunder` 范围伤害，二者均无飞行过程；机器人由 `botAimAtGround` 生成指向目标脚下的准星射线。
  `parseIntent` 校验 `aim` 字段有限且方向非零，`applyIntent` 把射线单位化后写入 `player.input.aim`。
- 五行灵器机制（`castSpirit` / `updateZones` / `updateBurns` / `resolveRockfall` / `applyDamage` / `movePlayer`）：
  - 金 · 庚金剑阵：`swordArray` 区域周期寻找最近敌人刺击（3 剑 × 16 伤害），无敌人驻留；施放时斩断重叠藤蔓（金克木），
    落在火区或被灼烧目标触发时后续伤害 ×0.65（火克金）；被动剑气伤害 +12%（只作用于 `updateBullets` 的剑气，不影响灵器与天雷）。
  - 木 · 青木缚：`vines` 区域对敌人减速 35%、中心周期定身（0.85s / 锁定 2.4s），施法者在己方藤蔓内周期回血；被动提高受到的治疗 25%。
  - 水 · 玄水寒潮：`ice` 区域对敌人减速 40%，施放时熄灭重叠火区并清除己方灼烧（水克火）；被动减速抗性 30%、移速 +4%，无视自身区域。
  - 火 · 离火符：半径爆炸 + 附加 `burnTime` 灼烧并留下 `fire` 区域周期续灼烧；命中藤蔓时点燃并扩大范围（木生火，`affectsAllies` 火区可灼烧队友）；被动对灼烧目标伤害 +10%。
  - 土 · 戊土落石：`rockfall` 预警后由 `resolveRockfall` 结算范围伤害 / 击退 / 击倒，砸碎重叠冰面（土克水），藤蔓内目标伤害 ×0.6（木克土）；不生成掩体、不参与碰撞；被动所有受伤 -6%。
  - 灼烧 `burnTime / burnTick` 在 `updateBurns` 周期跳伤（跳伤不吃火脉被动增伤）；定身 / 击倒由 `rootTime` 在 `movePlayer` 中禁止移动与御风。
- 队伍规则：4v4 中 `sameTeam` 的玩家彼此不造成伤害——己方剑气穿过队友（跳过碰撞），
  常规灵器伤害与天雷落点忽略队友与施法者；被离火符点燃的藤蔓火区 `affectsAllies = true` 会灼烧站在上面的队友（不伤施法者），
  机器人只把敌人作为目标。
- 胜负：ffa 用个人击败（`winnerId` / `winnerName`）；4v4 汇总队伍击败，先到 24 或时间到队伍击败高者胜，
  写入 `winnerTeam`（`winnerId = null`，`winnerName = "A 队" | "B 队"`，同分平局）。
- 视线遮挡：`hasLineOfSight(x0, z0, x1, z1, time, mode)` 在 XZ 平面做线段与 `obstaclesFor(mode)` 圆形截面求交；
  机器人 AI 只对视线可达的最近敌人瞄准 / 开火，无可见目标时朝最近敌人带切向分量移动绕出遮挡。
- 内核里**没有**：`three`、`document`、`Math.random`、`Date`、`fetch`、`async`；随机只来自 `world.rng`。

### present（`src/present/`）

```ts
new Presenter().consume(events, selfId)
new Presenter().update(dt)
new Presenter().frame(cur, prev, alpha, { selfId, aspect, viewYaw, viewPitch, room, online }) → ViewModel
cameraPose(subject, { aspect }) → { position, target, fov }
```

- 相机是**越肩第三人称**：约定 `yaw=0` 朝 `+Z`，正 yaw 左转，正 pitch 抬头；屏幕右向量 `(-cos yaw, 0, sin yaw)`；
  `position = 胸口(1.45)+高度 - forward*距离 + right*越肩`，`target = position + forward*12`，低于 `minY` 钳到 0.35；
  横屏为默认形态（竖屏由 `hud.css` 的 `#rotate-overlay` 提示旋转）。
- `frame()` 使用插值后的世界时间 `worldTime = lerp(prev.time, cur.time, alpha)`（重开回退时取 `cur.time`）：
  - 计算当前模式 `obstaclesFor(cur.mode)` 的 `movingObstacles` 位姿；
  - 不再按 `hasLineOfSight` 计算可见性；被掩体遮挡的敌人仍正常显示模型与姓名牌；
  - 子弹插值按 id 匹配，携带 `weaponId` 与 `scale = WEAPONS[weaponId].scale`；
  - 玩家视图携带 `team` / `weaponId` / `artifactId` / `spiritId` / `shield` / `burnTime` / `rootTime`；
  - `zones` 直接透传快照里的五行地面区域。
- `HudData`：`mode / modeTitle / teamMode / selfTeam / teamKillsA / teamKillsB / selfShield / selfWeaponId / selfArtifactId / selfSpiritId / winnerTeam / selfWon / scoreLimit / spiritCd / thunderCd / dashCd…`；
  `ViewModel`：`mode / players / bullets / zones / camera / hud / sparks / sounds / shockwaves / movingObstacles`。
- 事件表现：`spirit` 事件按 `spiritId` 取配色；`phase = "cast"` 播放施法爆点 + 扩散光环 + `spirit` 音效，
  `phase = "impact"` 对火 / 土播放爆裂冲击波与 `explode` 音效，对金 / 木 / 水播放心得反馈；`thunder` 冲击波带紫色。
- 音效队列 `sounds` 按本地玩家位置距离衰减（15 单位内基本满音量、34 外最低 0.12）与相机右向量声像 `[-0.8,0.8]`；
  终局胜利 / 失败按 `winnerTeam === selfTeam` 或 `winnerId === selfId` 判断。

### render（`src/render/`）

```ts
createScene(canvas) → { resize, render, project, dispose }
createHud({ restart, onLoadout }, doc?) → { update(vm, project) }
createAudio() → { unlock, update(vm), toggle, isEnabled, dispose }
```

只有这一层允许 `import three`、写 DOM / GLSL 和碰 WebAudio。

- **双模式地图**：`createArenaMap(mode)` 分别创建 `ffa` 与 `team4v4` 两套 `ArenaMap`（独立地面 Shader / 底座 / 岩体 / 金边环 / 掩体槽位），
  `render()` 按 `vm.mode` 切换整组显隐，只更新当前地图的 `uTime` 与移动掩体根节点。
  地面 `GROUND_FRAGMENT` 新增 `uArenaRadius`（边界 / 金嵌环 / 莲花瓣随半径缩放）与 `uTeamMode`
  （4v4 半场冷暖染色、中线与双侧阵线金纹）。
- **GLB 资产**：`GLTFLoader` 加载 `public/models/*.glb` → `mergeByMaterial` 按材质名合并网格并转 `MeshToonMaterial`；
  掩体占位由 `createFallbackProp` 提供，`replaceProps(kind, template)` 会替换**两张地图**中所有同类槽位；
  模型缩放由 `PROP_VISUAL_SCALE`（塔 1.15 / 石灯 1.35 / 石碑 1.25）统一。
- **角色**：按 8 套配色克隆 `cultivator.glb` 模板并替换 `robe` / `jade` 材质；身侧挂一把漂浮的本命飞剑（染色）；4v4 中色板索引按队伍分配。
  阵亡的玩家模型 / 阴影跳过渲染（掩体遮挡不再隐藏角色）。
- **剑气**：`createSwordQiGeometry` 生成新月形平面几何，亮核 + 外层加色光晕两层 `InstancedMesh`（容量 96），
  每实例 `scale = bullet.scale`（武器表决定大小），新月横向铺开且弧顶对齐飞行方向（两角左右后掠）；旧符箓 GLB 实例池保留用于兼容。
- **五行区域**：地面发光圆盘 + 外环两层 `InstancedMesh`（各 `MAX_ZONES` 容量），按 `zone.kind` 取五行配色；
  落石预警随剩余寿命收缩闪烁，其余区域按 `life / maxLife` 淡出。
- **HUD / 装备选择**：顶栏（生命 / 护盾 / 击败 / 阵亡 / 装备（武器·法器·灵器）/ 倒计时 / 房间与模式 / 队伍比分 / 目标 / 排名）、
  积分榜（带 A/B 队标）、姓名牌（`[A]/[B]` 前缀）、技能冷却条（`1/右键` 灵器槽动态显示五行徽记 / 主动名 / 冷却、`2/Q`、`3/Shift`）、击杀提示池、结算层。
  阵亡时 `#loadout` 覆盖层显示 3 张武器卡 + 3 张防御法器卡 + 5 张五行灵器卡与 4 秒倒计时，
  点击卡片调用 `onLoadout(weaponId, artifactId, spiritId)`；覆盖层出现时释放鼠标指针锁定，重生后自动隐藏（需点击画布重新锁定）。
- **音效**：`audio.ts` 用振荡器 + 确定性噪声缓冲 + 包络 + `StereoPanner` 合成全部音效；剑气音效为 4 层叠加（三角波下滑 + 锯齿泛音 + 带通破空 + 高频尾音），主增益 0.55 → 压缩器。

### client（`src/client/`）

- `input.ts`：键鼠（指针锁优先，失败回退拖拽）与触屏（左摇杆 + 右侧滑屏 + 剑气 / 五行灵器 / 天雷 / 御风按钮）统一输出 `InputFrame`；
  键盘 `1` → 五行灵器主动、`2` → 天雷、`3` → 御风（同时保留右键 / Q / Shift / 空格）；三个动作均有边沿锁存，同帧按下松开也至少上报一帧；
  `window` 捕获阶段拦截 `contextmenu`，右键不弹浏览器菜单。
- `net.ts`：`ConnectOptions` 新增 `mode`，SSE 查询串带 `mode=ffa|team4v4`；`sid` / 昵称存 `localStorage`；
  接收 `hello / snapshot` 维护插值样本；POST 意图串行发送。
- `main.ts`：
  - 开始面板模式选择（自由混战 / 4v4 四象对阵，支持 `?mode=team4v4` 预选），本地 4v4 创建 1 真人 + 7 机器人；
  - 阵亡选装回调把 `onLoadout(weaponId, artifactId, spiritId)` 转成 `{ type: "loadout", ... }` 意图；在线/本地共用；
  - 本地演练给机器人轮流分配五种五行灵器，便于本地观察生克；
  - 本地预测 `viewYaw/viewPitch`；首次快照、重生、重开时对齐；每个 `input` 意图用 `present/camera.ts` 的 `cameraPose` 从本人位置与预测视角生成准星射线 `aim`（本人镜头中心即准星方向），随意图上报；触屏辅助瞄准跳过队友与被 `hasLineOfSight(..., snap.mode)` 遮挡的目标；
  - 构建开始面板、加入房间、模式切换与 URL 分享参数（`net / room / name / mode`）。

### server（`src/server/`）

- `roomHost.ts`：`openStream(sid, room, name, mode, req, res)`；`getOrCreateRoom(code, mode)` 只在首次建房时用 `createWorld({ seed, mode })`，
  已有房间沿用原模式；`addPlayer` 自动分队（4v4 单队最多 4 人）与分配队伍配色；`handleInput` 接受 `loadout`（内核校验阵亡状态）；
  每次意图成功应用后广播快照（含 `mode / winnerTeam / team / weaponId / artifactId / spiritId / shield / 状态 / zones / bullets.weaponId`）。
- `app.ts`：`/api/stream` 解析 `mode` 后传给 `openStream`；其余路由与静态托管不变。
- `index.ts`：`PORT`（默认 4561）、`HOST`、`SERVE_CLIENT` 等环境变量。

## 3. 运行模式

| 模式 | 入口 | 世界在哪 | 说明 |
|---|---|---|---|
| 本地演练 | `npm run dev`（无服务端）/ `?net=local` | 浏览器进程 | 自由混战 1 真人 + 3 机器人；4v4 为 1 真人 + 7 机器人 |
| 在线房间 | `npm run serve` 托管 dist；或 `npm run dev` + `npm run serve` + `?net=server` | node 进程（多房间） | 每房间最多 8 真人，首次连接 `mode` 决定模式，30 Hz 推进 / 15 Hz 快照 |
| 模式探测 | 不带 `?net` | — | `GET /api/health` 返回 `rooms:number` 时默认在线，否则本地 |

## 4. 已知取舍

| 取舍 | 原因 |
|---|---|
| 越肩相机替代固定 45° 俯视 | TPS 类型需要；公式集中在 `present/camera.ts`，render 不重算角度 |
| 本人视角预测、位置不预测 | 转向对延迟最敏感，先用最小改动解决手感；移动 / 命中的延迟由服务端权威承受 |
| 30 Hz 模拟 + 扫掠飞行物判定 | 遵守模板固定步长；扫掠避免高速剑气在 30 Hz 下穿透玩家 |
| 五行灵器主动 / 天雷按准星射线与地面或掩体交点释放 | 落点与准星所指一致；客户端以渲染相机姿态生成射线随意图上报，内核统一求交与结算，无飞行延迟 |
| 五行灵器五选一占原符箓槽，主动 + 被动；相克只做互动、相生只做「木生火」 | 不增加按键、不做五个职业与硬伤害倍率；规则集中在 `SPIRIT_TUNING` 与 `castSpirit / updateZones`，便于调整数值 |
| 落点求解用地面平面 + 掩体有限高竖直圆柱（侧面 + 顶面） | 与掩体碰撞形状一致；移动掩体用 `obstaclePose(def, world.time)` 取当前位姿，确定性可复现 |
| 3 种剑气 / 3 种防御法器 / 5 种五行灵器均为数值与状态表 | 用最少代码扩展流派与选装；五行区域用圆盘 + 光环实例表现，不额外制作模型 / 骨骼动画 |
| `loadout` 只允许阵亡状态 | 防止战斗中即时换装；4 秒重生倒计时内可直接点击卡片重选，不暂停倒计时 |
| 4v4 自动平衡分队 + 友军免伤 + 队伍配色组 | 房间无房主分队界面；自动分队保证人数公平，冷暖色组与队标让 PvP 可读 |
| 4v4 独立半径 34 场景与双模式地图组 | 需要独立地图与队伍空间；预建两套 `ArenaMap` 按 `vm.mode` 切换，避免运行期重建 GLB |
| 移动掩体用 `obstaclePose(def, time)` 纯函数驱动，不存额外世界状态 | 快照无需重复带掩体坐标；确定性与回放一致，客户端用插值世界时间同步 |
| 视线遮挡用 XZ 平面线段 vs 圆形截面求交，仅用于机器人 AI 与触屏辅助瞄准 | 掩体高度均高于视线；计算便宜，服务端 / 客户端同公式 |
| 被掩体遮挡的敌人不隐藏模型 / 姓名牌 | 避免角色“突然隐身”影响可读性与对战公平 |
| 旧符箓 GLB 实例池保留，剑气用新月形双层几何，五行区域用圆盘 + 外环实例池 | 剑气是能量斩击而非实体兵刃；旧符箓槽已替换为五行灵器，保留旧池不影响玩法 |
| 触屏辅助瞄准放客户端并跳过队友 / 遮挡目标 | 只影响输入视角，不改变内核规则与确定性 |
| 阵亡选装层出现时释放鼠标指针锁定 | 指针锁定时点击事件被画布截获，释放后才能点击卡片；重生后点击画布重新锁定 |
| 无单测 / 无无头模拟 | 仓库规则禁止测试代码 |

## 5. 改玩法从哪下手

1. 数值 / 模式 / 武器 / 法器 / 五行灵器 / 掩体：`src/kernel/config.ts`（`MODE_CONFIGS / WEAPONS / ARTIFACTS / SPIRITS / SPIRIT_TUNING / OBSTACLES / TEAM_OBSTACLES / SPAWN_POINTS / TEAM_SPAWN_POINTS`）。
2. 规则：`src/kernel/rules.ts` 的 `step()`、`updateBullets()`、`updateZones()`、`castSpirit()`、`updateBurns()`、`updateCasts()`、`applyDamage()`、`updateBots()`、`checkRoundEnd()`；
   新状态加到 `world.ts` 并保证可序列化。
3. 事件表现与 HUD 数据：`src/present/presenter.ts` 的 `consume()` 与 `frame()`。
4. 相机：只在 `src/present/camera.ts` 改 `TPS_CAMERA`。
5. 画面与地图：`src/render/scene.ts`（`createArenaMap` / `GROUND_FRAGMENT` / 剑气与五行区域池）、`palette.ts`、`public/models/*.glb`。
6. UI：`src/render/hud.ts` + `hud.css` + `index.html`（装备选择卡片、模式选择、队伍比分、技能冷却、结算层）。
7. 音效：`src/render/audio.ts` 的 `playCue()` 与 `THROTTLE`。
8. 联机：`src/server/roomHost.ts`（房间 / 模式 / 广播）+ `src/client/net.ts` + `main.ts` 的 `startNet` / `startLocal`。
