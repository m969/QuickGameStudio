# EditorStudio 编辑器工作台

把若干个**编辑器工程**装进同一个外壳里切换，省掉"记端口、开窗口、对地址"。
并且能**替你启停**这些工程的 dev server：切过去时没在跑就自动 `npm run dev`，状态点告诉你现在是在跑还是停着。

与 [PlayStudio](../PlayStudio/) 的分工很明确：

| 工具 | 扫哪里 | 看什么 | 尺寸 |
|------|--------|--------|------|
| PlayStudio | `GamePrograms/*` | 游戏 | 手机设备框（390×844 等） |
| **EditorStudio** | `Tools/Apps/*` | 编辑器 | 桌面预设（1440×900 / 1280×800 / 1600×900 / 1920×1080 / 铺满） |

## 输入

| 项 | 说明 |
|----|------|
| 编辑器下拉 | 来自 `GET /api/editors`：扫 `Tools/Apps/*/vite.config.ts` 取端口；分「编辑器」「其它工具」两组；名字前的 `●`/`○` 表示是否在跑 |
| 状态点 + 「启动/停止」 | 选中工程的 dev server 状态（运行中 / 未启动 / 启动中）；按钮启停它 |
| 手填地址 | 兜底：试远程地址、或工程还没被扫描到（地址对上某个工程时也走启停逻辑） |
| 尺寸预设 | 决定 iframe 的逻辑尺寸，再整体 `transform: scale()` 适配窗口（不放大，最多 1:1） |

怎么算"编辑器"：工程的 `package.json` 里写 `"editorstudio": "editor"`。
没写这个字段的（AssetStudio / ConfigStudio / PlayStudio / QuickStudioHub）归到「其它工具」组——
也能塞进来看。

**切到一个没启动的工程时**，EditorStudio 会自动 `POST /api/editors/start`，轮询端口直到起来（最多 30 秒）
再加载 iframe；起不来就把日志尾巴写在底部信息条。页面记住的上次那个工程也会在打开时自动拉起。
「启动/停止」按钮也可以手动控制（停止是杀进程树；不是本进程起的 dev server 会按端口找到 PID 再杀）。

## 启动

```powershell
cd Tools/Apps/EditorStudio
npm install
npm run dev      # http://localhost:4334
```

被切换的编辑器**不需要自己先跑**——没启动就点「启动」或直接切过去（会自动拉起）。
EditorStudio 退出时，它会把自己拉起的那些 dev server 一并收掉（`server.httpServer` 的 close 钩子）。

## 工程发现与进程管理

`vite.config.ts` 里挂了一个中间件（发现 + 启停）：

| 方法 | 路径 | 作用 |
|------|------|------|
| GET | `/api/editors` | 清单，含 `running`（现场探测端口：IPv4 + IPv6 都试） |
| GET | `/api/editors/status?dir=` | 单个工程：`running` / `starting` / 最近日志尾巴 |
| POST | `/api/editors/start` | `{dir}` → 在目标目录 `npm run dev`（Windows 走 `npm.cmd` + shell） |
| POST | `/api/editors/stop` | `{dir}` → 杀进程树（`taskkill /PID … /T /F`）；找不到子进程就按端口找 PID |

1. 从当前目录向上找**同时含 `Tools/` 与 `GamePrograms/`** 的那一层作为仓库根（可用 `EDITORSTUDIO_REPO` 覆盖）
2. 扫 `Tools/Apps/*/vite.config.ts`，`/port:\s*(\d{2,5})/` 取端口，`package.json` 取名字与 `editorstudio` 标记
3. 返回 `{ repo, editors: [{ name, dir, packageName, port, url, kind, running }] }`

为什么由中间件而不是前端做：拉起进程需要 Node 能力；EditorStudio 自身是 `npm run dev` 的 vite 进程，
中间件与它同生共死，不用多一个常驻服务。

## 限制

- **读不到 iframe 内部状态**（不同源），所以没有 FPS / 尺寸探测，信息条里的数字都来自本地设置。
- **只认 `vite.config.ts` 里的 `port:` 字面量**：端口写成变量或从环境变量取时读不到，会显示「未配置端口」并禁用该项。
- 静态部署后没有 `/api/editors`，会降级成「未发现编辑器，请手填地址」。
- 与 PlayStudio 的「向上找仓库根 + 读端口」逻辑目前重复了两次；出现第三个同类工具时应抽到 `Tools/Shared/`。
