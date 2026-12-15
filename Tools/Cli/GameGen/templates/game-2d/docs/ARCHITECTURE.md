# 架构说明

本工程由 `Tools/Cli/GameGen` 生成，遵循 `TEMPLATE-SPEC.md` 的五层结构。
改动前先看本节的数据流与契约，再看具体文件头部的定位注释。

## 1. 数据流

```
        ┌──────────────── ① kernel（纯数据 + 纯函数）────────────────┐
intent ─▶│ applyIntent(world, intent)                                │
        │ step(world, DT)          30 Hz 固定步长，产出 events       │
        │ world: { player, pickup, score, timeLeft, rng, ticks }     │
        └───────────────────────────┬───────────────────────────────┘
                                    │ snapshot(world)（不含 events）
                                    ▼
        ┌──────────────── ② present（纯计算）───────────────────────┐
        │ Presenter.consume(events)   事件 → 火花                    │
        │ Presenter.update(dt)        表现时钟（脉动 / 自转）         │
        │ Presenter.frame(cur, prev, alpha, {width, height}) → vm    │
        │   插值 + 正交俯投影（世界单位 → 画布像素）+ HUD 数值         │
        └───────────────────────────┬───────────────────────────────┘
                                    │ vm（已经是像素坐标）
                                    ▼
        ┌──────────────── ③ render（Canvas2D + DOM）───────────────┐
        │ scene.render(vm)     画网格、场地、主角、目标、火花         │
        │ scene.pickGround()   屏幕坐标 → 世界点（复用 present 投影） │
        │ hud.update(vm)       顶栏、进度条、结算层                  │
        └───────────────────────────────────────────────────────────┘
                                    ▲
        ④ client：input → intent、固定步长累加、把 vm 交给 render
        ⑤ server：同一份 kernel + /api/stream + /api/input + 静态托管
```

依赖方向单向：`client → render → present → kernel`，`server → kernel`。

## 2. 契约

### kernel（`src/kernel/index.ts`）

```ts
createWorld({ seed })           // 世界，全部字段可 JSON 序列化
applyIntent(world, intent)      // { type:'steer'|'aim'|'aimClear'|'restart', ... }
step(world, dt)                 // 固定步长推进
drainEvents(world)              // 取走本帧事件
snapshot(world)                 // 浅视图：time/timeLeft/score/phase/player/pickup
hashState(world)                // FNV-1a 摘要，用于复现对拍
```

内核里**没有**：`three`、`document`、`Math.random`、`Date`、`fetch`、`async`。
时间只能由调用方通过 `step(world, dt)` 传入；随机只来自 `world.rng`（mulberry32，状态可序列化）。

### present（`src/present/`）

```ts
new Presenter().consume(events)
new Presenter().update(dt)
new Presenter().frame(cur, prev, alpha, { width, height }) → ViewModel
projectionFor(width, height) / worldToScreen(projection, x, z) / screenToWorld(projection, px, py)
```

与 3D 模板的差别：3D 的 present 输出**相机姿态**，2D 的 present 输出**像素坐标**。
投影只在这里实现一次——`render` 做拾取时反向调用 `screenToWorld`，不会出现两套换算。
投影用短边定 scale（`场地直径 = 短边 / 1.12`），竖屏时场地横向铺满、上下留白。

### render（`src/render/`）

```ts
createScene(canvas) → { resize, render, pickGround, dispose }
createHud(doc?)     → { update(vm) }
```

只有这一层允许碰渲染 API（这里是 Canvas2D）和写 DOM。火花数组由 present 预分配，绘制只读前 `sparkCount` 项。

## 3. 运行模式

| 模式 | 命令 | 世界在哪 | 说明 |
|---|---|---|---|
| 单进程（开发） | `npm run dev` | 浏览器进程 | 改代码即时生效，无网络延迟 |
| 双进程（上线） | `npm run serve` | node 进程 | 30 Hz 推进、15 Hz 推快照；客户端 `?net=server` 连它 |

两侧引用**同一份** `src/kernel`：同种子 + 同意图序列 ⇒ 同 `hashState()`。

## 4. 已知取舍

| 取舍 | 原因 |
| --- | --- |
| 客户端不做预测（`?net=server` 时） | 15 Hz 快照 + alpha 插值已够顺滑；预测需要回滚，小游戏不值 |
| 目标在玩家周围环带生成，而非全场地 | 让两个模板（2D / 3D）玩法一致，3D 竖屏下目标也总在视野内 |
| 朝向不插值 | 跨 ±π 环绕要额外处理，方块转身的视觉收益很小 |
| 火花用预分配数组 + 计数 | 每帧零分配，不会因事件累积产生 GC 抖动 |
| 没有单测/无头模拟 | 仓库规则禁止测试代码；内核仍是纯函数，将来要跑随时可加 |
| 服务端只有一局世界 | 小游戏先跑通"能连上、能同步"；多房间只需把 `world` 换成 Map |

## 5. 改玩法从哪下手

1. 数值：`src/kernel/config.ts`（速度、半径、时长、环带）。
2. 规则：`src/kernel/rules.ts` 的 `step()`；新状态加到 `world.ts` 的 `World` 并保证可序列化。
3. 表现：`src/present/presenter.ts` 的 `frame()`；投影只在 `projectionFor` 改。
4. 画面：`src/render/canvas.ts`（绘制）与 `palette.ts`（配色）。
5. UI：`src/render/hud.ts` + `hud.css` + `index.html` 的元素。
