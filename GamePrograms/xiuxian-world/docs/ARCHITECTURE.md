# 架构说明

**《问道九州》**（工程名 `xiuxian-world`）——横屏固定 45° 俯视的修仙题材小服级 MMO 探索原型。
当前已完成 M0~M4：数据驱动内容表、小服级权威世界联机（SSE + POST）、探索 + 4 段任务链、背包装备、技能、掉落与持久化存档。

改动前先看本文的数据流与契约，再看具体文件头部的定位注释。

## 1. 数据流

```
public/data/*.json ──parseContent/validateContent──▶ Content（静态内容表）
                                                          │
        ┌──────────────── ① kernel（纯数据 + 纯函数）────────────────────────┐
intent ─▶│ applyIntent(world, playerId, intent)                                │
        │ step(world, DT)   玩家移动/普攻/技能 → 妖物 AI → 分离 → 掉落拾取     │
        │ world: { players, monsters, drops, rng, time, ticks, events }      │
        └───────────────────────────────┬────────────────────────────────────┘
                                        │ snapshotFor(world, viewerId, AOI_RADIUS)
                                        ▼
        ┌──────────────── ② present（纯计算）────────────────────────────────┐
        │ Presenter(content).consume(events)  事件 → 飘字 / 特效 / 日志        │
        │ Presenter.update(dt)                表现时钟                        │
        │ Presenter.frame(cur, prev, alpha, { aspect, ui }) → ViewModel       │
        │   插值 + 45° 相机 + 自身/目标/任务/对话/背包/技能栏数据              │
        └───────────────────────────────┬────────────────────────────────────┘
                                        │ vm
                                        ▼
        ┌──────────────── ③ render（three.js + DOM）────────────────────────┐
        │ scene.render(vm, dt)   地形/障碍/NPC + 对象池实体 + 特效池           │
        │ scene.pickGround()     屏幕坐标 → 地面世界点（点击移动/选中）        │
        │ scene.project()        世界坐标 → 屏幕像素（姓名牌 / 飘字）          │
        │ hud.update(vm, project) 横屏 HUD、对话、背包、技能栏、日志、DOM 池   │
        └────────────────────────────────────────────────────────────────────┘
                                        ▲
        ④ client：输入采集 → Intent；固定步长累加；单机本地世界 / 联机 SSE+POST
        ⑤ server：同一份 kernel；worldHost 30Hz 推进、15Hz 按观察者裁剪快照、意图限流、存档
```

依赖方向单向：`client → render → present → kernel`，`server → kernel`。

## 2. 契约

### kernel（`src/kernel/index.ts`）

```ts
// 模板六个核心入口
createWorld({ seed, content })             // 世界，全部字段可 JSON 序列化（content 为静态表，不进摘要）
applyIntent(world, playerId, intent)       // steer / moveTo / target / clearTarget / useSkill /
                                           // acceptQuest / turnInQuest / equipItem / unequipSlot / useItem
step(world, dt)                            // 固定步长推进
drainEvents(world)                         // 取走本帧事件
snapshot(world)                            // 契约入口：取字典序第一个玩家作为观察者
hashState(world)                           // FNV-1a 摘要（排除 content 与 events，玩家键排序）

// 多玩家联机所需额外入口
snapshotFor(world, viewerId, radius)       // 按观察者距离裁剪玩家/妖物/掉落（AOI）
parseIntent(raw)                           // 把网络收到的未知 JSON 校验成 Intent 或 null
parseContent(raw) / validateContent(raw)   // 内容表统一校验
serializePlayer / parseSavedPlayer / restorePlayer  // 存档序列化与还原
```

内核里**没有**：`three`、`document`、`Math.random`、`Date`、`fetch`、`async`。
时间只能由调用方通过 `step(world, dt)` 传入；随机只来自 `world.rng`（mulberry32，状态可序列化）。
玩家最大生命 / 攻击力是派生量：升级、穿脱装备、读档都统一走 `recomputeStats`。

### present（`src/present/`）

```ts
new Presenter(content).consume(events)
new Presenter(content).update(dt)
new Presenter(content).frame(cur, prev, alpha, { aspect, ui }) → ViewModel
cameraHeightFor(aspect) / cameraPose(target, height) / cameraDigest(pose)
```

相机是**严格 45° 等距**：`position = target + (h/√2, h, h/√2)`，
因此 `hypot(dx, dz) === position.y - target.y`。横屏取 `MIN_HEIGHT = 18` 的探索视角，竖屏兜底抬高，差异只在 `cameraHeightFor(aspect)`。

### render（`src/render/`）

```ts
createScene(canvas, content) → { resize, render, pickGround, project, dispose }
createHud(actions)           → { update(vm, project) }
```

只有这一层允许 `import three` 和写 DOM。玩家 / 妖物 / 掉落 / 特效使用对象池；
姓名牌（160 上限）与飘字（32 上限）使用 DOM 池，运行期不随事件无限增长。
地形平面用 `render/groundTexture.ts` 生成确定性无缝贴图（颜色 + 高度凹凸），要素与配色对齐 `assets/generated/ground/` 的 ComfyUI MOSS 参考图：草地底噪、苔藓/泥土斑块、草叶、裸土碎石簇与裂纹；营地石台用同模块生成石板贴图（三层环石拼缝 + 苔痕 + 细裂纹）；网格线降为半透明辅助线，运行时不引入外部图片资源。
`render/models.ts` 负责载入 `public/models/*.glb`（Dust3D 低模、带 `idle`/`walk` 动画）：
模板按名只解析一次，实例经 `SkeletonUtils.clone` 克隆后同样入池；模型未就绪或缺失时，
`scene.ts` 沿用原来的程序化人形 / 树石占位，载入成功后静态 NPC 与障碍一次性替换，动态实体在下一帧同步时切换。

### server（`src/server/`）

```ts
createAppServer({ root, serveStatic, content }) → { listen(port, host), close() }
createWorldHost({ root, content, seed }) → { openStream, handleInput, health, close }
loadServerContent(root) / loadSavedPlayer(root, id) / savePlayer(root, id, player)
```

接口：

| 端点 | 说明 |
|------|------|
| `GET /api/stream?sid=&name=` | SSE：`hello`（内容表 + 玩家初始快照）→ `snapshot`（15 Hz，含过滤后事件） |
| `POST /api/input?sid=` | 单条 Intent；限流 50 次/秒/连接；结构校验失败 400 |
| `GET /api/health` | tick / time / players / connections / monsters / drops |

## 3. 运行模式

| 模式 | 命令 | 世界在哪 | 内容表来源 | 存档 |
|---|---|---|---|---|
| 单机开发 | `npm run dev`（4490） | 浏览器进程 | `fetch public/data/*.json` | 不落盘，刷新新局 |
| 联机 | `npm run serve`（4491）+ `?net=server` | node 进程（30 Hz） | 服务端 hello 下发 | `server/data/players/<sid>.json` |

两侧引用**同一份** `src/kernel`：同种子 + 同意图序列 ⇒ 同 `hashState()`。

## 4. 关键系统边界

| 系统 | 落点 | 硬规矩 |
|------|------|--------|
| 内容表 | `public/data/*.json` + `kernel/content.ts` | 客户端/服务端共用同一校验；缺字段或引用不完整直接启动失败 |
| 属性 | `kernel/stats.ts` | `recomputeStats` 是唯一算属性的地方，派生量不存盘 |
| 背包/装备 | `kernel/inventory.ts` | 操作返回 `ActionResult`，失败带中文原因，不抛异常 |
| 发奖 | `kernel/rewards.ts` | 击杀修为与任务奖励都走 `grantExp / grantItems / grantRewards` |
| 任务 | `kernel/quests.ts` | 内核校验接取/交付；收集类进度从背包实时推导；交付先扣物品再发奖 |
| 战斗/技能 | `kernel/rules.ts` | 移动、普攻、技能、妖物 AI、掉落全部按固定 tick 推进；随机走 `world.rng` |
| 存档 | `kernel/save.ts` + `server/persist.ts` | 坏档过滤坏引用；临时文件 + rename 原子写；断线/周期/关闭时保存 |
| 网络裁剪 | `kernel/rules.ts` + `server/worldHost.ts` | 快照按观察距离裁剪；个人事件只发本人，世界事件按半径过滤 |
| UI 交互 | `render/hud.ts` + `client/main.ts` | render 只发语义动作（接取/交付/穿脱/使用/施法），client 转成 Intent |

## 5. 已知取舍

| 取舍 | 原因 |
| --- | --- |
| 横屏固定 45° 俯视（偏离 §8.5 竖屏分区） | 已定方向：横屏 MMO 探索取向，画面中央留给探索视野 |
| SSE + POST 而非 WebSocket | 沿用 `xiuxian-dungeon` 已验证骨架、零新增依赖；探索与任务链对延迟不敏感；对象池与内核不依赖传输层，后续可换 WS |
| 客户端不做预测 | 先跑通权威同步与完整玩法闭环；弱网延迟感可接受，需要时再加预测/回滚 |
| AOI 用线性距离扫描而不是空间网格 | 50~100 玩家 + 十余只妖物的规模下每 15 Hz 的扫描开销可忽略，先保持内核简单 |
| 存档每玩家一个 JSON 文件 | 100 人原型足够、零依赖、便于排查；后续替换 SQLite 时只改 `server/persist.ts` |
| 单世界单区域 | 小服级原型；分线/分区时把 `world` 换成 Map，内核不需要改 |
| 无账号密码 | 先验证玩法；sid 由浏览器生成并保存在 localStorage，拿到 sid 即可续玩 |
| 单机模式不存档 | 开发调试要快速重来；持久化只在联机模式验证 |
| 掉落在妖物死亡处由先到者自动拾取，不做归属保护 | 原型简化，避免拾取权限 UI；后续可加 lastHitBy 归属计时 |
| 没有单测/无头模拟/压测脚本 | 仓库规则禁止测试代码与测试流程；内核保持纯函数，人工用浏览器多窗口验收 |
| GLB 低模 + 程序化几何双轨 | 模型由 Dust3D spec 生成（`assets/models/specs/*.json`），GLB 异步载入并在失败时回退程序化几何；美术替换只改资产与 `render/models.ts` 映射，不动内核与表现层 |
| 不做骨骼动作状态机，只切 idle / walk | 原型战斗表现已由技能/受击特效承担；按位移阈值切片段足够，后续需要攻击动作时在 `models.ts` 增加片段即可 |

## 6. 改玩法从哪下手

1. 内容：`public/data/*.json`（任务、怪物、物品、技能、区域、境界）。
2. 规则：`src/kernel/rules.ts`（移动 / 普攻 / 技能 / 妖物 AI / 掉落）；新状态加进 `world.ts` 的 `PlayerState / MonsterState / World` 并保证可序列化。
3. 数值骨架：`src/kernel/config.ts`（速度、射程、拾取、复活、脱战回复、AOI 半径）。
4. 表现：`src/present/presenter.ts`；相机只在 `camera.ts` 改。
5. 画面：`src/render/scene.ts` 与 `palette.ts`；UI：`src/render/hud.ts` + `hud.css` + `index.html`。
6. 网络：`src/client/net.ts` 与 `src/server/worldHost.ts` / `app.ts`。
7. 存档：`src/kernel/save.ts` 与 `src/server/persist.ts`。
