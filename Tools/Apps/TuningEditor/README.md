# TuningEditor 数值工作台

用**游戏栈**做的编辑器：五层结构、固定步长循环、意图驱动、快照渲染——和游戏完全同构，
只是 **render 层没有 3D 那一半**。

游戏的 render 层是「scene 画 Three 场景 + hud 写 DOM 界面」；编辑器没有 3D 内容，
所以只保留 hud 那一半：22 个参数排成「字段名 + 数值条 + 当前值」的列表，
点选 + 拖动调值，改完写回游戏工程的 `public/data/tuning.json`。

> 为什么不用 3D 卡片板：游戏的 UI 本来就是 DOM 做的，编辑器界面用同一套写法最省，
> 而且表单天生适合 DOM（文字清晰、可滚动、可键盘操作）。分层与数据流仍然是游戏那套。

## 为什么是这样

| 层 | 内容 |
|----|------|
| `src/kernel/` | 字段表（区间/步进）、编辑世界、量化吸附、快照与摘要 |
| `src/present/` | 世界 → 视图：按分组聚合字段、算数值条占比、选中/悬停态、顶部读数 |
| `src/render/` | 唯一碰 DOM 的层（**没有 three**）：分组列表、数值条、选中高亮、操作条 |
| `src/client/` | 键盘输入、意图转发、固定步长主循环 |
| `src/server/` | 读写目标工程的 `tuning.json`（作为 Vite 中间件运行） |

数值与类型**共享游戏内核**：`import { currentTuning, type Tuning } from "@game-kernel/config"`，
别名由 `vite.config.ts` 按「向上找仓库根」解析，默认指向 `GamePrograms/xiuxian-dungeon/src/kernel`。
所以默认值只有一处，游戏改了编辑器跟着变。

## 操作

| 输入 | 行为 |
|------|------|
| 点一行 | 选中（顶部显示字段名 / 当前值 / 区间） |
| 在行上按住横向或纵向拖 | 调值，每 8px = 1 个 step |
| `↑` `↓` | 微调 1 个 step |
| `Tab` / `Shift+Tab` | 切下一个 / 上一个字段 |
| `Esc` | 取消选中 |
| 底部按钮 | 保存到工程 / 重读文件 / 恢复内核默认值 |

## 启动

```powershell
cd Tools/Apps/TuningEditor
npm install
npm run dev      # http://localhost:4332
```

## 输入 / 输出

- 输入：`GET /api/tuning` 读 `GamePrograms/<TUNING_TARGET>/public/data/tuning.json`；
  文件不存在时用**游戏内核的默认值**（不维护第二份数字）
- 输出：`POST /api/tuning` 校验 JSON 后覆写该文件；游戏客户端与联机服务端启动时都读它

环境变量：`TUNING_REPO`（仓库根）、`TUNING_TARGET`（工程名，默认 `xiuxian-dungeon`）。

## 限制

- **只覆盖数值**，不能增删字段、不能改 id/名字；结构变化仍改游戏 `config.ts` 与这里的 `FIELD_DEFS` 区间表。
- 拖动调值按 8px 一个 step，精细调整用 `↑` `↓` 或直接改 JSON。
- 数值条只表示参数在区间里的位置，不是真实比例尺；跨量级字段（血量 vs CD）不能横向比较绝对值。
- 联机模式改了数值要重启服务端（它在启动时读一次）。
