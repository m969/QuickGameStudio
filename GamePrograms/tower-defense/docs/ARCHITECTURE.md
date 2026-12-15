# 架构说明

本工程由 `Tools/Cli/GameGen` 生成，遵循 `TEMPLATE-SPEC.md` 的五层结构，
玩法已改造为**波次防守塔防**（敌人沿固定路径走向核心，玩家建塔拦截，八波胜负闭环）。
改动前先看本节的数据流与契约，再看具体文件头部的定位注释。

## 1. 数据流

```
        ┌──────────────── ① kernel（纯数据 + 纯函数）────────────────┐
intent ─▶│ applyIntent(world, intent)                                │
        │ step(world, DT)          30 Hz 固定步长，产出 events       │
        │   计时 → 波次推进 → 冰环减速 → 塔攻击 → 死亡结算            │
        │   → 敌人移动 → 漏怪扣命 → 波次结算                          │
        │ world: { gold, lives, phase, waveIndex, prepLeft,          │
        │          enemies, towers, spawnQueue, nextId, ticks, rng } │
        └───────────────────────────┬───────────────────────────────┘
                                    │ snapshot(world)（不含 events）
                                    ▼
        ┌──────────────── ② present（纯计算）───────────────────────┐
        │ Presenter.consume(events)   shot→曳光 kill→火花 波次→提示  │
        │ Presenter.update(dt)        表现时钟（火花 / 提示寿命）     │
        │ Presenter.frame(cur, prev, alpha, {aspect, placing,        │
        │                    hover, selectedId}) → vm                │
        │   插值 + 45° 等距相机 + HUD 数值 + 放置预览                 │
        └───────────────────────────┬───────────────────────────────┘
                                    │ vm
                                    ▼
        ┌──────────────── ③ render（three.js + DOM）────────────────┐
        │ scene.render(vm, dt)  摆塔/敌/曳光/火花、相机、灯光呼吸     │
        │ scene.pickGround()    屏幕坐标 → 地面世界点                │
        │ hud.update(vm)        顶栏、建造栏、塔操作条、提示、结算    │
        └───────────────────────────────────────────────────────────┘
                                    ▲
        ④ client：tap/卡片 → intent、固定步长累加、把 vm 交给 render
        ⑤ server：同一份 kernel + /api/stream + /api/input + 静态托管
```

依赖方向单向：`client → render → present → kernel`，`server → kernel`。

## 2. 契约

### kernel（`src/kernel/index.ts`）

```ts
createWorld({ seed })           // 世界，全部字段可 JSON 序列化
applyIntent(world, intent)      // { type:'build'|'upgrade'|'sell'|'restart', ... }
step(world, dt)                 // 固定步长推进（dt 只能由调用方传入）
drainEvents(world)              // 取走本帧事件
snapshot(world)                 // 浅视图：phase/gold/lives/waveIndex/totalWaves/prepLeft/ticks/towers/enemies
hashState(world)                // FNV-1a 摘要，用于复现对拍
```

拒绝建造产 `rejected` 事件（reason = `gold|path|occupied|bounds|unknown|maxLevel`），
不静默忽略——UI 靠它弹提示。

内核里**没有**：`three`、`document`、`Math.random`、`Date`、`fetch`、`async`。
时间只能由调用方通过 `step(world, dt)` 传入；`rng` 保留是为满足契约，
出怪与逻辑**不用它**（同种子 + 同意图流必然复现同一局）。

路径几何（`world.ts`）：`PATH_WAYPOINTS` 拐点 → `PATH_POINTS` 格中心 →
`CUM` 累计距离 → `pointAtDistance(dist)` 查位置、`headingAtDistance(dist)` 查朝向。
改路径只动 `config.ts` 的拐点，其余自动跟随。

### present（`src/present/`）

```ts
new Presenter().consume(events)
new Presenter().update(dt)
new Presenter().frame(cur, prev, alpha, { aspect, placing, hover, selectedId }) → ViewModel
cameraHeightFor(aspect) / cameraPose(target, height) / cameraDigest(pose)
```

相机是**严格 45° 等距**：`position = target + (h/√2, h, h/√2)`，
竖屏与横屏的差异只体现在 `cameraHeightFor(aspect)` 与 `cameraTargetFor` 的构图偏置。
界面焦点状态（`placing` / `selectedId` / `hover`）**不进 world**，不影响对局复现。

### render（`src/render/`）

```ts
createScene(canvas) → { resize, render, pickGround, dispose }
createHud(doc?)     → { update(vm) }
```

只有这一层允许 `import three` 和写 DOM。塔 / 敌 / 曳光按类型分池、
火花固定容量 `InstancedMesh`，运行期不新建对象；池满丢最旧。

## 3. 运行模式

| 模式 | 命令 | 世界在哪 | 说明 |
|---|---|---|---|
| 单进程（开发） | `npm run dev` | 浏览器进程 | 改代码即时生效，无网络延迟 |
| 双进程（上线） | `npm run serve` | node 进程 | 30 Hz 推进、15 Hz 推快照；客户端 `?net=server` 连它 |

两侧引用**同一份** `src/kernel`：同种子 + 同意图序列 ⇒ 同 `hashState()`。
`server/app.ts` 是唯一允许 `Date.now()` 的地方（决定首局种子）。

## 4. 已知取舍

| 取舍 | 原因 |
| --- | --- |
| 塔目标 = 射程内沿路径**最远**的敌人 | 否则塔只啃队伍尾巴，漏怪反而更早发生 |
| 冰塔减速取**最强**（min），不叠乘 | 叠乘过狠不可控；每级再减 0.1，下限 0.1 |
| 无目标时冷却停在 ≤0 | 敌人一进来立刻开火，不"空射浪费冷却" |
| 出怪不做随机偏移 | 同种子同意图流必然复现同一局，调平衡可精确对拍 |
| 客户端不做预测（`?net=server` 时） | 15 Hz 快照 + alpha 插值已够顺滑；预测需要回滚，小游戏不值 |
| 朝向不插值 | 跨拐点瞬移可接受，插值要额外处理 ±π 环绕 |
| 火花池固定 64、曳光池 48 | 事件量有上限（每怪 6 火花、每塔每冷却 1 曳光），够用且不担心 GC |
| 没有单测/无头模拟 | 仓库规则禁止测试代码；内核仍是纯函数，将来要跑随时可加 |
| 服务端只有一局世界 | 小游戏先跑通"能连上、能同步"；多房间只需把 `world` 换成 Map |

## 5. 改玩法从哪下手

1. 数值：`src/kernel/config.ts`（塔表 / 敌人表 / `WAVES` / 经济常量 / 路径拐点）。
2. 规则：`src/kernel/rules.ts` 的 `step()`；新状态加到 `world.ts` 的 `World` 并保证可序列化。
3. 表现：`src/present/presenter.ts` 的 `frame()`；相机只在 `camera.ts` 改。
4. 画面：`src/render/scene.ts`（几何与对象池）与 `palette.ts`（配色）。
5. UI：`src/render/hud.ts` + `hud.css` + `index.html` 的元素。
