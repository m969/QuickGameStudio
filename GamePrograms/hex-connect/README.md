# Hex 连阵

**经典 Hex 连接棋**的浏览器实现：人机对战（三档 AI）/ 在线房间对战（含观战、断线重连、交换规则）/ 本地双人，支持 7×7、9×9、11×11、13×13 四种棋盘与 Canvas2D 响应式棋盘。

可选的 **PinPlay 第三方接入（`web_embed`）** 已实现：通过一次性 `pinplay_ticket`、第三方 `sessionKey`、固定角色座位（房主黑 / 玩家白 / 观众只读）与 HMAC 生命周期回调接入 PinPlay 房间与 iframe 观战；不配置 PinPlay 环境变量时不影响原有单机 / 在线对战。详见 [`docs/PINPLAY.md`](./docs/PINPLAY.md)。

由 `Tools/Cli/GameGen` 的 `game-2d` 模板生成，保持五层结构（`kernel` / `present` / `render` / `client` / `server`）。

## 规则

- 棋盘为 n×n 菱形六边形格；黑方连接**上下**两边获胜，白方连接**左右**两边获胜
- 双方轮流在空格落子，不可移动、不可提子
- 由于六边形棋盘拓扑，棋盘填满时必然恰好一方连通，**不会和棋**
- **交换规则（Swap / pie rule）**：黑方第一手后，白方可以不移子而选择交换执子 —— 变成白方执黑、黑方执白，棋盘不变，仍由白方落子（旧黑方玩家改执白棋）
- 本地双人默认不启用交换规则；人机与在线模式可在开局设置中开关

## 启动

```powershell
npm install
npm run dev      # 单机 / 人机 / 本地双人：http://localhost:4540
```

在线对战需要同时启动在线房间服务端：

```powershell
# 终端 A：开发前端（/api 由 vite 代理到 4541）
npm run dev      # http://localhost:4540

# 终端 B：在线房间服务端
npm run serve    # http://127.0.0.1:4541
```

生产形态（一个进程同时托管前端与在线房间）：

```powershell
npm run build
npm run serve    # 打开 http://127.0.0.1:4541
```

同网段联机：`HOST=0.0.0.0 npm run serve`，队友打开 `http://<你的IP>:4541`。
在浏览器打开带 `?room=房间码` 的链接会自动在大厅预填「在线对战 · 房间码」。

## 三种模式

### 人机对战（AI）

| 选项 | 取值 |
|------|------|
| 执子 | 执黑先手 / 执白后手 |
| AI 难度 | 简单 / 普通 / 困难 |
| 棋盘尺寸 | 7×7 / 9×9 / 11×11（标准）/ 13×13 |
| 交换规则 | 开 / 关（默认开） |

- 白方 AI 遇到中心区域的黑方首手时会选择交换执子；交换后界面会提示「AI 交换执子，你改执白棋」
- AI 不依赖时间预算（内核禁止 Date/performance），搜索量固定由难度决定，可复现
- 实测困难 AI 在 13×13 空盘首手约 0.3 秒

### 在线对战

1. 在大厅选择「在线对战」，填写昵称（可留空）与 3~12 位字母数字房间码（可点「随机」）
2. 点击「进入房间」：首个进入者执**黑**，第二个进入者执**白**，之后的进入者为**观战**
3. 两者输入同一房间码即可开下；两人都在线时才接受落子
4. 断线不会释放座位：同一浏览器（localStorage 里的 sid）刷新 / 重连会恢复原座位与颜色
5. 终局后可点「再来一局 · 交换执子」：棋盘清零、黑方先手，双方自动交换颜色
6. 顶栏房间码可点击复制邀请链接

### 本地双人

同一台设备轮流落子，黑方先手；不支持交换规则。

## 接入 PinPlay（第三方 `web_embed`）

接入模式：`web_embed`（玩家在独立页面打开，观众在 PinPlay 房间页 iframe 内嵌观战）。
不配置 PinPlay 环境变量时，下面的入口不会启用，原有 `npm run dev` / 在线对战保持不变。

### 环境变量

| 变量 | 默认值 | 作用 |
|------|--------|------|
| `PINPLAY_URL` | `http://localhost:3001` | PinPlay 服务端地址（票据兑换 + 事件回调目标） |
| `PINPLAY_GAME_ID` | `hex-connect` | 登记的 `gameId`；版本升级保持 `gameId` 不变 |
| `PINPLAY_GAME_VERSION` | `0.1.0` | 登记的 `gameVersion`，必须与登记清单一致 |
| `PINPLAY_WEBHOOK_SECRET` | 无 | 登记得到的 HMAC 回调密钥（≥16 字符）；未配置时回调禁用并告警 |
| `PINPLAY_ABORT_GRACE_SECONDS` | `90` | 双方都曾在线后同时断线多久触发 `session.aborted` |

### 启动与登记

1. 在 `D:/WebPinPlay` 启动 PinPlay 的 Redis、`server`（3001）与 `web`（3000）。
2. 构建并启动 Hex 连阵（入口与现有在线服务同进程，默认 4541）：

   ```powershell
   npm run build
   $env:PINPLAY_URL="http://localhost:3001"
   $env:PINPLAY_GAME_ID="hex-connect"
   $env:PINPLAY_GAME_VERSION="0.1.0"
   $env:PINPLAY_WEBHOOK_SECRET="replace-with-a-random-secret-at-least-16-chars"
   npm run serve
   ```

3. 用 PinPlay 开发会话登记游戏（完整 curl / PowerShell 步骤见 [`docs/PINPLAY.md`](./docs/PINPLAY.md)）：

   ```json
   {
     "gameId": "hex-connect",
     "title": "Hex 连阵",
     "version": "0.1.0",
     "mode": "web_embed",
     "entryUrl": "http://localhost:4541/play",
     "allowedOrigins": ["http://localhost:4541"],
     "minPlayers": 2,
     "maxPlayers": 2,
     "capabilities": ["launch_context", "session_events", "spectator_entry"],
     "modes": [
       { "modeId": "standard", "title": "标准 11×11 · 交换", "minPlayers": 2, "maxPlayers": 2 },
       { "modeId": "mini", "title": "快速 7×7 · 交换", "minPlayers": 2, "maxPlayers": 2 }
     ],
     "webhookSecret": "replace-with-a-random-secret-at-least-16-chars"
   }
   ```

4. 在 PinPlay 创建房间选择「Hex 连阵」与模式；两名玩家点击「启动第三方游戏」会打开 `/play?pinplay_ticket=...`，观众点击「进入第三方观战」会在房间页 iframe 内嵌同一房间的只读棋盘。

### 入口流程

```text
/play?pinplay_ticket=...
  → 页面调用 GET /api/pinplay/bootstrap?pinplay_ticket=...
  → 本服务端向 PinPlay 兑换票据（一次性，只在服务端）→ 校验 gameId/version/modeId/role/scopes/expiresAt
  → 签发第三方 sessionKey（存 sessionStorage；刷新用仍有效 sessionKey 恢复，不重复兑换票据）
  → GET /api/pinplay/stream?sessionKey=  SSE 房间状态（房主固定黑、玩家固定白、观众固定观战只读）
  → POST /api/pinplay/input?sessionKey=  单条 Intent（服务端校验角色 / 终局 / 禁止重开）
  → 生命周期 HMAC 回调：session.started → session.completed（winnerId = PinPlay userId）
    或双方在线过且同时断线超过宽限期后的 session.aborted
```

- **modeId 映射**：`standard` → 11×11 + 交换规则；`mini` → 7×7 + 交换规则；其它 `modeId` 启动时拒绝。
- **角色座位**：`host` 固定黑方、`player` 固定白方、`spectator` 固定观战（观战者操作在服务端返回 403）；PinPlay 对局结束后不能「再来一局」，请回 PinPlay 房间重新开始。
- **服务端文件**：`src/server/pinplay.ts`（票据兑换 / 会话 / 事件签名与重试 / 终局与中止检测）；`roomHost.ts` 增加固定座位参数、房间状态查询与更新回调。
- **客户端**：`main.ts` 在入口自动兑换 / 恢复会话进入房间（不经过普通大厅）；`net.ts` 在传入 `pinplaySessionKey` 时改走 `/api/pinplay/*`；观众嵌入时隐藏顶栏 / 状态栏，只保留棋盘与等待 / 结算浮层。
- **边界条件**：同一 `userId` 重开页面会复用同一内部 `sid` 与原座位；旧连接被顶替；交换执子（Swap）后座位颜色互换但 PinPlay 身份映射不变，胜者仍正确回传。

## 操作与界面

| 输入 | 行为 |
|------|------|
| 点击棋盘空格 | 在轮到己方时落子（悬停会显示半透明落子预览） |
| 交换执子（Swap）按钮 | 白方在可交换时出现；人机 / 在线模式可用 |
| 大厅按钮 | 离开当前对局回到大厅选模式（在线会离开房间） |
| 终局「再来一局」/ `R` 键 | 终局后重开（在线会交换双方颜色） |
| 复制房间码 / 邀请链接 | 顶栏房间码按钮、等待对手浮层里的按钮 |

界面元素：顶栏显示双方名字/执子归属/当前回合高亮；底部显示状态文案、手数、双方目标边图例；胜利时沿获胜路径绘制发光连线和结算浮层。

## 目录（五层）

| 路径 | 层 | 职责 |
|------|----|------|
| `src/kernel/` | ① 内核 | 纯数据 + 纯函数：`config.ts` 常量与配置、`world.ts` 棋盘世界、`hex.ts` 邻接/连通/0-1 BFS 最短路、`ai.ts` 三档 AI、`rules.ts` 意图/落子/交换/重开/快照/摘要、`rng.ts` 随机 |
| `src/present/` | ② 表现 | `presenter.ts`：六边形布局 `layoutFor`、`cellCenter`、`screenToCell` 拾取、落子/交换动画寿命、HUD 基础数据 |
| `src/render/` | ③ 渲染 | 唯一碰 Canvas2D 与 DOM：`canvas.ts` 棋盘绘制、`hud.ts` 大厅/HUD/浮层、`hud.css`、`palette.ts` 配色 |
| `src/client/` | ④ 客户端 | `input.ts` 指针/键盘采集、`net.ts` SSE/POST 房间连接、`main.ts` 状态机与主循环 |
| `src/server/` | ⑤ 服务端 | `roomHost.ts` 房间与座位管理、事件驱动广播、`app.ts` 路由与静态托管、`pinplay.ts` PinPlay 票据兑换 / 会话 / HMAC 生命周期回调、`index.ts` 入口 |
| `docs/ARCHITECTURE.md` | — | 数据流、契约、AI 与房间模型、取舍 |
| `docs/PINPLAY.md` | — | PinPlay 第三方接入（web_embed）启动、登记与验收步骤 |

## 在线协议

| 端点 | 说明 |
|------|------|
| `GET /api/stream?room=&sid=&name=&size=&swap=1\|0` | SSE：`hello`（房间 + 玩家列表 + 当前快照）→ `snapshot`（每次落子 / 交换 / 重开 / 进出房间广播） |
| `POST /api/input?room=&sid=` | 单条 Intent：`{type:"place",index}`、`{type:"swap"}`、`{type:"restart"}`；返回 204 / 400 / 403 / 404 / 409 |
| `GET /api/health` | `{ rooms, connections, seated }` |
| `GET /api/pinplay/bootstrap?pinplay_ticket=\|sessionKey=` | PinPlay 入口：服务端兑换票据 / 恢复会话 → 客户端会话信息（sessionKey / role / modeTitle / playerId…） |
| `GET /api/pinplay/stream?sessionKey=` | PinPlay 会话的 SSE 房间流：`hello` → `snapshot`（观众固定只读） |
| `POST /api/pinplay/input?sessionKey=` | PinPlay 会话的 Intent：角色 / 终局 / 禁止重开由服务端校验（观众 403） |

- 房间码 `[A-Z0-9]{3,12}`；sid `[a-z0-9_-]{4,32}`（客户端存 localStorage 键 `hex-connect-player-id`）
- 每帧广播内容：`{ type:"snapshot", room:{code,size,swapEnabled}, players:[{id,name,color,connected}], snapshot, events }`
- 房间保存在服务端内存；无连接且 30 分钟无活动的房间自动清理；服务端重启后房间清空

## AI 说明

`src/kernel/ai.ts` 的 `chooseAiAction(world, difficulty)` 是纯函数，不修改 world：

1. 先找自己的「一手获胜点」和对手的「一手获胜点」（必赢 / 必挡）
2. 用 `shortestPathCost`（0-1 BFS）评估每个空点：己方连通还差几个空格、对手还差几个空格，差值越大越好；
   再叠加微小的中心偏好与相邻己方棋子加分用于打破平局
3. 难度：
   - **简单**：在评分前 4 的候选里用确定性 rng 选一个（仍然会抢胜 / 挡必杀，但会错过部分好点）
   - **普通**：直接选评分最高点
   - **困难**：对前 8 个候选做两步极小化搜索（假设对手走最优应手，取己方最不坏的结果）
4. 白方遇到可交换局面时，按黑方首手距中心的六边形距离与难度阈值决定是否交换

## 脚本

| 命令 | 作用 |
|------|------|
| `npm run dev` | 开发前端（4540，`/api` 代理到 4541） |
| `npm run build` | `tsc && vite build`，产出 `dist/` |
| `npm run preview` | 预览构建产物 |
| `npm run serve` | 在线房间服务端 + 静态托管 `dist/`（4541） |
| `npm run typecheck` | `tsc --noEmit`，提交前门禁 |

## 里程碑

| # | 里程碑 | 内容 | 状态 |
|---|--------|------|------|
| M0 | 工程骨架 | `gen_game.mjs --template game-2d` 生成、端口 4540/4541、五层目录 | ✅ |
| M1 | 规则内核 | 六边形邻接、黑上下/白左右连通判定、Swap 规则、重开、快照与摘要 | ✅ |
| M2 | 表现与界面 | Canvas2D 棋盘、边带、棋子、悬停预览、落子/交换动画、胜利连线、大厅与 HUD | ✅ |
| M3 | 人机 AI | 三档难度、必赢/必挡、0-1 BFS 连通评估、困难两步搜索、白方交换决策 | ✅ |
| M4 | 在线对战 | 房间码、SSE 快照 + POST 意图、座位/观战/断线重连、在线 Swap、换色重开 | ✅ |

## 架构决策 → 条款对应

| 决定 | 对应规范 |
|------|----------|
| 五层目录 + 单向依赖 | TEMPLATE-SPEC §1 §2 |
| kernel 零 three / 零 DOM / 零 Math.random / 零 Date | §3 §6 |
| 六个内核入口 `createWorld / applyIntent / step / drainEvents / snapshot / hashState` + 额外 `parseIntent / isLegalPlace` | §4 |
| `World` 全部字段可 JSON 序列化；事件不参与 `hashState`；回合制 `step` 只累计时间步数 | §4 |
| `present` 负责六边形几何（`layoutFor / cellCenter / screenToCell`），`render` 只画与反查，不另写坐标换算 | §3 投影边界 |
| `render` 是唯一碰 Canvas2D 与 DOM 的层；HUD 只写 ViewModel，不做规则判断 | §3 |
| 动画用 `present` 的表现时钟与一次性事件（place / swap），无随机源 | §3 §6 |
| 触控 `touch-action:none` 只作用于画布；`100dvh` + safe-area；`[hidden]` 强制不占位 | §8.5（部分约定） |
| 联机走服务端权威房间：SSE 广播快照 + POST 单条意图，服务端校验轮次、座位与合法性 | 已定方案；房间模型见 `docs/ARCHITECTURE.md` |
| PinPlay 第三方接入：服务端兑换一次性票据 + 第三方 `sessionKey` + 固定角色座位 + HMAC 生命周期回调 | 遵循 `D:/WebPinPlay/第三方游戏接入指南.md`；不改内核，不把规则复制进平台 |
| PinPlay 角色 → 座位由 `roomHost.openStream(forcedColor)` 强制映射（host=黑 / player=白 / spectator=观战） | 观众即使先进入也不会抢占座位；观战者操作在服务端被拒 |
| PinPlay 入口页复用同一份 `dist/`：`/play` 回退 `index.html`；`main.ts` 按 URL 参数自动进入会话，普通入口仍走大厅 | 不为第三方接入维护第二套前端 |
| AI 纯函数、固定搜索量、随机性来自 `makeRng(seed ^ 派生值)`，可复现 | §3 §6 |
| 无 `test` / 无无头模拟 / 未编写任何测试代码 | §12 与仓库测试规范（禁止测试代码与测试流程） |
| 相对 import 带 `.ts`、`erasableSyntaxOnly` | §9 |
| `node src/server/index.ts` 零依赖跑 TS | §9 |
| 工程由 `gen_game.mjs --template game-2d` 生成 | G-007 |

## 限制

- 在线房间只在服务端内存里，**重启服务端即清空**；没有持久化棋谱、ELO、账号体系
- 没有计时器 / 超时判负 / 悔棋 / 求和 / 聊天；两人必须同时在线才能落子
- PinPlay 接入为原型实现：第三方会话与房间映射保存在服务端内存（服务重启后需从 PinPlay 重新启动）；只在双方都曾在线且之后同时断线超过 `PINPLAY_ABORT_GRACE_SECONDS`（默认 90 秒）时上报 `session.aborted`；PinPlay 对局结束后不支持在第三方页面重开；生产部署需自行配置 HTTPS、CSP `frame-ancestors` 与密钥管理
- 观战者可见棋盘与结果，但不可操作，也无观战人数上限控制
- 本地双人不支持 Swap 规则；在线 / 人机的 Swap 由服务端 / 客户端交换玩家颜色实现（棋盘不换子）
- AI 是启发式 + 两步搜索，不是 MCTS / 神经网络强度；简单难度会随机错过部分好点但仍会挡必杀
- 没有音效；移动端竖屏可玩，但 11×11 / 13×13 棋盘在竖屏下棋子较小，建议横屏或桌面体验
- 没有外部素材依赖，全部画面由 Canvas2D 与 CSS 绘制
