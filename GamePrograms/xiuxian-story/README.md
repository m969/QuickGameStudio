# 问心

单机 2D 剧情短篇（修仙题材）：**剧情 + 轻养成/资源压力**。

读完一段话，做一个选择；道心、修为、灵石三条数值被选择推着走，有些话只有攒够了才说得出口。三个结局。

```
分支选择 ──▶ 道心（0~10，无情 ⇄ 有情）──▶ 能不能"直面心魔"
打坐/下井 ─▶ 修为（0~100）           ─▶ 能不能"以修为压下心魔"
取与不取 ──▶ 灵石（0~20）            ─▶ 能不能"取一枚赔罪"
```

## 启动

```powershell
npm install
npm run dev      # 界面 http://localhost:4480，存档服务 http://127.0.0.1:4481
```

打包：`npm run build`（`tsc --noEmit` + `vite build`）→ `npm run serve` 在 4481 上托管 `dist/` 并提供存档接口。

## 操作

| 操作 | 说明 |
|------|------|
| 点击对话框 / `空格` / `回车` | 补完打字机或进入下一句 |
| 点选项 / `1`~`9` | 选择（不满足条件的选项灰显并写明原因） |
| 「回看」 | 查看已经读过的历史 |
| 「重开」 / `R` | 从头开始 |

## 剧本是数据，不是代码

内容在 `public/data/story.json`，由剧本编辑器（`Tools/Apps/StoryStudio`）写，游戏只读（G-005）。
结构：`variables`（数值定义）+ `chapters` + `nodes`（线性 `next` / 选择 `choices` / 结局 `ending`）。

- 条件：`{ "var": "dao", "gte": 7 }`、`{ "flag": "greed" }`、`all`/`any` 组合
- 效果：`{ "var": "dao", "add": 2 }`、`{ "flag": "greed" }`
- 文本里可以插值：`还剩 {shi} 枚灵石`
- 校验（引用完整性、可达性、死路）在 `src/kernel/script.ts`，**编辑器与游戏共用同一份**

## 结构

```
src/
  kernel/     纯数据 + 纯函数（禁 DOM / three / Date / Math.random）
    script.ts    剧本模型 + validateStory（编辑器也走它）
    config.ts    节奏常量（打字速度、历史条数、存档版本）
    world.ts     状态：当前节点、变量、标记、历史、打字进度
    rules.ts     applyStory / applyIntent / step / snapshot / hashState
    save.ts      存档序列化 + 还原（节点被删时拒绝而不是崩）
  present/    快照 → 视图数据（已显示的字、选项是否可选、数值条、结局、历史）
  render/     canvas.ts（章节背景图，缺图回退程序化山影）+ hud.ts（对话界面）+ hud.css
  client/     main.ts（固定步长循环 + 读剧本 + 自动存档）+ input.ts（空格/数字键）
  server/     app.ts（GET/PUT/DELETE /api/save）+ index.ts
```

界面用 DOM 而不是 FairyGUI：对话是大段文本、选项数量随剧本变化，DOM 的文本排版更省事
（固定布局的 HUD 才值得上 FairyGUI，见 xiuxian-path）。

## 背景图

| 章节 | 图 | 说明 |
|------|----|------|
| 第一章 · 山门 | `public/art/yunhai-shanmen.png` | 云海山门（夜，牌坊 + 灯笼 + 月） |
| 第二章 / 第三章 · 古井 | `public/art/gujing-yese.png` | 古井夜色（竹林 + 井口灵气） |

- 1600×900 的夜景，用 **Krita 6 + KritaPilot MCP** 画（矢量图层 + 高斯模糊 + 暗角），可编辑源文件在 `art/*.kra`。
- `render/canvas.ts` 按章节 id 取图（`ch1` → 山门，`ch2`/`ch3` → 古井），等比铺满；**删掉图会回退到程序化山影**，不会白屏。

## 架构决策 → 条款对应

| 决策 | 对应条款 |
|------|----------|
| 五层目录，client 只向下依赖 | R-013 |
| kernel 不引 DOM / three / Date / Math.random，时间只走 `step(world, dt)` | R-014 |
| World 可 JSON 往返，存档单独一版 | TEMPLATE-SPEC §4 |
| 剧本由工具写、游戏只读 | G-005 |
| 数值集中在 config.ts 与 story.json，逻辑里没有魔法数 | TEMPLATE-SPEC §3 |
