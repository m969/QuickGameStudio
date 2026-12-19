# PixelSearch（本地像素图检索 CLI 包装器 + Skill）

本地 **Pixel Search（pixel-search-zh）** 的仓库内入口：把已安装的 skill 脚本 `scripts/pixel.ts` 包装成命令行工具，用于从本地 **140 万张 CC0 16×16 像素图（Pixel Art Atlas 1.4M）** 里按中文 / 英文语义搜索，导出放大透明底 PNG、整套道具图（一行一种）或按编号拼图。

> 定位：小图标 / 道具 / 小怪 / 地图块等 **16×16 像素素材检索**用 PixelSearch；像素画精修用 Aseprite；大立绘 / 概念图 / 贴图文生图用 [`Cli/ComfyUI`](../ComfyUI/README.md)（MOSS）；3D 模型用 Blender / [Sculta](../Sculta/README.md)。像素素材完整工作流（ComfyUI 生成底图 → Aseprite 缩网格重绘 → 体检）见 [Tools/README.md](../../README.md)「像素素材工作流」。
>
> **进游戏请用 `--scale 1`**：默认 `--scale 8` 输出的是给肉眼看的预览放大图；游戏资产应保留 16×16 原图，由渲染层最近邻整数倍放大。

## 来源与版本

| 项 | 值 |
|----|----|
| 上游 | <https://github.com/nativejie/pixel-search-zh>（Pixel Search 汉化版 skill） |
| 上游提交 | `8de3a8b4f2f28dc4385b166f1e2f5105d515e716`（2026-11-14，图片分页 4200–5505） |
| 上游引擎来源 | <https://huggingface.co/spaces/cfahlgren1/pixel-search>（`scripts/engine.ts` 原样取自 Pixel Search，CC0） |
| 图库数据 | Pixel Art Atlas 1.4M：1,409,404 张 16×16 透明底像素图、6194 类、**CC0**；本机数据 5506 个分页（约 188MB） |
| 安装位置（本机） | `%USERPROFILE%\.agents\skills\pixel-search-zh`（pi / Claude 技能目录；**不复制进本仓库**） |
| 本目录 | 仅保留包装器 `gen_pixel_assets.mjs` + README + package.json（零依赖，Node ≥ 22.6 直接跑上游 .ts） |
| 同步方向 | 上游 GitHub → 本机 skill 目录（`git pull` 更新）；本仓库包装器随仓库维护 |

### 安装 / 更新上游 skill

在新机器上需要先安装上游 skill（克隆自带 `data/`，无需再拉图库）：

```powershell
git clone --depth 1 https://github.com/nativejie/pixel-search-zh.git "$env:USERPROFILE\.agents\skills\pixel-search-zh"
# 更新（本机已安装时）
cd "$env:USERPROFILE\.agents\skills\pixel-search-zh"; git pull
# 自检包装器语法
cd Tools/Cli/PixelSearch; npm run typecheck
```

- pi 会从 `~/.agents/skills/` 发现该 skill（`SKILL.md` 的 name 为 `pixel-search-zh`）；新会话中可直接按 skill 说明使用。
- 若数据缺失，可在 skill 目录内运行 `node scripts/fetch-data.ts` 从 Hugging Face 原站补齐（或 `--from <镜像地址>`、`--from <本机 data 目录>`）。
- 环境变量 `PIXEL_SEARCH_SKILL_DIR` 可覆盖 skill 目录；`--data <目录>` 或 `PIXEL_SEARCH_DATA` 可指定图库数据目录。

## 命令（在仓库根执行）

包装器会强制要求 `--out` 显式指向目标输出目录（遵循仓库规则 R-003 / R-005，不让游戏资产默认写进工具目录），其余参数原样透传给上游 `scripts/pixel.ts`。

```powershell
# 1. 搜一种东西，出每张 PNG + sheet.png + result.json
node Tools/Cli/PixelSearch/gen_pixel_assets.mjs search "红色的龙" --n 24 --scale 8 `
  --out GamePrograms/<工程>/assets/pixel-out

# 2. 一整套道具，每种多个备选（一行一种，出 kit.png）
node Tools/Cli/PixelSearch/gen_pixel_assets.mjs kit "剑,盾牌,血瓶,钥匙,金币" --each 6 --scale 8 `
  --out GamePrograms/<工程>/assets/pixel-kit

# 3. 挑好编号后拼成最终那张（01-编号.png… + pick.png）
node Tools/Cli/PixelSearch/gen_pixel_assets.mjs pick "1240488,1090627,956770" --cols 8 --scale 8 `
  --out GamePrograms/<工程>/assets/pixel-pick

# 4. 看某一张
node Tools/Cli/PixelSearch/gen_pixel_assets.mjs show 1240488 --scale 8 --out GamePrograms/<工程>/assets/pixel-out

# 5. 用英文搜（中文词表没对应时更准，可中英混写）
node Tools/Cli/PixelSearch/gen_pixel_assets.mjs search "wooden treasure chest" --n 12 --out GamePrograms/<工程>/assets/pixel-out
```

参数（上游 `pixel.ts`）：

| 参数 | 说明 |
|------|------|
| 子命令 | `search "<查询>"` 搜一种；`kit "<a,b,c>"` 整套道具；`pick "<id,id,...>"` 按编号拼图；`show <id>` 导出单张 |
| `--n <数量>` | search 返回数量，默认 24 |
| `--each <数量>` | kit 每种道具的候选数量，默认 4 |
| `--cols <列数>` | pick 拼图列数，默认 8 |
| `--scale <倍数>` | 最近邻放大倍数，默认 8（1 为原始 16×16） |
| `--bg "#ffffff"` | 透明底填成指定颜色，默认保持透明 |
| `--out <目录>` | **必填**（包装器强制）。输出目录，建议指向目标游戏工程 `assets/` 下 |
| `--data <目录>` | 可选：图库数据目录（默认 skill 目录下 `data/`，或环境变量 `PIXEL_SEARCH_DATA`） |

- 每次都会写 `result.json`：每张图编号、类别、英文说明、文件路径，以及中文被换成的英文（`english`）、未识别字（`unknown`）、匹配总数（`matched`）。
- 建议顺序：先看 `result.json` 的 `english` / `unknown` 确认翻译对不对 → 打开 `sheet.png` / `kit.png` 肉眼挑 → 用 `pick` 出最终图；一套道具尽量挑描边、配色接近的。
- 退出码：0 成功 / 1 参数或 skill 缺失错误 / 其余透传上游 `pixel.ts`。

## `pixel_check.mjs`（像素素材 / 图集体检）

零依赖校验类脚本（命名符合规则 R-009），在成品 PNG / Aseprite 图集进游戏前跑：

```powershell
# 16x16 小件：要求尺寸 16、颜色 ≤ 16、有透明底
node Tools/Cli/PixelSearch/pixel_check.mjs --input GamePrograms/<工程>/public/assets/pixel/items/chest.png `
  --size 16 --max-colors 16 --require-transparent

# 角色图集：同时校验 spritesheet JSON（Aseprite hash / array 格式）
node Tools/Cli/PixelSearch/pixel_check.mjs --input GamePrograms/<工程>/public/assets/pixel/characters/ronin.png `
  --size 384x48 --sheet GamePrograms/<工程>/public/assets/pixel/characters/ronin.json `
  --frame-size 48 --max-colors 32 --require-transparent
```

参数：

| 参数 | 说明 |
|------|------|
| `--input` / `-i` | **必填**。待体检的 PNG（8-bit 非隔行，RGBA / RGB / 索引色 / 灰度） |
| `--size <N\|WxH>` | 可选：期望尺寸（如 `16`、`48`、`32x48`），不符则失败 |
| `--max-colors <n>` | 可选：可见颜色（alpha > 0 去重 RGB）上限，超出则失败 |
| `--require-transparent` | 可选：要求存在透明像素（alpha = 0），否则失败 |
| `--sheet <json>` | 可选：Aseprite 导出图集 JSON，检查帧越界、空帧、meta.size 与 PNG 尺寸一致 |
| `--frame-size <N\|WxH>` | 可选：配合 `--sheet` 检查每帧尺寸（优先 `spriteSourceSize`） |
| `--json` | 输出 JSON 报告（含 `failures` / `warnings` / `ok`） |

- 半透明像素（`0 < alpha < 255`）默认只给**警告**（提示可能有抗锯齿脏边）；`--size` / `--max-colors` / `--require-transparent` / 图集校验失败时退出码为 1。
- 只读文件，不写产物；像素透明底请用 Aseprite 色键 / 重绘处理，不要用 Qwen 抠图（生成式重绘会破坏像素网格）。

## 输入 / 输出与副作用

| 项 | 内容 |
|----|------|
| 输入 | 中文 / 英文查询词或编号列表、放大倍数、底色、输出目录 |
| 输出 | `--out` 目录下的放大 PNG（单张 / `sheet.png` / `kit.png` / `pick.png`）与 `result.json`；控制台打印 `english`、`unknown`、`matched` |
| 副作用 | 仅写 `--out` 指定目录；启动一个 Node 子进程跑上游 `scripts/pixel.ts`；无网络请求（数据已在本地） |
| 输入 / 输出（`pixel_check.mjs`） | 输入一份 PNG（可选一份图集 JSON）；输出中文体检报告（`--json` 输出 JSON），不写文件；失败退出码 1 |

## 限制

- 每张只有 **16×16**，适合道具、图标、小怪、地图块，不适合大角色立绘；大立绘 / 概念图请用 [`Cli/ComfyUI`](../ComfyUI/README.md) 的 MOSS 生图。
- 图库偏西式游戏素材：中国特有物件有的有（饺子、灯笼、月饼、鞭炮），有的没有（粽子、红包）；`matched` 为 0 或结果不对时换英文具体词再搜，别硬塞近似图。
- 中文按 `assets/zh.json` 词表转英文再搜，词表换错会导致结果偏差；值得检查 `result.json` 的 `english` / `unknown`。
- 图库图片为 AI 生成（Krea 2 Turbo + 像素风 LoRA），CC0 可商用 / 修改 / 不署名，但商用前建议人工过一眼是否撞现有作品。

## 许可

- 上游代码（`scripts/pixel.ts`、`scripts/fetch-data.ts`、中文词表 `assets/zh.json`）：MIT。
- `scripts/engine.ts`、图库 `data/`：来自 Pixel Search / Pixel Art Atlas，CC0；查词向量来自 MIT / Apache-2.0 开源模型。详见上游 `NOTICE.md` 与 `data/NOTICE-upstream.md`。
