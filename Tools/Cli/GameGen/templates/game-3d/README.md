# __GAME_TITLE__

由 `Tools/Cli/GameGen` 生成的 3D 小游戏骨架：五层架构 + three.js，一个会转身的方块在圆形场地里收集漂浮的小球，60 秒一局。

模板即起点：结构本身就是可维护的样子，改玩法不需要先重排目录。

## 启动

```powershell
npm install
npm run dev      # http://localhost:__PORT__
```

双进程（服务端权威世界）：

```powershell
npm run build    # 先出 dist/
npm run serve    # 服务端 http://127.0.0.1:__SERVER_PORT__
```

开发期也可以两个进程各跑一条：`npm run dev` 与 `npm run serve` 同时开，
然后访问 <http://localhost:__PORT__/?net=server>（`/api` 已由 vite 代理到 `__SERVER_PORT__`）。

## 脚本

| 命令 | 作用 |
|------|------|
| `npm run dev` | 单进程开发：本地世界 + HMR |
| `npm run build` | `tsc && vite build`，产出 `dist/` |
| `npm run preview` | 预览构建产物 |
| `npm run serve` | 权威服务端，同时托管 `dist/` |
| `npm run typecheck` | `tsc --noEmit`，提交前门禁 |

## 目录（五层）

| 路径 | 层 | 职责 |
|------|----|------|
| `src/kernel/` | ① 内核 | 纯数据 + 纯函数：数值表、rng、世界、规则、快照、摘要 |
| `src/present/` | ② 表现 | world → ViewModel：插值、45° 相机、HUD 数值、火花 |
| `src/render/` | ③ 渲染 | 唯一碰 three 与 DOM：场景、HUD、配色 |
| `src/client/` | ④ 客户端 | 输入采集、固定步长循环、双进程连接 |
| `src/server/` | ⑤ 服务端 | 权威世界、SSE 快照、意图入口、静态托管 |
| `docs/ARCHITECTURE.md` | — | 数据流、契约、取舍 |

## 操作

| 输入 | 行为 |
|------|------|
| 方向键 / `W` `A` `S` `D` | 沿屏幕方向移动（45° 相机下会自动换算成世界方向） |
| 按住鼠标 / 手指拖动 | 指针落到地面的位置，主角朝它走 |
| `R` 或结算画面点击 | 重开一局 |
| `?seed=123` | 固定种子（同种子 + 同意图流 ⇒ 同结果） |

## 架构决策 → 条款对应

| 决定 | 对应规范 |
|------|----------|
| 五层目录 + 单向依赖 | TEMPLATE-SPEC §1 §2 |
| kernel 零 three / 零 DOM / 零随机源 | §3 §6 |
| 六个内核入口 + JSON 可序列化世界 | §4 |
| 30 Hz 固定步长 + alpha 插值 | §5 |
| 严格 45° 等距相机，差异只在 `cameraHeightFor` | §4 相机公式 |
| 火花用固定容量 `InstancedMesh` | §4 对象池 |
| `100dvh` + safe-area + 三行 grid + 胶囊按钮 | §8.5 竖屏 UI |
| 无 `test` / 无无头模拟 | §12（仓库规则禁止测试流程） |
| 相对 import 带 `.ts`、`erasableSyntaxOnly` | §9 |
| `node src/server/index.ts` 零依赖跑 TS | §9 |

## 限制

- 单场景单局：服务端只有一个世界、没有房间与账号。
- 无音效、无存档、无暂停。
- 没有外部模型资产：玩家与目标都是程序化几何；要贴图或 GLB，改 `render/scene.ts` 即可，规则层不用动。
- 客户端在 `?net=server` 下不做预测，弱网时会有可见延迟感。
