# 架构说明

本工程是 **《棱镜裂隙》**——Shader 偏向的 3D 小游戏原型，由 `Tools/Cli/GameGen` 的 `game-3d` 模板生成，
遵循 `TEMPLATE-SPEC.md` 的五层结构，并在渲染层使用全自定义 GLSL 材质与全屏后处理。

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
        │   插值 + 45° 相机 + HUD + time / pulse（驱动 Shader）       │
        └───────────────────────────┬───────────────────────────────┘
                                    │ vm
                                    ▼
        ┌──────────────── ③ render（three.js + GLSL + DOM）─────────┐
        │ scene.render(vm, dt)                                       │
        │   ① 场景 → WebGLRenderTarget                               │
        │      场地 Shader / 棱镜 Shader / 碎片 Shader / 火花 Instanced │
        │   ② 全屏 quad → 后处理 Shader（色散 / 辉光 / 暗角 / 扫描线）  │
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
`time` 是表现时钟，`pulse` 是拾取脉冲（1 → 0 线性衰减），二者不进入内核。

### render（`src/render/`）

```ts
createScene(canvas) → { resize, render, pickGround, dispose }
createHud(doc?)     → { update(vm) }
```

只有这一层允许 `import three` 与写 GLSL / DOM。所有 Shader 内联在 `scene.ts`：
场地（程序化极坐标花纹）、主角棱镜（顶点位移 + 菲涅尔虹彩）、目标碎片、火花实例化 Shader、
以及渲染目标到屏幕的全屏后处理。火花池固定 64，运行期不新建 Mesh。

## 3. 运行模式

| 模式 | 命令 | 世界在哪 | 说明 |
|---|---|---|---|
| 单进程（开发） | `npm run dev` | 浏览器进程 | 改代码即时生效，无网络延迟 |
| 双进程（上线） | `npm run serve` | node 进程 | 30 Hz 推进、15 Hz 推快照；客户端 `?net=server` 连它 |

两侧引用**同一份** `src/kernel`：同种子 + 同意图序列 ⇒ 同 `hashState()`。

## 4. 已知取舍

| 取舍 | 原因 |
| --- | --- |
| 自定义 Shader 全部内联在 `render/scene.ts` | 单文件可读，便于对照数值与 GLSL；拆成 `.glsl` 需要额外的 Vite 配置 |
| 后处理只用单 pass（色散 + 邻域采样辉光） | 不引 `EffectComposer` / `UnrealBloomPass`，保持零新增依赖；脉冲强调比物理 Bloom 更贴合街机手感 |
| 客户端不做预测（`?net=server` 时） | 15 Hz 快照 + alpha 插值已够顺滑；预测需要回滚，小游戏不值 |
| 目标在玩家周围环带生成 | 竖屏视野窄，全场地随机会让目标跑到画面外，玩法退化成盲走 |
| 朝向不插值 | 跨 ±π 环绕要额外处理，棱镜旋转的视觉收益很小 |
| 火花池固定 64 | 事件量有上限（每次收集 8 个），64 足够且不用担心 GC |
| 没有单测/无头模拟/压测脚本 | 仓库规则禁止测试代码与测试流程；内核仍是纯函数，需要时可脱离浏览器验证 |

## 5. 改玩法从哪下手

1. 数值：`src/kernel/config.ts`（速度、半径、时长、环带）。
2. 规则：`src/kernel/rules.ts` 的 `step()`；新状态加到 `world.ts` 的 `World` 并保证可序列化。
3. 表现：`src/present/presenter.ts` 的 `frame()`；相机只在 `camera.ts` 改。
4. Shader：`src/render/scene.ts` 顶部的 GLSL 常量与 `render()` 里的 uniform 写入；配色在 `palette.ts`。
5. UI：`src/render/hud.ts` + `hud.css` + `index.html` 的元素。
