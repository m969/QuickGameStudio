# PlayStudio 试玩台

把游戏放进**固定逻辑分辨率**的设备框里试玩：选一个手机预设，中间就是那块屏幕，等比缩放到窗口内，看到的构图就是真机上的构图。

存在的理由：竖屏小游戏最怕"在电脑上看着没问题、到手机上挤成一团"。游戏侧虽然已经用固定设计分辨率（390×844）+ letterbox 自律，但浏览器窗口比例任意时仍会看到"舞台被缩小"的假象；这个工具把比例钉死，顺带把常见机型都排好队。同时内置多档横屏预设，方便横屏 TPS / 横版动作等工程按真实手机、平板与 16:9 比例验证。

入口地址：<http://localhost:4326/__playstudio/>（直接打开 <http://localhost:4326/> 会 302 到入口，保留 `?project=` 查询串）。页面通过**同源代理**加载游戏，因此可以直接抓 iframe 内 canvas 录屏（见下方「同源代理」与「录制」）。

## 输入

| 项 | 说明 |
|----|------|
| **工程下拉** | 自动发现 `GamePrograms/` 下所有带 `vite.config.ts` 的工程，显示「标题 · 端口」，选中即切换 iframe |
| 手填地址 | 兜底用：试远程地址、或工程还没被扫描到（`build` 出来的静态版没有扫描接口）；只取其 `origin`，地址带路径时路径不参与代理 |

工程清单来自 dev 期间的 `/__playstudio/api/projects`（见下方「工程发现」）。
| 设备预设 | 内置 14 个：竖屏 6 个（iPhone 14 / 15 设计基准 ★、iPhone 15 Pro、iPhone SE、Pixel 7、Galaxy S8、iPad mini）；横屏 8 个（844×390、852×393、932×430、667×375、915×412、740×360、1133×744、1280×720） |
| 自定义宽高 | 填数字即改设备框尺寸，会自动取消预设选中态 |
| 安全区 | 在设备框上叠刘海（47px）与手势条（34px）虚线，检查 UI 有没有被挡 |
| 录制 | `● 录制` / `■ 停止录制` 按钮：抓游戏 canvas 画面录成 WebM，停止后自动下载到浏览器默认下载目录（需同源代理可用） |

选择会记在 `localStorage`（键 `playstudio.prefs.v1`），下次打开还是上次那台"手机"。

## 同源代理

页面运行在 `/__playstudio/` 前缀下（Vite `base`），**根路径留给被代理的游戏**：

1. 选工程或手填地址时，前端向 `POST /__playstudio/api/active` 提交 `{ url: "http://localhost:4350" }`（只取 origin）；
2. 之后所有非 `/__playstudio/` 前缀的请求（游戏 HTML、模块、`/api`、SSE 分块响应、WebSocket 升级）都由 Vite 插件转发到目标游戏端口；
3. iframe 的 `src` 设为同源根路径 `/`，游戏侧不需要改任何代码，所有绝对路径 `/src/...`、`/api/...` 自然成立；
4. 未设代理目标时访问 `/` 会 302 回 `/__playstudio/`（保留查询串，老链接 `/?project=xxx` 仍可用）。

WebSocket 升级转发：`/__playstudio/` 前缀留给 PlayStudio 自己的 Vite HMR，其余（含游戏的 Vite HMR / 业务 WS）转发到目标游戏。

`npm run preview` 也挂同一套中间件与代理；但把 `dist/` 丢到普通静态服务器时没有代理，
前端会自动降级：直接设 `iframe.src` 为游戏地址（跨源直连），此时录屏不可用。

## 工程发现

`vite.config.ts` 里挂了一个只读接口 `GET /__playstudio/api/projects`：

1. 从当前目录向上找**含 `GamePrograms/` 的那一层**作为仓库根（不写死 `../../..`，工具搬家也能找到）；
   可用环境变量 `PLAYSTUDIO_REPO` 显式覆盖。
2. 扫 `GamePrograms/*/vite.config.ts`，用 `/port:\s*(\d{2,5})/` 取 dev 端口；标题取 `index.html` 的 `<title>`。
3. 返回 `{ repo, projects: [{ name, title, port, url }] }`。

放在 Vite 插件里而不是单起 node 服务，是因为试玩台本来只跑 `npm run dev`：
一个进程就能同时提供前端、工程清单与同源代理，少一次进程管理和跨端口请求。

`npm run preview` 也挂了同一接口；把 `dist/` 丢到静态服务器时没有这些接口，
前端会自动降级成「未发现工程，请手填地址」+ 跨源直连。

## 录制

同源后 PlayStudio 可以直接访问 iframe 内的 canvas：

- 点击顶栏 `● 录制`：找到 iframe 中第一个 `<canvas>`，`canvas.captureStream(30)` 取画面流（按 canvas 当前像素尺寸，Canvas2D / WebGL 均可）；
- `MediaRecorder` 优先 `video/webm;codecs=vp9`，依次回退 `vp8` / `webm` / `video/mp4`，码率 8 Mbps；
- 按钮与状态栏显示已录时长；点击 `■ 停止录制`（或切换工程 / 刷新）后触发浏览器下载：`playstudio-<工程名>-<YYYYMMDD-HHmmss>.<webm|mp4>`，文件落到浏览器默认下载目录，不写仓库；
- 录制中按钮红色高亮，切到其他工具/最小化不影响录制（由游戏页面 canvas 持续出帧）。

## 输出

- 设备框内的 iframe：同源代理加载的游戏按预设逻辑分辨率渲染，整体 `transform: scale()` 适配窗口（不放大，最多 1:1）。
- 底部信息条：`设备名 · 逻辑分辨率 · 宽高比 · 设备 DPR · 当前缩放`（数字仍来自本地设置，不探测游戏内部 FPS）。
- 录制：停止后浏览器下载 WebM（Safari 可能为 MP4）到默认下载目录；除此之外**没有任何写文件行为**。

## 启动

```powershell
cd Tools/Apps/PlayStudio
npm install
npm run dev      # http://localhost:4326/__playstudio/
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
| 4326 | PlayStudio 前端（入口 `/__playstudio/`，含同源代理与 `/__playstudio/api/*` 接口；根路径留给被代理的游戏） |
| 1420 / 4318 | AssetStudio（避开） |
| 1421 / 4317 | ConfigStudio（避开） |
| 4319 / 4320 | QuickStudioHub（避开） |
| 4338 | StudioLauncher（避开） |
| 4330 / 4331、4350 / 4351 | 游戏工程的 dev 端口（默认指向 4350） |

## 限制

- **录制只录 canvas 画面**：不含音频，也不含游戏用 DOM 叠加在 canvas 上的 HUD / 文字（如 `yujian-arena` 的 DOM HUD）；如果游戏有多个 canvas，录的是 `querySelector("canvas")` 找到的第一个；录制中 canvas 尺寸变化可能使画面重置。需要带 DOM HUD 的录像时暂时只能用系统屏幕录制。
- **录制依赖同源代理**：普通静态服务器托管 `dist/` 时会降级为跨源直连，按钮会提示无法访问游戏页面；`npm run dev` 与 `npm run preview` 均支持代理与录制。
- **代理只支持 http/https 的根路径**：手填地址带路径时只取 origin（如 `http://host:port/foo` 会代理到 `http://host:port`）；通过代理后游戏看到的 `location.host` / `location.port` 是 PlayStudio 的（4326），若游戏代码用 `location.port` 推导服务端端口需要单独验证。
- **一次只代理一个游戏**：服务端保存当前 active target，切换工程会更新它并重载 iframe；不支持多游戏并发试玩。
- **信息条数字仍来自本地设置**：虽然同源后能访问 iframe DOM / canvas，但 FPS 与 canvas 内部状态没有采集，底部显示的是设备预设与缩放比。
- **DPR 只是展示**：浏览器窗口无法真的改变 `devicePixelRatio`，所以"设备 DPR 3"不会让画面按 3 倍渲染。真实高分屏表现取决于游戏内部 `renderer.setPixelRatio` 的封顶策略。
- **只支持一个 iframe**：不做多设备并排对比（那需要同时跑多份游戏进程及代理目标，成本高于收益）。
- **工程发现只认 `vite.config.ts` 里的 `port:` 字面量**：端口写成变量或从环境变量取值时读不到，会显示「未配置端口」并禁用该项。
- 设备预设是写死的常量（`src/devices.ts`），加机型直接改数组，没有导入功能。
