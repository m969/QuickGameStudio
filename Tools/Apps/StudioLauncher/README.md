# StudioLauncher · 启动器

QuickGameStudio 的本地入口页：把**本地游戏**和**本地编辑器**摆成卡片，点一下启动 / 打开。
子进程**独立存活**——启动器关了，已启动的游戏与编辑器继续跑。

## 启动

```powershell
cd Tools/Apps/StudioLauncher
npm install
npm run dev      # http://localhost:4338（或双击 start-dev.cmd）
```

## 两栏数据从哪来

| 栏 | 数据源 | 说明 |
|----|--------|------|
| 本地游戏 | `GamePrograms/manifest.json`（唯一真相源） | 标题、定位、引擎（2D/3D）、分类、端口；端口会被探测，运行中显示「打开 / 停止」，未启动显示「启动」 |
| 本地编辑器 | `Tools/Apps/*`（带 `vite.config.ts` 的工程）+ `Tools/manifest.json` 的用途/scope | 按 `package.json` 的 `"editorstudio": "editor"` 分「编辑器 / 其它工具」 |

每张卡片：

- **启动 / 停止**：走 `POST /api/launcher/start|stop`
- **打开**：新标签打开该工程（`http://localhost:<port>`）
- 游戏的 **在 PlayStudio 试玩**：跳到 `http://localhost:4326/__playstudio/?project=<工程名>`（PlayStudio 没在跑会先把它拉起来）
- 编辑器的 **在 EditorStudio 打开**：跳到 `EditorStudio?editor=<编辑器名>`（同上）

## 进程独立存活

- 启动：`spawn(npm, ["run","dev"], { detached: true, unref, stdio: "ignore" })`，PID 记在 `.state/processes.json`
- 启动器关掉/被杀，dev server **不会**跟着停（只有对该进程树执行 `taskkill /T` 才会连它一起杀——这是 Windows 的进程树语义，不是启动器行为）
- 重新打开启动器：按端口探测 + 记录接管，卡片直接显示「运行中」
- 停止：优先杀记录里的 PID 树（`taskkill /PID … /T /F`）；记录里没有时按端口找到监听进程再杀
- **全部停止**：只停「本启动器拉起的」（即记录里的那些），不动你手动开的进程

## 后端接口（`vite.config.ts` 中间件）

| 方法 | 路径 | 作用 |
|------|------|------|
| GET | `/api/launcher/state` | `{ repo, games[], editors[] }`，含 `running` / `starting` |
| POST | `/api/launcher/start` | `{ kind: "game" \| "editor", dir }` → `npm run dev`（独立存活） |
| POST | `/api/launcher/stop` | `{ kind, dir }` → 杀进程树 |
| POST | `/api/launcher/stopAll` | 停掉记录里的全部子进程 |

环境变量：`LAUNCHER_REPO` 可显式指定仓库根（默认向上找同时含 `Tools/` 与 `GamePrograms/` 的目录）。

## 与另外两个台的分工

| 工具 | 看什么 | 负责 |
|------|--------|------|
| **StudioLauncher**（4338） | 游戏 + 编辑器总入口 | 启动 / 停止 / 跳转 |
| EditorStudio（4334） | 单个编辑器 | 桌面尺寸 iframe 预览 + 启停 |
| PlayStudio（4326） | 单个游戏 | 设备框试玩 + 安全区 |

## 模板商城（M2）

顶栏「模板商城」页签：拉**远程索引** → 列出成品模板 → 一键安装成新的游戏工程。

**索引**（只拉静态 JSON，没有服务器）：

- 默认远程：`https://raw.githubusercontent.com/m969/GameProgramTemplates/main/templates.json`（可用 `LAUNCHER_TEMPLATES_URL` 覆盖）
- 远程拉不到时兜底读兄弟仓库 `../GameProgramTemplates/templates.json`，再兜底读 `.state/templates-cache.json`
- 索引里的 `source.url` / `preview` 写**相对本文件的路径**：远程时解析成 raw URL，本地时解析成文件路径，同一份索引两处通用

**索引条目字段**：`id / name / version / engine / category / tags / summary / description / author / license / preview / source{type:"zip", url, sha256, size}`。

**安装流程**（`POST /api/launcher/templates/install`）：

```
下载 zip（≤50MB）→ 校验 sha256（不一致直接拒绝）
→ 解压到 GamePrograms/<新工程名>/（条目名拒绝绝对路径、.. ；总量 ≤200MB、条目 ≤5000；单层外壳目录自动剥掉）
→ 改写 package.json 的 name 与 vite.config.ts 的 port
→ 返回一段「可粘贴进 GamePrograms/manifest.json」的条目
```

- 端口：不填时自动挑 `4490~4599` 里第一个不在 manifest 且没人监听的；填了要校验空闲、不在 manifest 里
- 工程名：小写 kebab-case，且 `GamePrograms/<名>` 不存在、manifest 里没重名
- **安全红线**：不执行模板里的任何脚本（也不自动 `npm install`，`--ignore-scripts` 留给你自己跑）；只允许 `zip` 包
- 装完的工程会出现在「启动器」页签顶部的「未登记」提示里——把那段 manifest 条目贴进 `GamePrograms/manifest.json` 再跑 `node Tools/gf.mjs programs`，才进「本地游戏」列表

**上架一个模板**：把成品工程打成 zip（不含 `node_modules` / `dist` / `package-lock.json`），放到 `GameProgramTemplates/templates/`，在 `GameProgramTemplates/templates.json` 加一条（填 `sha256` 与 `size`），提 PR。

## 后续

- 模板预览截图自动生成、评分/下载计数（要服务器，暂不做）
