# GameGen 小游戏生成器

把小游戏骨架一次性铺成能跑的工程：`templates/<模板>/` → `GamePrograms/<工程名>/`，顺带替换工程名、页面标题、开发端口。

存在的理由只有一条：**缩短"想到一个玩法 → 屏幕上有东西能动"的距离**。骨架里已经有一个完整可玩循环（输入 → 规则 → 绘制 → 结算），新工程不需要先搭脚手架。

## 模板

| 模板 | 玩法形状 | 技术栈 | 默认端口（vite / server） |
|------|----------|--------|----------|
| `game-2d` | 2D 俯视：方块吃星星，60 秒计分 | Vite + TS + Canvas2D，零运行时依赖 | 4330 / 4331 |
| `game-3d` | 3D 斜俯视第三人称：方块在圆形场地里收集发光球 | Vite + TS + three.js | 4331 / 4332 |

两个模板都是**五层结构**（`kernel` / `present` / `render` / `client` / `server`），唯一的差别在 `present` 与 `render`：
2D 输出画布像素坐标 + Canvas2D 绘制，3D 输出 45° 相机姿态 + three 渲染。

两个模板的操作、玩法形状、结算完全一致，差别只在维度与渲染方式：先跑 2D 验证手感，需要立体表现时再换 3D。端口都避开了本仓库已占用的 4317 / 4318 / 4319 / 4320。

> 模板的目录结构与分层由 [`TEMPLATE-SPEC.md`](./TEMPLATE-SPEC.md) 规定（五层：`kernel` / `present` / `render` / `client` / `server`）。新增模板或改模板前先读它——它与本文件分工不同：本文件说“怎么用”，规范说“模板必须长什么样”。

## 输入

全部来自命令行。工具**不猜**自己在仓库第几层，也不接受跨目录数层数的相对路径。

| 参数 | 必需 | 说明 |
|------|------|------|
| `--name <kebab-case>` | 是 | 工程目录名，同时作为 `package.json` 的 `name`。要求小写字母开头，只含小写字母 / 数字 / 连字符 |
| `--title <显示名>` | 否 | 页面 `<title>` 与工程 README 标题，默认由 `--name` 转成 Title Case |
| `--port <number>` | 否 | 开发服务器端口，默认按模板（`game-2d` 4330 / `game-3d` 4331） |
| `--out <dir>` | 否 | 生成到哪个父目录，默认 `<当前工作目录>/GamePrograms`。换仓库时显式传它 |
| `--template <name>` | 否 | 模板目录名，默认 `game-2d`，另有 `game-3d` |

模板源：`templates/<模板名>/`，相对本脚本所在目录（`Tools/Cli/GameGen`）。

## 输出

- `GamePrograms/<工程名>/`：一份完整的 Vite + TypeScript 工程（2D 用 Canvas，3D 用 three.js），`npm install && npm run dev` 即可玩。
- 目标目录**已存在**时报错退出，不提供覆盖选项——覆盖只会毁掉已有改动。

## 启动

在仓库根执行：

```powershell
node Tools/Cli/GameGen/gen_game.mjs --name my-game
cd GamePrograms/my-game
npm install
npm run dev
```

要 3D 骨架：

```powershell
node Tools/Cli/GameGen/gen_game.mjs --name cube-hunt --template game-3d
```

换名字与端口：

```powershell
node Tools/Cli/GameGen/gen_game.mjs --name snake --title "贪吃蛇" --port 4340
```

生成到别的仓库：

```powershell
node Tools/Cli/GameGen/gen_game.mjs --name my-game --out D:\OtherRepo\GamePrograms
```

## 模板自检

改完模板必须过校验（规范条款的可执行版）：

```powershell
node Tools/Cli/GameGen/template_spec_check.mjs --all
```

覆盖五层结构、依赖方向、内核纯净性、契约入口、脚本集合、tsconfig 开关、文档完整性等 10 项；
脚本查不了的（能否真的跑起来、服务端能否连上）见 [`TEMPLATE-SPEC.md`](./TEMPLATE-SPEC.md) §11。

## 模板约定

`templates/<模板>/` 都是**未被生成过的**普通工程目录，里面统一用四个占位符：

| 占位符 | 替换为 |
|--------|--------|
| `__GAME_SLUG__` | `--name` 的值 |
| `__GAME_TITLE__` | `--title` 的值（或由 `--name` 推导） |
| `__PORT__` | `--port` 的值（vite dev 端口） |
| `__SERVER_PORT__` | `--port` + 1（服务端端口；先替换长的那个，避免被 `_PORT__` 误伤） |

只对文本扩展名（`.ts` / `.js` / `.json` / `.html` / `.css` / `.md` / `.txt` / `.svg` 与 `.gitignore`）做替换，其余文件原样复制；`node_modules` / `dist` / `.git` 不复制。

**模板本身不要 `npm install`**：它的 `package.json` 里的 name 还是占位符，装依赖没有意义，还会把 `node_modules` 塞进 `Tools/`。要试模板就直接生成一份工程再装。

## 限制

- 两个模板都是单场景单局的原型骨架，不提供实体系统、关卡格式、资源管线；要做大就得自己拆。
- 服务端只有一局世界，没有房间与账号；多房间要把 `world` 换成 Map。
- 模板端口登记在生成器的 `TEMPLATE_DEFAULT_PORTS` 里。新增模板忘了登记时会退到 4330，可能与已有工程撞端口，需要手工 `--port` 避让。
- 不做 git 初始化、不装依赖、不写 `GamePrograms/README.md`——后者是 `developerOnly` 手工维护的文件，生成后按规则 G-004 自己补一句定位与启动方式。
- 端口只写进 `vite.config.ts`，改了端口不会回头同步已有工程。
