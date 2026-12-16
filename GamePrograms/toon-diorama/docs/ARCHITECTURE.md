# 架构说明

本工程是 **《卡通沙盘》**——卡通 Shader 美术展示 3D 小游戏原型，由 `Tools/Cli/GameGen` 的 `game-3d` 模板生成，
遵循 `TEMPLATE-SPEC.md` 的五层结构，并在渲染层用卡通渲染（Toon / Cel Shading）展示美术风格。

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
        │ Presenter.consume(events)   事件 → 火花 + 拾取脉冲          │
        │ Presenter.update(dt)        表现时钟、脉冲衰减、火花寿命     │
        │ Presenter.frame(cur, prev, alpha, {aspect}) → vm           │
        │   插值 + 45° 相机 + HUD + time / pulse（驱动卡通动画）      │
        └───────────────────────────┬───────────────────────────────┘
                                    │ vm
                                    ▼
        ┌──────────────── ③ render（three.js + GLSL + DOM）─────────┐
        │ scene.render(vm, dt)                                       │
        │   天空穹顶 Shader（三段渐变 + 太阳圆盘）                    │
        │   卡通海水 Shader（深浅硬色块 + 同心波纹 + 浪花环）         │
        │   赛璐璐材质（三阶明暗 + 硬边高光 + 边缘光）+ 反壳描边      │
        │   岛屿 / 树 / 石 / 草丛 / 花 / 小狐狸 / 五角星 / 火花池     │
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
new Presenter().consume(events)
new Presenter().update(dt)
new Presenter().frame(cur, prev, alpha, { aspect }) → ViewModel   // 额外携带 time / pulse
cameraHeightFor(aspect) / cameraPose(target, height) / cameraDigest(pose)
```

相机是**严格 45° 等距**：`position = target + (h/√2, h, h/√2)`，
因此 `hypot(dx, dz) === position.y - target.y`。竖屏与横屏的差异只体现在 `cameraHeightFor(aspect)`。
`time` 是表现时钟，`pulse` 是拾取脉冲（1 → 0 衰减），二者不进入内核。

### render（`src/render/`）

```ts
createScene(canvas) → { resize, render, pickGround, dispose }
createHud(doc?)     → { update(vm) }
```

只有这一层允许 `import three` 与写 GLSL / DOM。卡通 Shader 全部内联在 `scene.ts`：
Toon 材质（三阶色带 + 硬边高光 + 边缘光）、反壳描边、天空穹顶、卡通海水；
场景模型全部程序化拼装，火花池固定 64，运行期不新建 Mesh。不使用全屏后处理。

## 3. 运行模式

| 模式 | 命令 | 世界在哪 | 说明 |
|---|---|---|---|
| 单进程（开发） | `npm run dev` | 浏览器进程 | 改代码即时生效，无网络延迟 |
| 双进程（上线） | `npm run serve` | node 进程 | 30 Hz 推进、15 Hz 推快照；客户端 `?net=server` 连它 |

两侧引用**同一份** `src/kernel`：同种子 + 同意图序列 ⇒ 同 `hashState()`。

## 4. 已知取舍

| 取舍 | 原因 |
| --- | --- |
| 不做全屏后处理 | 这是卡通美术风格展示，不是特效展示；色彩与明暗全靠材质分色、描边和场景配色 |
| 卡通明暗按固定世界主光算，不接实时阴影贴图 | 三阶色带已足够确立赛璐璐风格；落地感用 blob 投影贴片 |
| 反壳描边用视空间外扩 | 粗细不随模型缩放和距离剧烈变化，所有物体共用一档描边材质 |
| 模型全部程序化几何拼装 | 零外部美术资产、可读可改；复杂模型后续可换 GLB |
| 客户端不做预测（`?net=server` 时） | 15 Hz 快照 + alpha 插值已够顺滑；预测需要回滚，小游戏不值 |
| 目标在玩家周围环带生成 | 竖屏视野窄，全场地随机会让目标跑到画面外，玩法退化成盲走 |
| 朝向不插值 | 跨 ±π 环绕要额外处理，小狐狸转身的视觉收益很小 |
| 火花池固定 64 | 事件量有上限（每次收集 8 个），64 足够且不用担心 GC |
| 没有单测/无头模拟/压测脚本 | 仓库规则禁止测试代码与测试流程；内核仍是纯函数，需要时可脱离浏览器验证 |

## 5. 改美术与玩法从哪下手

1. 数值：`src/kernel/config.ts`（速度、半径、时长、环带）。
2. 规则：`src/kernel/rules.ts` 的 `step()`；新状态加到 `world.ts` 的 `World` 并保证可序列化。
3. 表现：`src/present/presenter.ts` 的 `frame()`；相机只在 `camera.ts` 改。
4. 配色：`src/render/palette.ts`（亮面 / 暗面 / 天空 / 海 / 描边 / 主光方向）。
5. 卡通 Shader：`src/render/scene.ts` 顶部的 GLSL 与 `createToonMaterial` / `createOutlineMaterial`。
6. 模型与场景：`src/render/scene.ts` 里的小狐狸、树、石、草丛、花、岛屿与五角星拼装。
7. UI：`src/render/hud.ts` + `hud.css` + `index.html` 的元素。
