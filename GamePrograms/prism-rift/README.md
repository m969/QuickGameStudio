# 棱镜裂隙

**Shader 偏向的 3D 小游戏原型**：45° 固定俯视的圆形裂隙场地里，操控一枚棱镜晶体收集棱镜碎片，60 秒计分。

由 `Tools/Cli/GameGen` 的 `game-3d` 模板生成，保持五层结构（`kernel` / `present` / `render` / `client` / `server`），
在模板骨架之上把渲染层升级为**全自定义 GLSL 材质 + 全屏后处理管线**。

## 启动

```powershell
npm install
npm run dev      # http://localhost:4500
```

双进程（服务端权威世界）：

```powershell
npm run build    # 先出 dist/
npm run serve    # 服务端 http://127.0.0.1:4501
```

开发期也可以两个进程各跑一条：`npm run dev` 与 `npm run serve` 同时开，
然后访问 <http://localhost:4500/?net=server>（`/api` 已由 vite 代理到 `4501`）。

## 操作

| 输入 | 行为 |
|------|------|
| 方向键 / `W` `A` `S` `D` | 沿屏幕方向移动（45° 相机下换算成世界方向） |
| 按住鼠标 / 手指拖动 | 指针落到地面的位置，主角朝它移动 |
| `R` 或结算画面点击 | 重开一局 |
| `?seed=123` | 固定种子（同种子 + 同意图流 ⇒ 同 `hashState()`） |

## Shader 设计（都在 `src/render/scene.ts`，只属于渲染层）

| Shader | 做什么 | 关键 uniform / 技术 |
|--------|--------|---------------------|
| **场地** | 极坐标同心环 + 12 条径向光缝 + 中心呼吸波 + 拾取扩散亮环 | `uTime` / `uPulse` / `uRadius`，fragment 程序化花纹 |
| **主角棱镜** | 晶体法线方向正弦位移（呼吸形变）+ 菲涅尔虹彩色相 | `uTime` / `uPulse` / `uHue`，顶点位移 + fragment 菲涅尔 |
| **目标碎片** | 旋转条纹 + 菲涅尔高光 + 脉冲发亮 | `uTime` / `uPulse`，顶点复用晶体 Shader |
| **火花** | `InstancedMesh` 实例化 Shader | 固定容量 64 池，复用实例矩阵 |
| **后处理** | 渲染到 `WebGLRenderTarget` → 全屏 `ShaderMaterial`：径向 RGB 色散、四向邻域辉光、暗角、扫描线、拾取闪光 | `tDiffuse` / `uPulse` / `uResolution`，第二遍正交全屏 quad |

表现层只输出 `time`（表现时钟）与 `pulse`（拾取脉冲 0..1，拾取时置 1 并按 2.6/s 衰减），
`render` 把它们翻译成 Shader uniform；内核保持纯规则，不知道 Shader 的存在。

## 目录（五层）

| 路径 | 层 | 职责 |
|------|----|------|
| `src/kernel/` | ① 内核 | 纯数据 + 纯函数：数值表、rng、世界、碰撞边界、规则、快照、摘要 |
| `src/present/` | ② 表现 | 插值、45° 相机、HUD 数值、火花、表现时钟与拾取脉冲 `time/pulse` |
| `src/render/` | ③ 渲染 | 唯一碰 three 与 GLSL：自定义 Shader 材质、全屏后处理、HUD、配色 |
| `src/client/` | ④ 客户端 | 输入采集、固定步长循环、双进程连接 |
| `src/server/` | ⑤ 服务端 | 权威世界、SSE 快照、意图入口、静态托管 |
| `docs/ARCHITECTURE.md` | — | 数据流、契约、取舍 |

## 架构决策 → 条款对应

| 决定 | 对应规范 |
|------|----------|
| 五层目录 + 单向依赖 | TEMPLATE-SPEC §1 §2 |
| kernel 零 three / 零 DOM / 零随机源 / 零时钟 | §3 §6 |
| 六个内核入口 + JSON 可序列化世界 | §4 |
| 30 Hz 固定步长 + alpha 插值 | §5 |
| 严格 45° 等距相机，差异只在 `cameraHeightFor` | §4 相机公式 |
| 自定义 Shader 与 GLSL 只出现在 `render/`，内核与 present 不知道 Shader | §3（渲染层唯一碰渲染 API） |
| 后处理用 `WebGLRenderTarget` + 全屏 `ShaderMaterial`，不引入额外后处理库 | 零新增依赖 |
| 火花用固定容量 `InstancedMesh` + 实例化 Shader，容量 64 | §4 对象池 |
| `100dvh` + safe-area + 三行 grid | §8.5 竖屏 UI |
| 无 `test` / 无无头模拟 | §12 与仓库测试规范（禁止测试代码与测试流程） |
| 相对 import 带 `.ts`、`erasableSyntaxOnly` | §9 |
| `node src/server/index.ts` 零依赖跑 TS | §9 |
| 工程由 `gen_game.mjs --template game-3d` 生成 | G-007 |

## 限制

- 单场景单局：服务端只有一个世界、没有房间与账号。
- 无音效、无存档暂停；Shader 为手写内联 GLSL，未做移动端 GPU 降级适配。
- 后处理辉光是四向邻域采样的廉价近似，不是物理 Bloom。
- 没有外部模型资产：主角与目标都是程序化八面体，改造型只改 `render/scene.ts`。
- 客户端在 `?net=server` 下不做预测，弱网时会有可见延迟感。
