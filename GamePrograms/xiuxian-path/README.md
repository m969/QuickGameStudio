# 修仙路

单机 2D 俯视修仙 RPG-lite：**打坐修炼**与**下山打怪**两条线并行推进，围绕四个系统组成一条产出链——

```
修炼/打怪 ─┬─▶ 修为 ──▶ 突破境界 ──▶ 属性提升
           └─▶ 掉落 ──▶ 背包 ──▶ 丹药/装备 ──▶ 属性提升
                                     └─▶ 任务进度 ──▶ 领取奖励 ──▶ 修为 + 物品
```

五层架构（`kernel → present → render → client`，加 `server` 存档层）。世界用 Canvas2D 自己画，**界面用 FairyGUI**（`.fui` 包 + Pixi 运行时）。

## 启动

```powershell
npm install
npm run dev      # 界面 http://localhost:4470，存档服务 http://127.0.0.1:4471
```

`npm run dev` 同时起 vite 与存档服务，`/api` 由 vite 代理到 4471，所以前端只写相对路径。

打包运行：

```powershell
npm run build    # tsc --noEmit + vite build → dist/
npm run serve    # 4471 上托管 dist/ 并提供存档接口
```

## 操作

| 操作 | 说明 |
|------|------|
| `W A S D` / 方向键 | 走动（斜向已归一化，不会走更快） |
| 点界面 | 界面是 FairyGUI 画的；点击由 `render/gui.ts` 按设计坐标判区域（当前运行时没有 CLICK 派发） |
| 靠近敌人 | 自动出手，间隔 0.75 秒，射程 2.4 米 |
| `空格` / 「打坐」 | 打坐：修为满速、缓慢回血，**挨打会被打断** |
| `1`~`9` / 点格子 | 用丹药、穿装备（材料点击只提示） |
| `B` / 「突破」 | 修为够了才能破境，破境回满血并提升基础属性 |
| 「领取」 | 任务达成后手动领取（自动发奖会让玩家不知道拿了什么） |

右下角「调试」抽屉只在 dev 构建出现：给修为、发物品、升境界、清场。生产构建里这 4 个节点会被隐藏（界面在 `.fui` 包里，删节点会改布局，所以选择隐藏）。

## 界面（FairyGUI）

界面不用 DOM/CSS，而是 **FairyGUI 包**。两种改法，选一种作为真相源：

**A. 改代码里的排版表（默认）** —— `ui/gen_project.mjs` 是真相源：

```powershell
npm run ui:regen       # 重新生成工程 → 校验 → 发布 → 拷进 public/ui/
```

**B. 用官方编辑器拖拽** —— `ui/project/` 是真相源：

```powershell
# 打开工程（已装编辑器 6.1.4，见下）
& "$env:LOCALAPPDATA\Programs\FairyGUI\FairyGUI-Editor.exe" ui\project\XiuxianHud.fairy

npm run ui:validate    # 校验工程
npm run ui:publish     # 直接发布，不重新生成（不会覆盖编辑器里的改动）
```

> 生成器带守卫：工程已存在时 `npm run ui:regen`/`gen` 会**拒绝覆盖**，必须显式 `--force`。
> 这是为了不让"重新生成"把美术在编辑器里调的布局冲掉——先确定哪边是真相源，再动手。

### 编辑器

- 版本 6.1.4（官网免安装 zip），装在 `%LOCALAPPDATA%\Programs\FairyGUI\`，开始菜单有「FairyGUI 编辑器」。
- 实测能直接打开 `ui/project/XiuxianHud.fairy`：资源库 → XiuxianHud，显示列表里就是 `top.bg`、`bag.6.name` 这些节点名，检查器显示组件 1440×900。

- 排版写在 `ui/gen_project.mjs`（表格式：`rect()` / `text()` 两个函数拼出 142 个节点），改布局只改这张表。
- 生成的是**标准 FairyGUI 工程**（`ui/project/XiuxianHud.fairy`），可以用官方编辑器打开继续拖拽，改完仍能 `publish`。
- 产物 `public/ui/XiuxianHud.fui` 由 `@loongbones-engine/ui-fairygui`（Pixi v8 运行时）加载，运行时只按节点名改文本/宽度/颜色，不动态造对象。
- 设计分辨率 1440×900，运行时等比缩放居中（`contain`）。

**当前 Web 运行时的三个缺口与我们的绕法**：

| 缺口 | 影响 | 绕法 |
|------|------|------|
| 没有派发 CLICK | 按钮/格子点不动 | `render/gui.ts` 自己做命中测试（区域用生成器里的坐标，显式可查） |
| GList 虚拟列表未实现 | 不能动态列表 | 固定 12 格 / 5 卡，全部写进包里，运行时只改文本 |
| 九宫格（scale9）未接 | 面板不能拉伸 | 面板按固定尺寸画，整体缩放适配窗口 |

## 结构

```
ui/           FairyGUI 工程授权管线（不经编辑器：代码生成工程 XML → ofgui 发布 .fui）
  gen_project.mjs  界面排版在这里定义（1440×900 设计分辨率、142 个节点）
  project/         生成的 .fairy 工程（可用官方编辑器打开继续可视化调整）
  copy_release.mjs 发布产物拷进 public/ui/
src/
  kernel/     纯数据 + 纯函数（禁 DOM / three / Date / Math.random）
    config.ts   数值表：境界 / 物品 / 敌人 / 任务（本作写死数值，不读外部 tuning）
    world.ts    World 形状、造世界、刷怪、夹边界
    stats.ts    唯一算属性的地方：base + 装备 → final，写回 world.stats
    items.ts    背包与装备的进出（固定 12 格 + 堆叠）
    quests.ts   事件 → 任务进度（单向），状态判定
    rewards.ts  唯一发奖励的入口（任务、掉落、后续活动都走它）
    rules.ts    applyIntent / step / drainEvents / snapshot / hashState
    save.ts     存档序列化 + 校验（派生量一律不存）
    rng.ts      mulberry32，唯一随机源
  present/    快照 → 视图数据：投影、飘字寿命、属性三列、任务状态、背包格
  render/     canvas.ts（2D 俯视）+ gui.ts（FairyGUI 界面 + 命中测试）+ palette.ts + base.css
  client/     main.ts（固定步长循环）+ input.ts（键盘）+ save.ts（存档 HTTP）
  server/     app.ts（GET/PUT/DELETE /api/save）+ index.ts（进程入口）
```

## 四个系统各自的边界

| 系统 | 落在哪 | 一条硬规矩 |
|------|--------|-----------|
| 属性 | `stats.ts` + `config.REALMS` | **属性是派生量**：任何改来源的路径（突破/换装/卸装/读档）都调 `recomputeStats`，绝不 `atk += 5` |
| 背包 | `items.ts` + `config.ITEMS` | 固定格数，满格时会留在地上而不是消失；装备走槽位，换装旧的那件退回原格 |
| 任务 | `quests.ts` + `config.QUESTS` | 事件**单向**流入任务；达成只置"可领取"，发奖是玩家显式动作（`rewards.grantRewards`） |
| 奖励 | `rewards.ts` | 全游戏只有这一个发东西的入口；背包放不下的部分不落地上、不静默吞掉，而是回滚这次领取并提示 |

三者之间的耦合刻意收窄到三处：事件流（`GameEvent`）、`recomputeStats`、`grantRewards`。加第四个系统不需要改前三个。

## 存档

- 位置：`data/save.json`（服务端写，已在 `.gitignore` 里）。
- 时机：游戏内每 8 秒且有改动时写一次；写失败把脏标记放回去，下个周期重试。
- 格式：`kernel/save.ts` 的 `SAVE_VERSION`。**只存影响玩法的状态**，属性、任务可领取、背包满没满都由读档后重算。
- 读档防御：版本不符直接拒绝（不会崩）；未知物品 id、非法堆叠、越界坐标逐项夹紧或丢弃。

## 数值

全部写死在 `src/kernel/config.ts`，改手感只动这一个文件：

- 境界：炼气 / 筑基 / 金丹 / 元婴 / 化神，各有 `need`（突破所需修为）与四项基础属性。
- 物品：灵草（材料）、聚气丹 / 回春丹（丹药）、桃木剑 / 青布道袍 / 寒霜剑 / 青玉符（装备）。
- 敌人：游魂（练手）、魔修（掉寒霜剑）；境界越高，魔修出现比例越高。
- 任务：五条主线，覆盖击杀 / 持有 / 境界三种目标类型。

## 架构决策 → 条款对应

| 决策 | 对应条款 |
|------|----------|
| 五层目录，`client` 只向下依赖 | R-013 |
| kernel 不引 three / DOM / Date / Math.random，时间只走 `step(world, dt)` | R-014 |
| 掉落概率、暴击判定全部走 `world.rng` | R-014 §6 |
| World 可 JSON 往返，存档单独一版 | TEMPLATE-SPEC §4 |
| 数值集中在一个文件，逻辑里不出现魔法数 | TEMPLATE-SPEC §3 |
| 本工程由 GameGen 生成，结构未被破坏 | R-013 / R-015 |

## 后续可做

- 技能与敌人技能（现在只有普攻）；打坐小游戏（现在只是开关）。
- 装备词条随机（`ItemStack` 里加实例属性，`equipBonus` 读它）。
- 任务刷新（循环任务）——注意 kernel 禁读 `Date`，只能用游戏内时间。
- 炼丹：把灵草 → 丹药做成有耗时的生产步骤，接上 `alchemyRoom` 那类数据。
