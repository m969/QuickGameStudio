# StoryStudio · 剧本工作台

编辑游戏工程 `GamePrograms/xiuxian-story` 的剧本（`public/data/story.json`）：
左边节点树、中间节点表单、右边校验 + **实时试玩**。改一个字，试玩里当场看到新台词。

## 启动

```powershell
npm install
npm run dev      # http://localhost:4336
```

## 三块区域

| 区域 | 干什么 |
|------|--------|
| 左 · 节点 | 按章节列出节点（文 = 线性、选 = 选择、终 = 结局）；不可达节点划线标「不可达」；`+ 新节点` / `删除节点`（起始节点不可删） |
| 中 · 表单 | 章节、说话人、正文、是否结局、结局标题、下一节点；选项区每项可填：文本、条件、要求文案、效果、去向 |
| 右 · 校验 / 试玩 | 实时校验（错误阻止保存、警告只提醒）；试玩面板直接从起始节点跑当前草稿，可点选项 / 继续 / 从头 |

## 迷你语法（条件与效果）

| 写法 | 含义 |
|------|------|
| `dao >= 7` / `dao <= 3` / `dao == 5` | 变量比较（`>` / `<` 也可，自动转成整数边界） |
| `flag greed` / `!flag greed` | 有 / 没有某个标记 |
| `{ "all": [ ... ] }` | 复杂条件直接写 JSON |
| `dao +2` / `dao -1`（每行一条） | 改变量（生效时夹在变量的 min~max） |
| `flag greed`（每行一条） | 置标记 |

解析与格式化在 `src/kernel/syntax.ts`（工具的内核层），界面不解析。

## 内核来自游戏工程

`vite.config.ts` 里把 `@game-kernel` 指到 `GamePrograms/xiuxian-story/src/kernel`：

- 校验 `validateStory` —— 与游戏加载同一份，不存在两套规则；
- 试玩世界 `createWorld/applyStory/applyIntent/snapshot` —— 就是游戏内核在跑，预览结果 = 游戏结果；
- 条件求值 `isChoiceEnabled/requirementText` —— 试玩里"选项为什么灰"与游戏里一字不差。

依赖方向符合 R-004：工具读游戏工程，游戏不 import 工具。

## 保存

`PUT /api/story`（Vite 中间件，`src/server/api.ts`）：
1. 用游戏内核 `validateStory` 校验，**有 error 直接 400 拒绝**（不会把游戏读不出的剧本写进工程）；
2. 通过则原子写（临时文件 + rename）。

写进 `GamePrograms/xiuxian-story/public/data/story.json`，游戏刷新即生效。

## 环境变量

| 变量 | 默认 | 作用 |
|------|------|------|
| `STORY_TARGET` | `xiuxian-story` | 目标游戏工程名 |
| `STORY_REPO` | 自动向上找含 `GamePrograms/` 的目录 | 仓库根 |
