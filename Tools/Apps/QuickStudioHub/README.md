# QuickStudioHub 仓库装配工作台

仓库装配层的可视化工作台：一眼看清 `Tools/` / `Packages/` / `GamePrograms/` 三个槽位**现在装了什么**，注册表与磁盘目录**有没有漂移**、`Tools/README.md` 的索引表**是否过期**，并可直接编辑两份 `rules.json` 的**规则条款**。

这是**本地 Web 版**（vite + node:http），不打包 Tauri。只做装配层与规则条款，不做内容编辑。

## 定位边界

| 做什么 | 不做什么 |
|--------|----------|
| 读 `Tools/manifest.json`、`Packages/manifest.json` 并列出成员 | 不写 `manifest.json`（手工编辑，`gf.mjs` 才是派生入口） |
| 扫描三个槽位的实际目录，双向比对漂移（登记未落地 / 落地未登记） | 不编辑工具内容数据（角色、武器、世界规则分别归 AssetStudio / ConfigStudio） |
| **编辑 `rules.json` 与 `GamePrograms/rules.json` 的 `rules` 数组**（带 id 唯一 / level 合法 / 必填校验） | 不改两份规则文件的其余顶层字段（`note` / `levels` / `parent` / `developerOnly`） |
| 调 `node Tools/gf.mjs docs --check` 校验、`docs` 派生索引表 | 不启动其他工具进程（只提供可复制的启动命令） |
| 在系统文件管理器中打开槽位目录 | 不做鉴权，不对外提供服务 |

## 输入

命令行参数（**不接受**跨目录数层数的相对路径，必须显式传入）：

| 参数 | 必需 | 说明 |
|------|------|------|
| `--repo <path>` | 是 | 仓库根目录。也可用环境变量 `GSHUB_REPO` 传入 |
| `--port <number>` | 否 | 服务端口，默认 `4319` |

> `npm run dev` 不会把 `--repo=` 传给脚本（npm 会把它当成自己的配置项并报 `Unknown cli flag`），因此 `start-dev.cmd` 用 `%~dp0` 拼出仓库根后走**环境变量** `GSHUB_REPO`。手工跑同样两条路：`set GSHUB_REPO=<仓库根> && npm run dev`，或直接 `node server/index.js --repo <仓库根>`。

前端端口固定 `4320`，`/api` 由 vite 代理到 `127.0.0.1:4319`。

## Packages 匹配规则

登记的副本名允许**嵌套**：先找顶层 `Packages/<名>`，找不到再在 `Packages/` 目录树里找同名目录（最多 4 层，跳过 `node_modules` / `target` / `dist` 等构/build 产物目录）。

因此 `SkillFlow` 虽登记为独立条目、实际却嵌在 `Packages/SkillPlayground/SkillFlow`，界面会显示「存在」并注明「嵌套： Packages/SkillPlayground/SkillFlow」，不算漂移。

## 输出

- 界面：槽位总览、漂移提示、索引表新鲜度、启动命令（可复制）、两份 `rules.json` 的条款编辑器。
- 接口（仅监听回环地址）：`GET /api/overview`、`GET /api/rules`、`POST /api/rules`、`POST /api/check`、`POST /api/docs`、`POST /api/open`。
- 会改动文件的只有两个动作：
  - 「重新派生索引表」→ 调 `node Tools/gf.mjs docs`，写回 `Tools/README.md` 的生成区段；
  - 「保存」规则条款 → 调 `POST /api/rules`，只替换该文件 `rules` 数组，输出固定为 2 空格缩进 + 结尾换行（与手工编辑逐字节一致）。
- `POST /api/rules` 只接受白名单内的两份文件；越出白名单（例如 `Tools/manifest.json`）直接 400。

## 启动

```powershell
npm install
npm run dev
```

或在项目目录双击 `start-dev.cmd`（会自己把 `%~dp0..\..\..` 作为 `GSHUB_REPO` 传进去）。

也可以分开跑：`set GSHUB_REPO=<仓库根>` 后 `npm run api`，另开一个窗口 `npm run web`。

## 端口约定

| 端口 | 用途 |
|------|------|
| 4319 | QuickStudioHub 本地服务 |
| 4320 | QuickStudioHub 前端 |
| 4318 | **已被 AssetStudio 占用**（ConfigStudio 用 4317），本工具特意避开 |
| 4338 | StudioLauncher 占用，本工具特意避开 |

## 限制

- 写能力有边界：`manifest.json` 仍然只能手工编辑（规则 R-006），界面不提供写入口；可写的只有两份 `rules.json` 的 `rules` 数组。
- 规则编辑不做并发冲突检测：保存时会覆盖磁盘上的当前内容，编辑期间若在外部改过同名文件，刷新后再改。
- `--repo` 必填且不做自动探测，避免工具依赖"自己在仓库第几层"这种位置假设。
- 「重新派生索引表」的改动由 `gf.mjs` 完成；本工具不含第二份索引表渲染实现。
- 端口写死在 `vite.config.ts`（4320）与 `server/index.js`（4319 默认值），暂不支持避让冲突。
