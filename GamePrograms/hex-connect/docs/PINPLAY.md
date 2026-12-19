# PinPlay 第三方接入说明（web_embed）

本工程按 [`D:/WebPinPlay/第三方游戏接入指南.md`](../../../../WebPinPlay/第三方游戏接入指南.md) 接入 PinPlay：
PinPlay 负责房间、身份、启动票据、平台快照 / 观战聊天与 HMAC 校验；Hex 连阵负责自己的会话、座位、棋盘规则与生命周期回调。

- 接入模式：`web_embed`（玩家在新标签页打开 `/play?pinplay_ticket=...`，观众在 PinPlay 房间页 iframe 内嵌观战）
- 游戏 ID：`hex-connect`；版本：`0.1.0`
- 竞技模式（与登记清单一致）：

| `modeId` | 标题 | 人数 | 规则映射 |
|---|---:|---:|---|
| `standard` | 标准 11×11 · 交换 | 2 | `size=11`，启用 Swap |
| `mini` | 快速 7×7 · 交换 | 2 | `size=7`，启用 Swap |

> 不配置 PinPlay 环境变量时，原有单机 / AI / 独立在线对战不受影响；PinPlay 入口只是新增了一层服务端适配。

## 1. 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `PORT` | `4541` | Hex 连阵服务端口（同时托管 `dist/`、独立在线房间与 PinPlay 入口） |
| `HOST` | `127.0.0.1` | 监听地址；与 PinPlay 服务同机时保持默认即可 |
| `PINPLAY_URL` | `http://localhost:3001` | PinPlay 服务端地址（票据兑换、事件回调目标） |
| `PINPLAY_GAME_ID` | `hex-connect` | 登记的 `gameId`，必须与登记清单一致 |
| `PINPLAY_GAME_VERSION` | `0.1.0` | 登记的 `gameVersion`，必须与登记清单一致 |
| `PINPLAY_WEBHOOK_SECRET` | 无 | 登记时的 `webhookSecret`（≥16 字符）；未配置时生命周期回调禁用并告警一次 |
| `PINPLAY_ABORT_GRACE_SECONDS` | `90` | 双方都曾同时在线后，双方同时断线超过该秒数上报 `session.aborted` |

`PINPLAY_WEBHOOK_SECRET` 只存在于服务端环境变量，不得写进前端、清单查询结果或 URL。

## 2. 本地联调步骤

### 2.1 启动 PinPlay 平台

参考 `D:/WebPinPlay/README.md`：先启动本地 Redis（默认 `redis://127.0.0.1:6379`），再分别启动：

```powershell
# 终端 A
cd D:/WebPinPlay/server; npm run start    # http://localhost:3001

# 终端 B
cd D:/WebPinPlay/web; npm run dev         # http://localhost:3000
```

### 2.2 构建并启动 Hex 连阵

```powershell
cd D:/QuickGameStudio/GamePrograms/hex-connect
npm install
npm run build

$env:PORT="4541"
$env:PINPLAY_URL="http://localhost:3001"
$env:PINPLAY_GAME_ID="hex-connect"
$env:PINPLAY_GAME_VERSION="0.1.0"
$env:PINPLAY_WEBHOOK_SECRET="replace-with-a-random-secret-at-least-16-chars"
npm run serve
```

启动日志应显示 `PinPlay: http://localhost:3001 · gameId=hex-connect v0.1.0 · 回调=已启用`。

### 2.3 登记第三方游戏

先通过 PinPlay 开发会话获取开发者 `accessToken`（正式环境应使用正式登录与开发者权限）：

```powershell
$pinplay = "http://localhost:3001"
$session = Invoke-RestMethod -Method Post -Uri "$pinplay/api/v1/auth/dev-session" `
  -ContentType "application/json" `
  -Body (@{ userId = "hex-connect-dev"; displayName = "Hex 连阵开发者" } | ConvertTo-Json)
$token = $session.accessToken
```

登记游戏（`webhookSecret` 必须与上面启动 Hex 连阵时设置的 `PINPLAY_WEBHOOK_SECRET` 完全一致）：

```powershell
$body = @{
  gameId = "hex-connect"
  title = "Hex 连阵"
  version = "0.1.0"
  mode = "web_embed"
  entryUrl = "http://localhost:4541/play"
  allowedOrigins = @("http://localhost:4541")
  minPlayers = 2
  maxPlayers = 2
  capabilities = @("launch_context", "session_events", "spectator_entry")
  modes = @(
    @{ modeId = "standard"; title = "标准 11×11 · 交换"; minPlayers = 2; maxPlayers = 2 },
    @{ modeId = "mini"; title = "快速 7×7 · 交换"; minPlayers = 2; maxPlayers = 2 }
  )
  webhookSecret = "replace-with-a-random-secret-at-least-16-chars"
} | ConvertTo-Json -Depth 6

Invoke-RestMethod -Method Post -Uri "$pinplay/api/v1/game-integrations" `
  -Headers @{ Authorization = "Bearer $token" } `
  -ContentType "application/json" `
  -Body $body
```

版本升级时保持 `gameId` 不变，只修改 `version` 并同步更新 `PINPLAY_GAME_VERSION`。
登记后可用 `GET /api/v1/game-integrations` 查询公开清单（不会返回 `webhookSecret`）。

### 2.4 在 PinPlay 页面试玩

1. 打开 <http://localhost:3000>，用两个浏览器会话/玩家身份创建房间并加入第二名玩家。
2. 房主选择游戏「Hex 连阵」与模式（`标准 11×11 · 交换` 或 `快速 7×7 · 交换`），点击开始。
3. 两名玩家分别点击「启动第三方游戏」：新标签页打开 `http://localhost:4541/play?pinplay_ticket=...`，页面自动进入房间，不经普通大厅。
4. 观众在 PinPlay 房间页点击「进入第三方观战」：iframe 加载同一房间的只读棋盘（不显示顶栏 / 状态栏 / 房间码 / 操作按钮）。
5. 一方连成上下/左右两边后，Hex 连阵服务端向 PinPlay 回调 `session.completed`，PinPlay 房间变为结束并广播结果。

## 3. 协议与实现位置

| 位置 | 职责 |
|------|------|
| `src/server/pinplay.ts` | PinPlay 配置加载、票据兑换（服务端到服务端）、上下文校验、`sessionKey` 会话、`PinPlay roomId/userId → 内部房间码/sid` 映射、HMAC 事件签名与退避重试、终局/中止检测 |
| `src/server/roomHost.ts` | `openStream(..., { forcedColor })` 固定角色座位；`getRoomState` 查询；`onUpdate` 回调（PinPlay 监听终局） |
| `src/server/app.ts` | `/api/pinplay/bootstrap`、`/api/pinplay/stream`、`/api/pinplay/input`；原有 `/api/stream`、`/api/input` 不变 |
| `src/client/main.ts` | 识别 PinPlay 入口参数、自动 `bootstrap`、`sessionStorage` 恢复、隐藏大厅 / 房间码 / 重开 / 提示错误遮罩 |
| `src/client/net.ts` | 传入 `pinplaySessionKey` 时改走 `/api/pinplay/stream` 与 `/api/pinplay/input` |
| `src/render/hud.ts` / `hud.css` | PinPlay 角色文案、隐藏邀请房间码与大厅入口、embedded-view 只显示棋盘、`#pinplay-error` 错误卡片 |

### 3.1 入口流程

```text
GET /play?pinplay_ticket=...（PinPlay 注入票据，入口页回退 dist/index.html）
  → 页面 GET /api/pinplay/bootstrap?pinplay_ticket=...
  → 服务端 POST {PINPLAY_URL}/api/v1/game-integrations/launch-tickets/exchange
  → 校验 gameId / gameVersion / modeId / role / scopes / expiresAt
  → 签发随机 sessionKey；返回 { sessionKey, roomId, modeId, modeTitle, size, swapEnabled, userId, displayName, role, playerId }
  → GET  /api/pinplay/stream?sessionKey=  SSE：hello → snapshot（含 players / room / snapshot / events）
  → POST /api/pinplay/input?sessionKey=   单条 Intent（place / swap）
```

- 票据只在服务端兑换、只成功一次；浏览器不直接访问 PinPlay 兑换接口，日志不打印票据。
- 页面把 `{ sessionKey, roomId }` 存 `sessionStorage`（键 `hex-connect:pinplay-session`），刷新时用 `sessionKey` 恢复，不重复兑换票据；URL 清理为 `?pinplay=1`（嵌入观战保留 `pinplay_embed=1`）。
- 观战者固定 `color=0`，`/api/pinplay/input` 直接返回 403「观众不能操作棋盘」；服务端座位校验不依赖前端隐藏按钮。
- 房主固定黑方座位（`color=1`）、玩家固定白方（`color=2`）；同一 `userId` 重开页面复用内部 `sid` 与原座位（包括 Swap 交换执子后的当前颜色）。观战先进入也不会抢占座位。
- PinPlay 对局结束后：`/api/pinplay/input` 拒绝后续操作与 `restart`；页面隐藏「再来一局 / 返回大厅」按钮。

### 3.2 生命周期事件（HMAC-SHA256）

回调地址：`POST {PINPLAY_URL}/api/v1/game-rooms/{roomId}/game-events`，请求头 `X-PinPlay-Signature: sha256=<hex>`。
签名原文与 PinPlay 服务端一致：事件对象递归按键 `localeCompare` 排序后的规范 JSON。

- `session.started`：房间首次兑换票据成功后发送一次（`payload: { payloadVersion: 1, modeId }`）。
- `session.completed`：某方连通两边时发送一次：
  `payload: { payloadVersion: 1, result: "win", winnerId: <胜者 PinPlay userId>, round: <手数> }`；
  胜者映射按房间当前执子颜色的 `sid → PinPlay userId` 计算，Swap 之后仍准确。
- `session.aborted`：双方都曾同时在线过，之后双方同时断线超过 `PINPLAY_ABORT_GRACE_SECONDS`（或房间被清理）时发送一次：
  `payload: { payloadVersion: 1, result: "ended" }`。
- 每个事件生成唯一 `eventId`，重试复用同一事件对象与签名；4xx（408 / 429 除外）视为永久失败，网络错误与 5xx 依次退避 1s / 3s / 10s / 30s 重试。
- 未配置 `PINPLAY_WEBHOOK_SECRET` 时跳过回调并告警一次（本地不联调 PinPlay 时仍可单独运行在线房间）。

## 4. 常见问题

| 现象 | 排查 |
|------|------|
| 页面显示「启动票据无效、已使用或已过期」 | 票据 5 分钟有效且只能兑换一次；回到 PinPlay 房间重新点击启动，不要重复使用旧链接 |
| 页面显示「启动票据与本游戏登记的 gameId / 版本不一致」 | 检查 `PINPLAY_GAME_ID`、`PINPLAY_GAME_VERSION` 与登记清单完全一致 |
| 页面显示「不支持的 PinPlay 模式」 | 登记清单的 `modes` 只声明了 `standard` / `mini` 之外的值，或 `modeId` 拼写不一致 |
| PinPlay 房间结束但没有更新胜负 | 检查 `PINPLAY_WEBHOOK_SECRET` 是否与登记时相同；查看 Hex 连阵服务端日志的 `[pinplay]` 输出 |
| 嵌入观战空白 | `entryUrl` 应指向 `<可达地址>/play`（不要带尾部斜杠）；确认浏览器能访问 4541，生产环境 HTTPS 与 `frame-ancestors` 已放行 PinPlay 站点 |
| 观众能操作？ | 服务端 `/api/pinplay/input` 对 `spectator` 直接 403，客户端也会忽略点击；若仍异常检查是否误用了玩家票据 |

## 5. 生产化注意

- 本工程为原型：PinPlay 房间映射与第三方会话存在服务端内存，重启会丢失，需要从 PinPlay 房间重新启动；正式接入应持久化会话并按需设置过期回收。
- 使用 HTTPS，按实际域名更新登记清单 `entryUrl` / `allowedOrigins`；若经 PinPlay 网关反代，确保 `/play` 与 `/api/pinplay/*` 路径可达并配置 `frame-ancestors` 允许 PinPlay 房间页嵌入。
- `webhookSecret` 放入密钥管理服务并支持轮换；不要使用示例默认值。
- 本仓库不提交验收脚本 / 测试代码；联调时可按本文步骤手工检查：票据一次性兑换、过期 / 版本不匹配报错、观众只读、Swap 后胜者映射、刷新恢复会话、重复事件幂等、`session.aborted`。
