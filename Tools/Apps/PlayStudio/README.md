# PlayStudio 试玩台

把游戏放进**固定逻辑分辨率**的设备框里试玩：选一个手机预设，中间就是那块屏幕，等比缩放到窗口内，看到的构图就是真机上的构图。

存在的理由：竖屏小游戏最怕"在电脑上看着没问题、到手机上挤成一团"。游戏侧虽然已经用固定设计分辨率（390×844）+ letterbox 自律，但浏览器窗口比例任意时仍会看到"舞台被缩小"的假象；这个工具把比例钉死，顺带把常见机型都排好队。

## 输入

| 项 | 说明 |
|----|------|
| **工程下拉** | 自动发现 `GamePrograms/` 下所有带 `vite.config.ts` 的工程，显示「标题 · 端口」，选中即切换 iframe |
| 手填地址 | 兜底用：试远程地址、或工程还没被扫描到（`build` 出来的静态版没有扫描接口） |

工程清单来自 dev 期间的 `/api/projects`（见下方「工程发现」）。
| 设备预设 | 内置 7 个：iPhone 14 / 15（设计基准 ★）、iPhone 15 Pro、iPhone SE、Pixel 7、Galaxy S8、iPad mini、横屏 844×390 |
| 自定义宽高 | 填数字即改设备框尺寸，会自动取消预设选中态 |
| 安全区 | 在设备框上叠刘海（47px）与手势条（34px）虚线，检查 UI 有没有被挡 |

选择会记在 `localStorage`（键 `playstudio.prefs.v1`），下次打开还是上次那台"手机"。

## 工程发现

`vite.config.ts` 里挂了一个只读中间件 `GET /api/projects`：

1. 从当前目录向上找**含 `GamePrograms/` 的那一层**作为仓库根（不写死 `../../..`，工具搬家也能找到）；
   可用环境变量 `PLAYSTUDIO_REPO` 显式覆盖。
2. 扫 `GamePrograms/*/vite.config.ts`，用 `/port:\s*(\d{2,5})/` 取 dev 端口；标题取 `index.html` 的 `<title>`。
3. 返回 `{ repo, projects: [{ name, title, port, url }] }`。

放在 Vite 插件里而不是单起 node 服务，是因为试玩台本来只跑 `npm run dev`：
一个进程就能同时提供前端与这份只读清单，少一次进程管理和跨端口请求。

`npm run preview` 也挂了同一个中间件；但把 `dist/` 丢到静态服务器时没有这个接口，
前端会自动降级成「未发现工程，请手填地址」。

## 输出

- 设备框内的 iframe：游戏按预设逻辑分辨率渲染，整体 `transform: scale()` 适配窗口（不放大，最多 1:1）。
- 底部信息条：`设备名 · 逻辑分辨率 · 宽高比 · 设备 DPR · 当前缩放`。
- 没有任何写文件行为。

## 启动

```powershell
cd Tools/Apps/PlayStudio
npm install
npm run dev      # http://localhost:4326
```

也可以双击 `start-dev.cmd`（用 `%~dp0` 定位自身，整体搬目录仍可用）。

游戏侧要先跑起来，否则 iframe 里是连不上的错误页：

```powershell
cd GamePrograms/island-tycoon
npx vite --host      # 手机真机访问需要 --host
```

## 端口

| 端口 | 用途 |
|------|------|
| 4326 | PlayStudio 前端（含 `/api/projects`） |
| 1420 / 4318 | AssetStudio（避开） |
| 1421 / 4317 | ConfigStudio（避开） |
| 4319 / 4320 | QuickStudioHub（避开） |
| 4338 | StudioLauncher（避开） |
| 4330 / 4331、4350 / 4351 | 游戏工程的 dev 端口（默认指向 4350） |

## 限制

- **读不到游戏内部状态**：iframe 与游戏不同源（端口不同），所以拿不到 FPS、canvas 真实尺寸，信息条里的数字全部来自本地设置。要看内部数据得把游戏和工具放同源（需要代理），第一版不做。
- **DPR 只是展示**：浏览器窗口无法真的改变 `devicePixelRatio`，所以"设备 DPR 3"不会让画面按 3 倍渲染。真实高分屏表现取决于游戏内部 `renderer.setPixelRatio` 的封顶策略。
- **只支持一个 iframe**：不做多设备并排对比（那需要同时跑多份游戏进程，成本高于收益）。
- **工程发现只认 `vite.config.ts` 里的 `port:` 字面量**：端口写成变量或从环境变量取值时读不到，会显示「未配置端口」并禁用该项。
- 设备预设是写死的常量（`src/devices.ts`），加机型直接改数组，没有导入功能。
