# Sculta

[Sculta](https://github.com/wrong-nebula/sculta) 的参数化 B-rep 硬表面建模入口：通过仓库内封装的 `sculta-3d`（npm/WASM，无桌面软件依赖）把 `.sculta` 脚本（Sculta-Pipe）生成 **GLB / STEP / 3MF / STL / OBJ** 模型与零 GPU 预览 **PNG / SVG 蓝图**，同时提供 **stdio MCP 服务**供 AI 协作者调用。

> 不适合有机形（角色 / 怪物 / 植物）：硬表面、尺寸精确的设施 / 零件 / 机关 / 建筑部件用 Sculta；角色与有机模型用 Blender、手绘插画用 Krita、像素画用 Aseprite。

## 来源与版本

| 项 | 值 |
|----|----|
| 上游 | <https://github.com/wrong-nebula/sculta> |
| npm 包 | `sculta-3d`（本目录 `package.json` 锁定 `0.4.6`） |
| 形态 | WASM CLI + 库 + MCP 服务器（无需 Blender / GPU / 桌面进程） |
| 仓库根 MCP 配置 | [`.mcp.json`](../../../.mcp.json)（注册 `sculta` MCP） |

## 安装与自检

```powershell
cd Tools/Cli/Sculta
npm install              # 安装本目录依赖 sculta-3d（仅 ~0.8 MB WASM 包）
npm run version          # sculta 0.4.6 (WASM)
npm run spec             # 输出 Sculta-Pipe 语言速查（写脚本前先看）
npm run typecheck        # node --check gen_glb.mjs
```

全局安装过 `sculta-3d` 时也可以直接用 `sculta` 命令，但本目录的包装器优先使用本地依赖，保证换机器后按目录 `npm install` 即可用（符合「一目录一工程」）。

## 生成模型（CLI）

```powershell
# 在仓库根执行（输出路径按规则显式传给目标游戏工程的 public/models/，不数相对目录层级）
node Tools/Cli/Sculta/gen_glb.mjs --script Tools/Cli/Sculta/examples/example_hard_surface.sculta `
  --out GamePrograms/<工程>/public/models/part.glb `
  --render GamePrograms/<工程>/public/models/part.png `
  --draw GamePrograms/<工程>/public/models/part.svg `
  --scene --critique
```

参数：

| 参数 | 说明 |
|------|------|
| `--script <file.sculta>` | **必填**。Sculta-Pipe 脚本文件 |
| `--out <file>` | **必填**。模型输出文件（`.glb` / `.obj` / `.stl` / `.3mf` / `.step` / `.blend`） |
| `--render <file.png>` | 可选。零 GPU 预览图（默认 `quad` 四视图或 `iso` / `front` / `top` 等） |
| `--draw <file.svg>` | 可选。带尺寸的三视图向量蓝图 |
| `--view quad\|iso\|front\|back\|right\|left\|top` | 预览角度，默认 `quad` |
| `--size <px>` | 预览 PNG 边长，默认 `512` |
| `--unit m\|cm\|mm\|um\|in\|ft` | 模型单位（默认 `m`；`.3mf` / `.step` 会记录单位，`.glb` 统一换算成米） |
| `--scene` | 导出 / 渲染脚本里**所有命名部件**；多部件脚本必须加，否则只导出最后一个部件 |
| `--critique` | 运行确定性工艺体检 + 装配接触图检查 |
| `--no-strict` | 关闭默认严格水密流形校验（不推荐，失败时默认退出码 3） |

- 所有输出父目录不存在时会自动创建；工具目录内不放游戏资产（遵循 R-005，产物落回目标工程固定子目录）。
- 退出码：0 成功 / 1 参数或环境错误 / 2 sculta 用法错误 / 3 严格流形校验失败。

### 示例脚本

`examples/example_hard_surface.sculta` 演示倒角底座、中心孔、四角铆钉、铜芯、灵能环与发光球顶（多部件场景，导出时加 `--scene`）：

```text
base = box(2.4, 2.4, 0.28, z0=0) | mat(...) | bevel(top_rim, 0.05, 2) | cut(cyl(...)) | add(cyl(...), at=[...])
ring = torus(0.9, 0.075) | mat(..., emissive=...) | move(0, 0, 0.36)
core = cyl(0.5, 0.85, segs=32) | mat(...) | bevel(...) | move(0, 0, 0.705)
cap  = sphere(0.26) | mat(...) | move(0, 0, 1.22)
```

常用 Sculta-Pipe 约定：Z 轴向上、默认单位米、`.glb` 导出会自动转 Y-up；写脚本前用 `npm run spec` 查语法与操作符；
脚本内**不要写注释**（`//` 或中文说明都会报 unexpected character），说明文字放在 README 里；
复杂细节用 `--scene` 多部件而不是布尔合并；切孔时切割圆柱高度要大于板厚，避免共面。

## MCP 服务

本仓库根目录已提供 [`.mcp.json`](../../../.mcp.json)：

```json
{
  "mcpServers": {
    "sculta": {
      "command": "npx",
      "args": ["-y", "-p", "sculta-3d", "sculta-mcp"]
    }
  }
}
```

也可以在任意支持 stdio MCP 的客户端里手动注册（不依赖仓库内配置）：

- `command`: `npx`，`args`: `["-y", "-p", "sculta-3d", "sculta-mcp"]`
- 或本目录 `npm install` 后运行 `npm run mcp`（等价于 `sculta-mcp`）
- 支持的工具（4 个，schema 约 900 tokens）：`eval`（运行 Sculta-Pipe，可融合导出/预览 PNG）、`inspect`（几何事实 / 工艺体检 / 接触图）、`tx`（checkpoint / rollback / undo / reset）、`export`（批量导出 GLB/STEP/3MF/STL/OBJ/SVG/PNG）

> MCP 会话状态保存在服务进程内：`eval` 的命名部件与标量在连续调用间保留；需要重来时用 `tx(reset)`。
> 导出的游戏资产仍应写到目标工程固定目录（如 `GamePrograms/<工程>/public/models/`），不要留在工具目录。

## 输入 / 输出

| 项 | 内容 |
|----|------|
| 输入 | Sculta-Pipe 脚本文件（`--script`）；可选单位 / 预览视角 / 尺寸等参数 |
| 输出 | 模型文件（`--out`）：GLB / OBJ / STL / 3MF / STEP / blend；预览 PNG（`--render`）；蓝图 SVG（`--draw`） |
| 副作用 | 仅写 `--out` / `--render` / `--draw` 指定的文件及自动创建父目录；无网络请求（依赖安装后离线） |
| MCP | `sculta`（stdio）：`eval / inspect / tx / export`，供 AI 协作者直接建模、检查与导出 |

## 限制

- 只适合硬表面 / 参数化零件 / 机关 / 建筑部件；不适合角色、怪物、毛发、植被等有机形（请用 Blender 或 Krita）
- 默认严格模式拒绝非水密 / 非流形几何（退出码 3）；布尔切割失败时先检查切割体是否贯穿与共面问题
- `.glb` 为静态网格（PBR 材质 + UV），不带骨骼动画；多部件场景需 `--scene` 才会一起导出 / 渲染
- WASM 引擎为单线程同步执行，超大复杂布尔可能耗时明显；复杂模型建议拆分命名部件并用 `--scene`
- 版本锁定 `sculta-3d@0.4.6`；升级时同步更新 `package.json` 与本文档
