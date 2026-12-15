# 架构说明

本工程由 `Tools/Cli/GameGen` 生成，遵循 `TEMPLATE-SPEC.md` 的五层结构，
之后被填成「修仙路」：单机 2D 俯视 RPG-lite，打坐修炼 + 打怪掉落双轨。

改动前先看数据流与契约，再看各文件头部的定位注释。

## 1. 数据流

```
         ┌──────────────── ① kernel（纯数据 + 纯函数）──────────────────┐
intent ─▶│ applyIntent(world, intent)   唯一写入口                      │
         │ step(world, DT)              30 Hz：修炼→走位→出手→反击→拾取  │
         │                              →刷怪→死亡，产出 events          │
         │ world: { player, equip, inventory, enemies, drops,          │
         │          quests, stats, log, rng, events, ticks }           │
         └───────────────────────────┬────────────────────────────────┘
                                     │ snapshot(world)
                                     ▼
         ┌──────────────── ② present（纯计算）────────────────────────┐
         │ Presenter.consume(events)   事件 → 飘字（存世界坐标）        │
         │ Presenter.update(dt)        飘字寿命                       │
         │ Presenter.frame(snapshot, {width, height}) → ViewModel     │
         │   正交俯投影（世界 → 像素）+ 属性三列 + 任务状态 + 背包格     │
         └───────────────────────────┬────────────────────────────────┘
                                     ▼
         ┌──────────────── ③ render（只画）───────────────────────────┐
         │ canvas.ts  地面网格 / 边界 / 敌人 / 掉落 / 玩家 / 飘字       │
         │ gui.ts     FairyGUI 包（public/ui/XiuxianHud.fui）+ Pixi 渲染 │
         │            按节点名写文本/宽度/颜色；点击用设计坐标命中        │
         └────────────────────────────────────────────────────────────┘

         ┌──────────────── ④ client（装配）───────────────────────────┐
         │ main.ts  固定步长循环、意图分发、自动存档                   │
         │ input.ts 键盘 → 本帧意图（连续 vs 边沿）                    │
         │ save.ts  GET/PUT/DELETE /api/save                         │
         └───────────────────────────┬────────────────────────────────┘
                                     ▼
         ┌──────────────── ⑤ server（有状态的那一层）──────────────────┐
         │ app.ts  存档读写（原子写 + 写前过内核校验）、可选静态托管     │
         └────────────────────────────────────────────────────────────┘
```

依赖方向只有向下：`client` 可以引 `present` / `render` / `kernel`，`render` 只引 `present` 的类型，
`present` 只引 `kernel`，`server` 只引 `kernel` 的存档校验。

## 2. 四个系统的落点与耦合面

| 系统 | 状态在哪 | 规则在哪 | 唯一入口 |
|------|----------|----------|----------|
| 属性 | `world.stats`（派生缓存） | `stats.recomputeStats` | 所有改属性的路径都调它 |
| 背包 | `world.inventory` / `world.equip` | `items.ts` | `addItem` / `equipFromSlot` / `unequipToBag` |
| 任务 | `world.quests` | `quests.ts` | `applyEventToQuests`（只读事件） |
| 奖励 | `player.cultivation` / 背包 | `rewards.ts` | `grantRewards` |

跨系统通信只有两条管道：

1. **事件**：`world.events`（`GameEvent[]`）。战斗、拾取、突破、死亡往里 push；
   `rules` 在产生事件的同一步里把 `kill` 事件交给任务，`present` 在渲染帧里消费成飘字。
2. **派生**：`recomputeStats`。突破、换装、卸装、读档四条路径都必须过它。

## 2.5 界面为什么是 FairyGUI，以及它怎么落在 render 层

界面排版不再是 HTML/CSS，而是一个 **FairyGUI 包**：

```
ui/gen_project.mjs   表格式排版（rect/text 两个函数，1440×900 设计坐标）
      ↓ node
ui/project/*.fairy   标准 FairyGUI 工程（官方编辑器可打开）
      ↓ ofgui publish
public/ui/XiuxianHud.fui
      ↓ 运行时
render/gui.ts        UIPackage.load → createObject("XiuxianHud","Hud") → 每帧按名字写值
```

三条边界：

1. **包只管布局，不管规则。** 包里没有脚本、没有状态；运行时只做"按名字改文本/宽度/颜色/可见性"。
2. **present 不知道 FairyGUI 存在。** `ViewModel` 是普通的视图数据，`gui.ts` 与旧的 DOM 实现消费同一份数据。
3. **点击不走 FGUI 的事件系统。** 当前 Web 运行时（`@loongbones-engine/ui-fairygui` 0.1.0）没有派发 CLICK，
   所以命中测试在 `gui.ts` 里按设计坐标做，区域与 `gen_project.mjs` 的坐标一一对应，显式可查。

已知缺口：GList 虚拟列表、九宫格 scale9、CLICK 派发都未实现，因此布局采用"固定节点 + 整体缩放"。

## 3. 为什么属性是派生量

改属性有四个来源（境界、装备、读档、未来的 buff）。如果每处各自 `+=` / `-=`，
一旦某条路径漏算就会长期漂着，而且没法排查。所以：

```
Stats = base(境界) + Σ 装备加成      ← 每次从来源重算，overwrite world.stats
```

`recomputeStats` 还负责"上限涨了就补血"（突破即治疗），并把 `hp` 夹回 `[0, maxHp]`。

## 4. 为什么任务和奖励分开

任务推进只做一件事：把进度推上去、状态变成 `ready`。
发东西是玩家点「领取」时的显式动作，理由有三：

- 玩家知道自己拿了什么（日志里写清"完成「初入江湖」：修为 +30，回春丹 ×2"）；
- 背包满时还能处理（本次不发、不标记完成，腾位置后可再领）；
- 重复领取有唯一防线（`claimed` 只在成功发放后置位）。

## 5. 存档策略

- 只存**输入性**状态：境界、修为、气血、坐标、装备、背包、任务进度、种子。
- 不存**派生性**状态：属性、任务是否可领取、背包满没满。读档后重算，天然不会与存档不一致。
- 读取时每个外部值都当不可信：版本号不符直接拒绝；未知物品 id / 非法堆叠 / 越界坐标逐项夹紧。
- 写盘用"临时文件 + rename"，进程被杀不会留下半个 JSON。

## 6. 调试抽屉

`index.html` 里有一个 `#debug` 节点，`client/main.ts` 在非 dev 构建里把它从 DOM 移除。
抽屉上的按钮不直接改世界，而是发 `debugCultivation` / `debugItem` / `debugRealm` / `debugClearEnemies`
这几条意图——和其它操作一样过 `applyIntent`，所以调试路径不会绕过规则。

## 7. 已知取舍

- 打坐目前只是开关（满速 + 回血 + 挨打打断），没有小游戏；想加手感在 `tickCultivation` 里扩。
- 敌人 AI 只有"追 + 到范围就打"，没有绕障与技能；要加技能建议在 `config.EnemyDef` 里扩字段。
- 装备没有词条，`ItemStack` 只存 `itemId + count`；要随机词条就在实例上加字段并让 `equipBonus` 读它。
- 存档是单文件单槽位；多槽位只需把文件名加上槽位号，`server/app.ts` 路由多一个参数。
- 界面整体等比缩放（contain）：窄屏会留黑边，没有做左右栏折叠的响应式布局。
- 调试抽屉用"隐藏节点"而不是"不生成节点"：包是构建产物，删节点会让设计坐标错位。
