# GamePrograms

小游戏工程槽位。

> 本目录内的 `rules.json` 是槽位规则（游戏工程需遵守的约定），不是游戏工程；槽位内实际有哪些工程，看本目录下的子目录。

## 新建一个工程

用生成器铺骨架，别手工抄：

```powershell
node Tools/Cli/GameGen/gen_game.mjs --name my-game                      # 2D（Canvas）
node Tools/Cli/GameGen/gen_game.mjs --name my-3d --template game-3d      # 3D（three.js）
cd GamePrograms/my-game
npm install
npm run dev
```

生成结果是 Vite + TypeScript 的**五层**可玩工程（`kernel` / `present` / `render` / `client` / `server`，输入 → 规则 → 绘制 → 结算已闭环），改玩法只动 `src/kernel/rules.ts` 与 `src/kernel/config.ts`。
层间契约与数据流见工程内的 `docs/ARCHITECTURE.md`；模板规范见 [`../Tools/Cli/GameGen/TEMPLATE-SPEC.md`](../Tools/Cli/GameGen/TEMPLATE-SPEC.md)。

**这是默认路径**（规则 G-007）：新工程先走生成器，拿到五层结构再改玩法，不要从空目录手抄。

手工新建或从外部装入的工程也可以，但要在工程 `README.md` 里写明结构、来源与不采用模板的理由，并满足：工程根直接放成 `GamePrograms/<工程名>/`、工程内自带构建入口、工程内写 `README.md` 说明定位与启动方式。

## 当前装载

> 本区段由 [`Tools/gf.mjs`](../Tools/gf.mjs) 根据 [`manifest.json`](./manifest.json) 生成，**请勿手改**。
> 改完 manifest 后运行 `node Tools/gf.mjs programs`；`node Tools/gf.mjs programs --check` 可校验表是否最新，
> 并交叉校验每个工程的 `port` 与它 `vite.config.ts` 的 `port` 是否一致。

<!-- gf:index:begin 由 Tools/gf.mjs 生成，勿手改 -->

| 工程 | 定位 | 引擎 | 分类 | 端口 | 启动方式 | 状态 |
|------|------|------|------|------|----------|------|
| [Hex 连阵](./hex-connect/) | 经典 Hex 连接棋：7/9/11/13 棋盘、Swap 交换规则、三档 AI、在线房间对战（观战 / 断线重连 / 换色重开）与本地双人，Canvas2D 五层结构；支持 PinPlay 第三方接入（web_embed 票据兑换 / 会话 / HMAC 生命周期回调与 iframe 观战） | 2D | 棋类 | 4540 | `cd GamePrograms/hex-connect && npm run dev`（<http://localhost:4540>） | 原型 |
| [岛屿工坊](./island-tycoon/) | 竖屏 3D 沙盒经营：12×12 泥土小岛，点评级 → 游客 → 收入，含居民租金 / 星级解锁 / 里程碑 / 存档 | 3D | 经营 | 4350 | `cd GamePrograms/island-tycoon && npm run dev`（<http://localhost:4350>） | 原型 |
| [灵械纪元](./lingxie-era/) | 横屏 3D 固定 45° 俯视 · 异世界科技修炼 MMO 原型：灵械模块改造功法（御剑/雷法/回春三槽变体）+ 灵械核心解锁模块 + 灵机采集与境界突破 + 灵脉潮汐公共事件 / 陨星傀首领，SSE+POST 联服与 AOI 裁剪、玩家存档、头顶血条与伤害飘字、GLB 实体模型（缺失自动回退程序化几何） | 3D | MMO | 4530 | `cd GamePrograms/lingxie-era && npm run dev`（<http://localhost:4530>） | 原型 |
| [火星开发模拟器](./mars-colony/) | 竖屏 3D 沙盒经营 · 同一套经营框架换到火星红沙，设施为居住舱 / 补给站 / 精炼厂 / 温室 | 3D | 经营 | 4450 | `cd GamePrograms/mars-colony && npm run dev`（<http://localhost:4450>） | 原型 |
| [像素原野](./pixel-meadow/) | 像素偏向 2D 多人术法大乱斗原型：低分辨率虚拟画布（短边 180）+ 最近邻整数倍放大 + ASCII 像素精灵，4~6 人自由乱斗（本地 1 真人 + 3 机器人 / 在线共享世界），四选一灵根术法 + 通用灵矢 / 位移 / 奥义，拾取灵草回血充能，先到 8 击败或 2 分钟结算 | 2D | 动作 | 4510 | `cd GamePrograms/pixel-meadow && npm run dev`（<http://localhost:4510>） | 原型 |
| [卡通沙盘](./toon-diorama/) | 卡通 Shader 美术展示 3D 原型：45° 固定俯视小岛收集五角星，赛璐璐三阶明暗 / 反壳描边 / 硬边高光 / 边缘光 / 卡通天空与分层海水，60 秒计分 | 3D | 视觉 | 4500 | `cd GamePrograms/toon-diorama && npm run dev`（<http://localhost:4500>） | 原型 |
| [超能弹战](./toon-tps/) | 卡通第三人称射击（TPS）能量弹 PvP 原型：圆形浮空能量竞技场，最多 8 真人分房间混战，10 击败 / 150 秒决胜；键鼠指针锁 + 触屏双摇杆（含辅助瞄准），卡通 Shader 角色与能量弹、扫掠命中判定、SSE/POST 多房间服务端 | 3D | 射击 | 4550 | `cd GamePrograms/toon-tps && npm run dev`（<http://localhost:4550>） | 原型 |
| [守卫防线](./tower-defense/) | 竖屏 3D · 波次防守塔防，敌人沿固定蛇形路径从传送门走向核心，花金币建箭塔/炮塔/冰塔拦截，八波清空即胜、命归零即败 | 3D | 塔防 | 4360 | `cd GamePrograms/tower-defense && npm run dev`（<http://localhost:4360>） | 原型 |
| [仙途副本](./xiuxian-dungeon/) | 竖屏 3D 动作 · 45° 固定视角打 Boss，自动普攻 + 三个主动技能，走位躲冲撞（联机待接） | 3D | 动作 | 4460 | `cd GamePrograms/xiuxian-dungeon && npm run dev`（<http://localhost:4460>） | 原型 |
| [修仙路](./xiuxian-path/) | 2D 俯视 · 打坐修炼 + 下山打怪双轨，串起背包 / 属性 / 任务 / 奖励四个系统，进度存服务端 data/save.json | 2D | 冒险 | 4470 | `cd GamePrograms/xiuxian-path && npm run dev`（<http://localhost:4470>） | 原型 |
| [问心](./xiuxian-story/) | 2D 剧情短篇 · 道心/修为/灵石三条数值驱动的分支剧情，3 结局；剧本是数据（public/data/story.json），由 StoryStudio 编辑 | 2D | 剧情 | 4480 | `cd GamePrograms/xiuxian-story && npm run dev`（<http://localhost:4480>） | 原型 |
| [问道九州](./xiuxian-world/) | 横屏 3D 固定 45° 俯视 · 修仙题材小服级 MMO 探索原型：JSON 数据驱动任务链 / 背包装备 / 技能与妖物 AI / SSE+POST 联机 / 玩家存档 | 3D | MMO | 4490 | `cd GamePrograms/xiuxian-world && npm run dev`（<http://localhost:4490>） | 原型 |
| [一剑独尊大乱斗](./yijian-brawl/) | 卡通 Shader 3D 修仙大乱斗原型（巨型浮空剑冢秘境）：半径 94.5 古剑台，两圈迷宫回廊墙 + 8 道径向障壁，含楼阁 / 镇剑塔 / 祭坛 / 山门牌坊、十字主路 / 草斑 / 灵泉池地形与岩石 / 残柱 / 断剑堆障碍；WASD / 摇杆移动，长按蓄势一剑斩（蓄势越久越远越大），击碎 18 个古剑匣拾取武器道具，护盾格挡，1 真人 + 4 AI 剑修 90 秒混战 | 3D | 动作 | 4520 | `cd GamePrograms/yijian-brawl && npm run dev`（<http://localhost:4520>） | 原型 |
| [御剑凌霄](./yujian-arena/) | 横屏修仙题材卡通第三人称射击（TPS）PvP 原型：浮空青玉仙台，三种可选剑气武器（拂云/镇岳/流光）与三种防御法器（护体玉符/玄龟甲/回春葫芦），阵亡后可点击重选装备，1/2/3 键释放符箓/天雷/御风；支持自由混战与 4v4 四象对阵双模式与两套地图（半径 28 / 34，含移动掩体与视线遮挡），最多 8 真人分房间混战，键鼠指针锁 + 触屏双摇杆（竖屏提示旋转），Sculta 建模 GLB 资产 + 卡通 Shader + WebAudio 程序化音效，SSE/POST 多房间服务端 | 3D | 射击 | 4560 | `cd GamePrograms/yujian-arena && npm run dev`（<http://localhost:4560>） | 原型 |

<!-- gf:index:end -->

生成器不会自动写本表：新工程落地后按规则 G-004 在 [`manifest.json`](./manifest.json) 的 `programs` 里登记一条，再运行 `node Tools/gf.mjs programs`。

## 槽位规则

约束条款在 [`rules.json`](./rules.json)（上位规则见仓库根 [`rules.json`](../rules.json)），要点：

- 工程根直接是 `GamePrograms/<工程名>/`，槽位根不放散落源码与构建入口。
- 清单以 [`manifest.json`](./manifest.json) 为唯一真相源（G-004），README 的索引表由 `gf.mjs programs` 生成。
- 工程可独立构建，不依赖 `Tools/` 的运行状态，也不用仓库根脚本。
- 工具产物落在工程内的固定子目录，工程侧只读文件，不引用 `Tools/` 的源码路径。
- 新工程默认走五层模板（`gen_game.mjs`）；偏离时在工程 README 写明理由（G-007）。
