# 架构说明

本工程是 **《像素原野》**——像素偏向的 2D 小游戏原型，由 `Tools/Cli/GameGen` 的 `game-2d` 模板生成，
遵循 `TEMPLATE-SPEC.md` 的五层结构，并在渲染层使用低分辨率像素管线（虚拟画布 180 短边 + 最近邻整数倍放大 + ASCII 像素精灵）。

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
        │ Presenter.update(dt)        表现时钟 / 火花寿命             │
        │ Presenter.frame(cur, prev, alpha, {width,height}) → vm     │
        │   pixelVirtualSize(180 短边) + 正交投影到虚拟像素坐标       │
        │   插值 / 脉动 / 角色朝向 / HUD / 火花                      │
        └───────────────────────────┬───────────────────────────────┘
                                    │ vm（坐标单位 = 虚拟像素）
                                    ▼
        ┌──────────────── ③ render（Canvas2D + DOM）───────────────┐
        │ 低分辨率离屏画布（vm.width × vm.height）                   │
        │   ① 静态背景（4×4 块 + 确定性哈希，按尺寸缓存）             │
        │   ② ASCII 像素精灵：金币、小旅人（行走浮动 / 左右翻转）     │
        │   ③ 火花像素方块                                          │
        │ 主画布：最近邻整数倍放大 + 居中留黑                         │
        │ scene.pickGround() 屏幕坐标 → 地面世界点                    │
        │ hud.update(vm)     顶栏、进度条、结算层                     │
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
pixelVirtualSize(cssWidth, cssHeight)   // 短边 180，长边按比例 180~420
projectionFor(width, height)            // 虚拟像素正交投影
worldToScreen(projection, x, z) / screenToWorld(projection, screenX, screenY)
new Presenter().consume(events)
new Presenter().update(dt)
new Presenter().frame(cur, prev, alpha, { width, height }) → ViewModel
```

投影只在这一层实现一次：渲染层拾取时反向调用 `screenToWorld`，不另写换算。

### render（`src/render/`）

```ts
createScene(canvas) → { resize, render, pickGround, dispose }
createHud(doc?)     → { update(vm) }
drawSprite(ctx, sprite, centerX, centerY, flipX)  // sprites.ts
```

只有这一层允许碰 Canvas2D 与 DOM。低分辨率离屏画布尺寸跟随 vm 的虚拟像素尺寸；
主画布用整数倍最近邻放大居中显示；背景按虚拟尺寸缓存，运行期不重建；火花数组预分配 64 项。

## 3. 运行模式

| 模式 | 命令 | 世界在哪 | 说明 |
|---|---|---|---|
| 单进程（开发） | `npm run dev` | 浏览器进程 | 改代码即时生效，无网络延迟 |
| 双进程（上线） | `npm run serve` | node 进程 | 30 Hz 推进、15 Hz 推快照；客户端 `?net=server` 连它 |

两侧引用**同一份** `src/kernel`：同种子 + 同意图序列 ⇒ 同 `hashState()`。

## 4. 已知取舍

| 取舍 | 原因 |
| --- | --- |
| 虚拟画布短边固定 180 像素 | 低分辨率足够表现像素块，同时保留可读的 HUD 信息密度 |
| 最近邻整数倍放大、居中留黑 | 非整数倍会让像素大小不均、边缘闪烁；宁可接受黑边 |
| ASCII 字符网格定义精灵 | 零图片资源、可读可改、审 diff 直观；复杂动画再考虑图集 |
| 背景用确定性哈希生成斑块 | 不使用 `Math.random`，同尺寸同背景，便于截图与复现 |
| 圆形场地 + 固定相机 | 沿用 2D 模板的俯视场地玩法，方块方向换算简单 |
| 客户端不做预测（`?net=server` 时） | 15 Hz 快照 + alpha 插值已够顺滑；预测需要回滚，小游戏不值 |
| 火花池固定 64 | 事件量有上限（每次收集 8 个），64 足够且不用担心 GC |
| 没有单测/无头模拟/压测脚本 | 仓库规则禁止测试代码与测试流程；内核仍是纯函数，需要时可脱离浏览器验证 |

## 5. 改玩法从哪下手

1. 数值：`src/kernel/config.ts`（速度、半径、时长、环带）。
2. 规则：`src/kernel/rules.ts` 的 `step()`；新状态加到 `world.ts` 的 `World` 并保证可序列化。
3. 表现：`src/present/presenter.ts` 的 `frame()`；虚拟尺寸只在 `pixelVirtualSize` 改。
4. 像素美术：`src/render/sprites.ts`（ASCII 精灵与调色板）、`src/render/palette.ts`（背景配色）。
5. 画面逻辑：`src/render/canvas.ts`（背景块、精灵摆放、放大输出）。
6. UI：`src/render/hud.ts` + `hud.css` + `index.html` 的元素。
