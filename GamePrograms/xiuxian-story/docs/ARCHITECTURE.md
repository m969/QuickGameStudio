# 架构说明

《问心》：单机 2D 剧情短篇。五层结构，剧本是数据（`public/data/story.json`，由 `Tools/Apps/StoryStudio` 写）。

## 数据流

```
        ┌──────────────── ① kernel（纯数据 + 纯函数）──────────────────┐
intent ─▶│ applyStory(world, storyJson)   校验 + 注入 + 重置开局        │
        │ applyIntent(world, intent)     advance / choose / restart   │
        │   ├─ evalCondition  条件（var/flag/all/any）                  │
        │   ├─ applyEffects   改变量（夹在 min..max）/ 置 flag          │
        │   └─ enterNode      推历史、判结局                           │
        │ step(world, dt)    只推进打字机（TYPE_SPEED）                 │
        │ world: { story, nodeId, vars, flags, history, revealed, ... }│
        └───────────────────────────┬────────────────────────────────┘
                                    │ snapshot(world)
                                    ▼
        ┌──────────────── ② present（纯计算）────────────────────────┐
        │ Presenter.frame(snapshot, world) → ViewModel               │
        │   已显示的字、选项（可不可选 + 原因）、数值条、结局、历史      │
        └───────────────────────────┬────────────────────────────────┘
                                    ▼
        ┌──────────────── ③ render（只画）───────────────────────────┐
        │ canvas.ts  章节背景图（public/art/*.png，缺图回退程序化山影）  │
        │ hud.ts     对话框 / 选项 / 数值条 / 结局 / 回看               │
        └────────────────────────────────────────────────────────────┘
        ┌──────────────── ④ client ─────────────────────────────────┐
        │ main.ts  固定步长循环、fetch 剧本、自动存档（2.5 秒节流）      │
        │ input.ts 空格/回车继续、1~9 选项、R 重开                     │
        └───────────────────────────┬────────────────────────────────┘
                                    ▼
        ┌──────────────── ⑤ server ─────────────────────────────────┐
        │ app.ts  /api/save（PUT 前用当前剧本 restoreSave 校验）        │
        └────────────────────────────────────────────────────────────┘
```

## 为什么选项逻辑只在 kernel 一处

present 要判断"每个选项能不能选、不能选时显示什么原因"。如果 present 自己判一遍，
和 kernel 的 `applyIntent`（选的时候还要再判一次）就会漂。所以 present 直接调用 kernel 的
`isChoiceEnabled` / `requirementText`——只是读，不改状态。

## 为什么打字机进度在 kernel

`revealed`（已显示字数）随 `step(world, dt)` 推进，是纯数据、可存档、可复现。
"点击跳过打字"是 `advance` 意图里的分支：没显示完就补完，显示完才进下一句。
这样按键处理和自动播放走同一条路径；"显示到第几个字"也不会混进存档。
（存档里确实没存 revealed——读档时从头显示当前句。）

## 存档与剧本变更

存档 = 节点 id + 变量 + 标记 + 历史。剧本被改过之后：

- 节点 id 还在 → 继续玩，变量按新定义夹紧；
- 节点被删 → `restoreSave` 返回失败原因，client 从头开始（不崩、不空屏）。

server 在写档前也跑一遍 `restoreSave`，坏档宁可不写。

## 校验（编辑器共用）

`validateStory` 除了字段合法性还做静态检查：引用完整性、起始节点存在、从 start 出发的可达性、死路节点。
它同时被游戏加载（`parseStory`）与剧本编辑器（实时报告 + 保存前拒绝）使用——
同一份规则，不存在"编辑器能存、游戏读不出"。

## 已知取舍

- 只有线性 + 选择两种流程，没有并行分支 / 变量插值外的表达式。
- 立绘与背景是程序化绘制，没有图片资源；换美术只改 `render/canvas.ts`。
- 无音效、无转场动画（`present` 里加即可，不碰 kernel）。
