# 架构说明

本工程由 `Tools/Cli/GameGen` 生成（模板 `game-3d`），遵循 `TEMPLATE-SPEC.md` 的五层结构。
改动前先看本节的数据流与契约，再看具体文件头部的定位注释。

## 1. 数据流

```
        ┌──────────────── ① kernel（纯数据 + 纯函数）────────────────┐
intent ─▶│ applyIntent(world, intent)   place / demolish / restart   │
        │ step(world, DT)              建造进度 → 收入周期 → 访客消费  │
        │ world: { coins, rating, residents, homes, tourists,        │
        │          capacity, stars, achievements[], buildings[] }    │
        └───────────────────────────┬───────────────────────────────┘
                                    │ snapshot(world)（含设施列表，不含 events）
                                    ▼
        ┌──────────────── ② present（纯计算）───────────────────────┐
        │ Presenter.consume(events)   事件 → 火花 / 提示 / 飞币        │
        │ Presenter.update(dt)        火花、飞币行程、投产高亮、toast  │
        │ projectToScreen()           世界点 → stage 像素（条/飞币）   │
        │ Presenter.frame(cur, prev, alpha, opts) → vm               │
        │   插值资源 + 45° 相机姿态 + 设施视图 + 放置预览 + HUD 数值   │
        └───────────────────────────┬───────────────────────────────┘
                                    │ vm
                                    ▼
        ┌──────────────── ③ render（three.js + DOM）────────────────┐
        │ scene.render(vm)     地块、四类设施（InstancedMesh）、      │
        │                      建造中"从地下升起"、选中线框、火花    │
        │ scene.pickGround()   屏幕坐标 → 地面世界点（点击格用）     │
        │ hud.update(vm)       顶部数值、建造栏、进度条层、飞币层     │
        └───────────────────────────────────────────────────────────┘
                                    ▲
        ④ client：input → intent、固定步长累加、视野平移、把 vm 交给 render
        ⑤ server：同一份 kernel + /api/stream + /api/input + 静态托管
```

依赖方向单向：`client → render → present → kernel`，`server → kernel`。

## 2. 契约

### kernel（`src/kernel/index.ts`）

```ts
createWorld({ seed })                     // 世界，全部字段可 JSON 序列化
applyIntent(world, intent)                // place / demolish / restart（唯一写入口）
step(world, dt)                           // 固定步长：建造进度 + 收入周期结算
drainEvents(world)                        // 取走本帧事件
snapshot(world)                           // 浅视图：coins / rating / tourists / capacity / stars / incomeProgress / buildings
hashState(world)                          // FNV-1a 摘要，用于复现对拍
```

内核里**没有**：`three`、`document`、`Math.random`、`Date`、`fetch`、`async`。
时间只能由调用方通过 `step(world, dt)` 传入；随机只来自 `world.rng`（本款地形固定，rng 仅为保留契约）。

### 经济模型（`src/kernel/config.ts`）

| 设施 | 造价 | 评级 | 居住位 | 补给位 | 占格 | 建造 |
|------|------|------|--------|--------|------|------|
| 居住舱 | 30 | +2 | 2 | 1 | 1×1 | 2.4s |
| 补给站 | 90 | +3 | 0 | 6 | 1×1 | 3.4s |
| 精炼厂 | 240 | +4 | 0 | 18 | 2×2 | 4.8s |
| 温室 | 60 | +9 | 0 | 0 | 1×1 | 1.2s |

**沙盒经营，没有倒计时和胜负。** 内核里是两条并行的收入腿：

```
设施(active) ─┬─ score  ──▶ rating ──×1.2──▶ tourists
              │                │                │
              │                │                └─×1%──▶ 单价
              ├─ homes  ──▶ homes 上限 ──▶ residents ──▶ 居住税
              └─ beds   ──▶ capacity ──▶ min(tourists, capacity) ──▶ 消费
                                              │
                                              ▼
                                            coins
```

- `recomputeStats(world)`：遍历已投产设施，累加 `score / homes / beds × (1 + 相邻温室数 × 0.2)`，
  得到 `rating / homes / capacity`，再推出 `tourists = floor(rating × 1.2)` 与 `stars`。
  拆掉住宅时会把超出上限的 `residents` 一并压下来。只在"投产 / 拆除"时调用。
- `growResidents(world, dt)`：殖民者按 `RESIDENT_GROWTH_PER_SECOND` 朝 `homes` 填，约 2 秒一位。
- `advanceIncome(world, dt)`：`incomeProgress` 满一圈结算两笔——
  `rent = floor(residents) × RENT_PER_RESIDENT`、
  `spend = min(tourists, floor(capacity)) × PRICE_PER_TOURIST × (1 + rating × 0.01)`，
  再分别按居住位 / 补给位比例拆成多条 `harvest`（→ 两批飞币）。
- `checkAchievements(world)`：扫 `MILESTONES`，达成的记进 `achievements` 并产出 `achievement` 事件。
- `place()` 会挡下 `def.unlockStars > world.stars` 的请求（`rejected: locked`），
  所以绕过 UI 直接发 intent 也建不了未解锁的设施。

**三个外部压力**叠在上面那条循环上，都在 `rules.ts` 里推进：

| 机制 | 推进 | 影响 |
|---|---|---|
| 氧气 | `settleOxygen()` 与收入同拍（每 3 秒） | 温室产氧 / 殖民者耗氧；低于 20% 容量 → 评级 ×0.7；见底 → 殖民者流失 |
| 沙尘暴 | `advanceWeather()` 每 tick（50s 间隔 / 12s 持续） | 访客 ×0.35，`vm.dust = 1` 让渲染层把天空往暗红推 |
| 补给船 | 同上（80s 间隔 / 10s 加成） | 访客 ×2.5，并按殖民者数发一笔资源 |

派生量分两层，避免"天气一刮基地就掉级"：

- `recomputeStats()`（只在建筑变动时）：`baseRating` / `homes` / `capacity` / `oxygenCapacity` / **星级**
- `refreshDerived()`（每 tick）：`rating = baseRating × 供氧系数`、`tourists = rating × 系数 × 天气系数`

**两段式生命周期**（`Building.phase`）：

```
放下 → building（建造进度 0→1，不计评级、不住人、不接客）
     → active（永久生效；收入周期是全局的，不按设施单独计时）
```

- **建造中也别想蒙混**：`recomputeStats` 只统计 `active`。
- 拆除退 50%（`REFUND_RATIO`），建造中也能拆；资源不足 / 占地冲突 / 越界 / 未解锁会产出 `rejected`。

### 存档（`src/kernel/save.ts` + `src/client/save.ts`）

```
World ──toSave(world, savedAt)──▶ SaveData ──JSON──▶ localStorage / 文件
World ◀──fromSave(unknown)────── SaveData ◀──JSON──┘
```

- **内核只做序列化与校验**（`src/kernel/save.ts`）：`World` 本来就是纯数据，所以 `toSave` 只是挑字段；
  真正的力气花在 `fromSave` 的校验上——版本号、字段类型、数值有限性、设施条目形状，任何一项不对就整体拒绝。
- **存档时间戳由 client 传进来**：内核不读 `Date`，保持这条禁令。
- **只存原始数据**：设施、资源、殖民者、成就、rng 状态。`rating / homes / capacity / tourists / stars`
  都是推导量，`fromSave` 里用 `recomputeStats()` 重算，所以旧存档不会带着过期公式的结果复活。
- **client 负责落地**（`src/client/save.ts`）：localStorage 自动存档（5 秒 + 页面隐藏时补一次）、
  导出 JSON 文件、导入文件。`?net=server` 模式下世界在服务端，客户端存档会与权威世界脱钩，因此不主动存。

### present（`src/present/`）

```ts
new Presenter().consume(events) / update(dt)
new Presenter().frame(cur, prev, alpha, opts) → ViewModel
cameraHeightFor(aspect) / cameraTargetFor(center, aspect) / cameraPose(target, height)
worldToCell(x, z) / DEFAULT_CAMERA_CENTER
```

相机是**严格 45° 等距**：`position = target + (h/√2, h, h/√2)`，因此
`hypot(dx, dz) === position.y - target.y`。两个随宽高比变化的量都在这里：

- `cameraHeightFor(aspect)`：保证 14×14 的整基地（12×12 可建区 + 1 格边距）横向铺满且不被裁。舞台锁定设计比例后 aspect 恒为 390/844，
  所以它实际返回常量 18.55；保留公式而不是写死数字，是为了改设计分辨率时自动跟随。
- `cameraTargetFor(center, aspect)`：底部建造栏比顶部 HUD 高，把 lookAt 目标沿世界 +z 挪一点（竖屏 1.0 / 横屏 0.45），让地块整体上移。

### render（`src/render/`）

```ts
createScene(canvas) → { resize, render, pickGround, dispose }
createHud(callbacks) → { update(vm) }
```

场景是**亮色白天**：红沙平面铺满整屏，远处由暖米色雾渐隐，看不到天空。

- 地面材质用 `MeshLambertMaterial`：`MeshStandardMaterial` 即使 `roughness: 1` 仍有弥散 specular，
  会在相机注视点留一个椭圆亮斑。
- 平面必须细分（64×64）：雾的深度逐顶点插值，4 个顶点的大平面会在中间算错，同样表现为亮斑。
- 光源强度压过低（半球 0.95 / 平行 1.9），亮背景下维持原强度会把纯色打成白色。

DOM 两层：`#bar-layer`（设施头顶进度条，按设施 id 复用节点）与 `#coin-layer`（飞币池，固定 12 个节点）。
位置全部来自 `present/project.ts` 的投影结果，render 只写 `transform`，不自己算坐标。

资产：`public/models/<type>.glb`（源在 `assets/build_buildings.py`）。加载后按材质名合并几何
（`prepareGeometry` 会烘进世界变换并去掉 uv/tangent，属性一致才能 merge），
再为每种（设施类型 × 材质）建一个容量 64 的 `InstancedMesh`。
加载中或失败时用 `createFallbackMeshes` 的程序化圆角方块顶上。

- 只有这一层允许 `import three` 与写 DOM。
- 设施：每种类型一个**固定容量 64 的 InstancedMesh**（`MAX_PER_TYPE = GRID_SIZE²`），运行期只改实例矩阵；选中线框、放置预览、火花各一个对象，不随设施数量增长。
- 火花：固定容量 64 的 InstancedMesh，寿命换成缩放。
- HUD：建造栏卡片由 `BUILDINGS` 一次建好，之后只改 class 与文本；`hud` 不直接改世界，动作经回调交给 client。

## 3. 交互模型

| 操作 | 行为 |
|------|------|
| 点建造栏卡片 / 数字键 `1`~`4` | 选中设施类型（再点一次取消） |
| 点地块空格 | 放下选中的设施（校验在内核，失败给提示） |
| 点已有设施 | 选中它，底部出现「拆除退 N」 |
| 按住拖（位移 ≥ 8px） | 平移视野；拖动结束不触发放置 |
| `Esc` / 右键 | 取消当前选择 |
| `R` | 重开一局 |

点击与拖动靠 **8px 位移阈值**区分（`src/client/input.ts`）：没有这个阈值，想拖地图就会顺手盖一栋房子。

## 4. 运行模式

| 模式 | 命令 | 世界在哪 | 说明 |
|---|---|---|---|
| 单进程（开发） | `npm run dev` | 浏览器进程 | 改代码即时生效，无网络延迟 |
| 双进程（上线） | `npm run serve` | node 进程 | 30 Hz 推进、15 Hz 推快照；客户端 `?net=server` 连它 |

两侧引用**同一份** `src/kernel`：同种子 + 同意图序列 ⇒ 同 `hashState()`。

## 5. 已知取舍

| 取舍 | 原因 |
| --- | --- |
| 固定设计分辨率 390×844 + letterbox | UI 与场景的相对位置在所有设备一致；代价是超宽/超长屏四周留边 |
| 视野只允许 ±0.48 格平移 | 地块已完整入画，更大的平移只会把它推出屏幕边缘 |
| 收入按周期结算而非涓流 | 每 3 秒一次 `served × 单价`，收入成为可见事件（飞币） |
| 访客位置不进内核 | 数量由 `rating` 推出，位置由 present 用确定性哈希沿散步道算——不需要为每个人存坐标 |
| 沙盒无胜负 | 目标从「限时达标」改成「评级 → 访客 / 殖民者 → 收入」的自循环，玩家自己定目标 |
| 住宅与商业分开 | 居住税稳定、消费波动；温室只加评级，逼玩家同时配住宅与商业，而不是堆一种 |
| 基地等级解锁前两种商业设施 | 前几分钟只能建居住舱和温室，节奏才不会一上来就跳到最赚钱的补给站 |
| 建造中用"下沉/升起"而不是压扁 | 压扁会把屋顶拉变形；地面平面不透明，沉下去的部分自然被遮住 |
| 进度条与飞币用 DOM 而不是 3D 精灵 | 终点是 HUD 的 DOM 位置；`projectToScreen` 只算坐标，DOM 只写 transform，两边互不越界 |
| 飞币池上限 12，满了合并金额 | 一次波动结算几十栋设施时逐个飞会刷屏，合并成"这一波一起收" |
| 资源显示插值、设施不插值 | 设施是离散事件，插值没有意义；资源是连续量，插值避免 30 Hz 跳字 |
| 不预测（`?net=server` 时） | 15 Hz 快照 + alpha 插值足够；预测要回滚，单机经营不值 |
| 设施用 GLB（Blender 导出）+ 程序化回退 | 模型提供细节，回退保证缺资产也不黑屏；两者共用同一套实例矩阵，切换不闪 |
| 模型按材质合并后再实例化 | Blender 每栋 6~10 个 mesh，直接 clone 会让 64 座设施变成几百 draw call；合并后每类设施只剩几个 InstancedMesh |
| 服务端只有一局世界 | 小游戏先跑通"能连上、能同步"；多房间把 `world` 换成 Map |
| 没有单测 / 无头模拟 | 仓库规则禁止测试代码与测试流程 |

## 6. 改玩法从哪下手

1. 数值：`src/kernel/config.ts`（设施表、评级/居住位/补给位、解锁基地等级、居住税、访客系数、单价、里程碑）。
2. 新设施：`config.ts` 的 `BUILDINGS` 加一条 + `src/render/palette.ts` 的 `BUILDING_LOOK` / `src/present/presenter.ts` 的 `BUILDING_HEIGHT` 加对应项。
3. 规则：`src/kernel/rules.ts` 的 `place` / `demolish` / `step`。
4. 构图：只在 `src/present/camera.ts` 改。
5. 画面：`src/render/scene.ts`（几何与材质）、`palette.ts`（配色）。
6. UI：`src/render/hud.ts` + `hud.css` + `index.html`。
