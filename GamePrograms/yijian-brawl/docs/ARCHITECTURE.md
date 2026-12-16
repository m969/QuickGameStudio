# 架构说明

本工程是 **《一剑独尊大乱斗》**——参考《卡通沙盘》卡通美术的修仙大乱斗 3D 小游戏原型，场景主题为**浮空剑冢秘境**，
圆形古剑台半径 94.5（10.5 → 31.5 → 94.5，共放大 9 倍），场内包含建筑、地形、障碍物与大量场景物件；由 `Tools/Cli/GameGen` 的 `game-3d` 模板生成，遵循 `TEMPLATE-SPEC.md` 的五层结构。

## 1. 数据流

```
        ┌──────────────── ① kernel（纯数据 + 纯函数）────────────────────────┐
intent ─▶│ applyIntent(world, intent)  只作用于真人：steer/aim/chargeStart/  │
        │                              chargeEnd/restart                    │
        │ step(world, DT)   冷却/保护/重生 → 真人移动蓄势 → AI 剑修决策 →     │
        │                   玩家分离 → 宝箱斩击结算 → 拾取 / 宝箱重生          │
        │ world: { players[真人+AI], chests, drops, input, rng, time, events } │
        └───────────────────────────────┬────────────────────────────────────┘
                                        │ snapshot(world)
                                        ▼
        ┌──────────────── ② present（纯计算）───────────────────────────────┐
        │ Presenter.consume(events)   事件暂存（等快照查名字 / 配色）         │
        │ Presenter.update(dt)        表现时钟、特效 / 飘字 / 日志寿命        │
        │ Presenter.frame(cur, prev, alpha, {aspect}) → ViewModel            │
        │   多玩家插值 + 45° 相机 + 蓄势指示器参数 + 宝箱 / 掉落 + 排行 / 胜者 │
        └───────────────────────────────┬────────────────────────────────────┘
                                        │ vm
                                        ▼
        ┌──────────────── ③ render（three.js + GLSL + DOM）─────────────────┐
        │ scene.render(vm, dt)                                               │
        │   洞天穹顶（极光）/ 云海 / 浮空剑冢岩底 / 古剑台地面与灵泉 Shader │
        │   8 建筑（楼阁/塔/祭坛）+ 4 牌坊 + 障碍物（岩/柱/剑堆/池）+ 草木灯晶 │
        │   卡通角色 / 18 古剑匣 / 掉落物（按需创建回池）/ 护盾环           │
        │   扇形 Shader：蓄势指示器池 + 一剑斩剑气池 + 破箱 / 格挡圆环池     │
        │ scene.pickGround() 屏幕坐标 → 地面世界点（蓄势瞄准）               │
        │ scene.project()    世界坐标 → 屏幕像素（HUD 姓名牌 / 飘字）         │
        │ hud.update(vm, project) 状态 / 榜 / 日志 / 结算 / 摇杆外控件         │
        └────────────────────────────────────────────────────────────────────┘
                                        ▲
        ④ client：input（WASD + 摇杆 + 长按蓄势）→ Intent；固定步长循环
        ⑤ server：同一份 kernel + /api/stream + /api/input + 静态托管
```

依赖方向单向：`client → render → present → kernel`，`server → kernel`。

## 2. 契约

### kernel（`src/kernel/index.ts`）

```ts
createWorld({ seed })           // World：1 真人 + 4 AI 剑修 + 6 宝箱，全部字段可 JSON 序列化
applyIntent(world, intent)      // steer / aim / aimClear / chargeStart / chargeEnd / restart
step(world, dt)                 // 固定步长推进
drainEvents(world)              // 取走本帧事件
snapshot(world)                 // 浅视图：players / chests / drops / timeLeft / phase
hashState(world)                // FNV-1a 摘要，用于复现对拍
```

`PlayerState` 是真人（`isBot: false`）与 AI 剑修（`isBot: true`）共用的同一套字段：
位置 / 朝向 / 生命 / 护盾 / 武器 / 蓄势 / 冷却 / 重生 / 击杀 / 阵亡 / 保护时间 / AI 行为计时。
内核里**没有**：`three`、`document`、`Math.random`、`Date`、`fetch`、`async`。

### present（`src/present/`）

```ts
new Presenter().consume(events)
new Presenter().update(dt)
new Presenter().frame(cur, prev, alpha, { aspect }) → ViewModel
cameraHeightFor(aspect) / cameraPose(target, height) / cameraDigest(pose)
```

相机是**严格 45° 等距**：`position = target + (h/√2, h, h/√2)`，
因此 `hypot(dx, dz) === position.y - target.y`。横屏取 22 高度展示整座沙盘擂台，竖屏抬高到 29。
`ViewModel` 包含：插值后的 5 名玩家（含蓄势比例 / 攻击距离 / 半角 / 玩家配色）、宝箱、掉落物、
特效（剑气扇形 / 圆环）、飘字、战斗日志、排行榜、胜者与 HUD 数据。

### render（`src/render/`）

```ts
createScene(canvas) → { resize, render, pickGround, project, dispose }
createHud(actions)  → { update(vm, project) }
```

只有这一层允许 `import three` 与写 GLSL / DOM。卡通 Shader 全部内联在 `scene.ts`：
Toon 材质（三阶色带 + 硬边高光 + 边缘光）、反壳描边、紫青洞天穹顶（含极光带）、云海 Shader、
古剑台地面 Shader（大块石板 + 石缝 + 古剑阵环 + 中央巨剑印），
以及**扇形 Shader**（蓄势指示器 + 一剑斩剑气共用，通过 `uHalfAngle / uRatio / uColor / uAlpha` 区分）。
障碍物与建筑布局来自 `kernel/config.ts` 的 `BUILDINGS / GATES / OBSTACLES / WALLS`，内核碰撞与渲染共用同一份数据：
8 座建筑（楼阁 / 镇剑塔 / 祭坛）与 4 座牌坊（双立柱）参与碰撞；台内另有 16 块岩石、8 根残柱、12 处断剑堆、4 口灵泉池（水波 Shader）；
迷宫回廊由两圈弧墙（半径 32 / 68，在正方向 ±9° 与斜方向 ±8° 留通道口）+ 8 道径向障壁（33→43 / 57→68）构成，
碰撞按“线段 + 厚度 + 圆角端点”解析（`collision.ts` 对每条 `WallDef` 求最近点并推出），与渲染的墙段盒体一一对应；
台外环带是古树 / 剑碑 / 悬浮碎石 / 灵晶 / 草花的纯美术装饰。
角色 / 剑匣（18 个）/ 掉落物按需创建并回池隐藏复用；指示器池 6、剑气池 10、圆环池 8。

### server（`src/server/`）

模板自带的单世界 SSE + POST 服务端：`createWorld({ seed })` 后按 30 Hz 推进，15 Hz 推快照；
`/api/input` 的 Intent 应用到真人玩家（`humanId = "you"`）。`/api/health` 返回
`tick / phase / players / timeLeft / clients`。

## 3. 运行模式

| 模式 | 命令 | 世界在哪 | 说明 |
|---|---|---|---|
| 单进程（开发） | `npm run dev` | 浏览器进程 | 1 真人 + 4 AI 剑修，改代码即时生效 |
| 双进程（上线） | `npm run serve` | node 进程 | 30 Hz 推进、15 Hz 推快照；客户端 `?net=server` 连它 |

两侧引用**同一份** `src/kernel`：同种子 + 同意图序列 ⇒ 同 `hashState()`。
当前服务端是模板的单世界单真人镜像：多客户端会共用同一个真人位置；多真人分房间联机未接。

## 4. 核心规则落点

| 规则 | 位置 | 说明 |
|------|------|------|
| 蓄势成长曲线 | `config.ts` + `rules.ts` | 距离 3.2→7.6、半角 0.55→0.95、伤害 16→34（+武器加成），蓄满 1.5s |
| 蓄势中移动 | `rules.ts` 真人移动 | 速度 ×0.82，可移动选位；鼠标瞄准点优先决定朝向 |
| 扇形命中判定 | `rules.ts releaseSlash` | 距离 ≤ range + 玩家半径，角度差 ≤ 半角 + 目标角宽容差；同时命中多个玩家与宝箱 |
| 护盾格挡 | `rules.ts hitPlayer` | 开局 / 重生保护期 → 护盾 > 0 时扣 1 层并完全挡下 → 否则扣血击退，归零击杀 |
| 宝箱掉落 | `rules.ts breakChest` | 按 `CHEST_LOOT` 用 `world.rng` 抽取武器 / 道具，掉在地上；16 秒后宝箱重生 |
| 拾取生效 | `rules.ts applyPickup` | 走近 1.25 自动拾取：武器替换并自动装备、护盾符 +1（上限 3）、回气丹 +35 生命 |
| 死亡掉落 | `rules.ts killPlayer` | 击杀者 +1 击败，被杀者掉当前武器（非默认）并重置为青竹剑，3 秒后随机点重生 |
| AI 剑修 | `rules.ts updateBot` | 追最近存活目标 → 靠近后蓄势（可边蓄边靠）→ 达到蓄势目标且目标在范围内则释放；开局有起步延迟 |
| 胜负 | `step` + `present` | 90 秒归零进入 `over`，按击败数（同则阵亡少者优先）排名 |

## 5. 已知取舍

| 取舍 | 原因 |
| --- | --- |
| 局内 4 名对手为确定性 AI 剑修 | 单机即可体验完整大乱斗循环；AI 与真人共用同一套玩家规则，后续可替换为真人会话 |
| 服务端沿用模板单世界单真人 | 先保证 `?net=server` 与单机同源可跑；分房间多真人需要按 xiuxian-world 的 worldHost 模式改造 |
| 扇形指示器 / 剑气用平面 UV Shader 而不是动态改几何 | 任意蓄势角度不用重建 BufferGeometry；同一份 Shader 同时画指示器与剑气 |
| 无实时阴影，用 blob 贴片 + 三阶色带 | 保持卡通风格与低开销；卡通明暗已有足够体积感 |
| 圆台再次放大 3 倍（31.5 → 94.5） | 巨型秘境需要探索空间；宝箱增至 18 个（三圈 26/46/66），AI 初始站位改为 4 个斜向方位（半径 34/50） |
| 角色 / 攻击距离 / 相机高度保持原尺度 | 场地巨大后仍然保持人物可读与蓄势手感；场景采用局部视野跟随探索 |
| 古剑台地面与中央剑印用 Shader 程序化生成 | 大场地不靠贴图 / 几何堆细节，世界坐标静止但随相机移动自然呈现；石板 / 阵环 / 路径密度随半径调高 |
| 建筑 / 岩石 / 残柱 / 断剑堆 / 灵泉池写入 kernel OBSTACLES 参与碰撞 | 碰撞与渲染共用同一份数据，不会出现“看着能走却撞墙”的错位 |
| 移动被障碍挡住时自动沿切线滑动一步 | 巨型场景障碍多，避免玩家与 AI 直线顶在建筑 / 岩石上卡住 |
| 迷宫墙用线段 + 厚度碰撞（非圆形近似） | 长墙用圆链近似会浪费碰撞体且接缝卡顿；线段最近点推出平滑且端点自带圆角 |
| 回廊墙只在正 / 斜八个方向留缺口 | 保留主路与 AI 斜向入场路线，同时形成回廊式绕行迷宫 |
| 斩击扇形判定不做障碍遮挡 | 完整大招穿墙命中，避免障碍物把一刀斩的命中判定切成碎块；障碍只影响走位 |
| 场景物件按种类控制规模（同种不超过 32） | 遵守对象池 / 实例化条款，控制 draw call 与性能 |
| 武器 / 道具写死在 `config.ts` | 原型阶段数据量小、强类型直接引用于内核与渲染；后续可迁 JSON + 校验 |
| 无音效 / 无存档 | 小游戏原型先跑通核心手感与规则 |
| 客户端不做预测（`?net=server` 时） | 15 Hz 快照 + alpha 插值已够顺滑；预测需要回滚，小游戏不值 |
| 没有单测 / 无头模拟 / 压测脚本 | 仓库规则禁止测试代码与测试流程；内核仍是纯函数，需要时可脱离浏览器验证 |

## 6. 改玩法从哪下手

1. 数值 / 武器 / 道具：`src/kernel/config.ts`。
2. 规则：`src/kernel/rules.ts`（`releaseSlash` / `hitPlayer` / `updateBot` / `updatePickups`）；新状态加到 `world.ts` 的 `PlayerState / World` 并保证可序列化。
3. 表现：`src/present/presenter.ts`（插值、事件翻译、排行榜）；相机只在 `camera.ts` 改。
4. 卡通配色 / 场景：`src/render/palette.ts` 与 `src/render/scene.ts`（模型拼装、扇形 Shader）。
5. 输入与 UI：`src/client/input.ts`（WASD / 摇杆 / 蓄势）、`src/render/hud.ts` + `hud.css` + `index.html`。
