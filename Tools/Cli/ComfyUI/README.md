# ComfyUI（本地生图 / 抠图 CLI + MCP + HTTP API）

本地 **ComfyUI** 的仓库内入口：把本机已启动的 ComfyUI 服务（默认 `127.0.0.1:8188`）封装成**零依赖命令行工具**与 **stdio MCP 服务器**，并记录可直接调用的 HTTP API。内置五条本地工作流：

| 用途 | 入口 | 引擎 / 模型 | 产物 |
|------|------|-------------|------|
| **MOSS 生图（默认）** | `gen_image.mjs --engine moss` | MOSS-Image + qwen3.5_9b + flux2-vae_small | 高质量文生图 PNG（默认 1024×1024） |
| **SD checkpoint 生图** | `gen_image.mjs --engine sd` | `models/checkpoints/` 下的 SD/SDXL checkpoint | 传统文生图 PNG（默认 512×768） |
| **Qwen 2.1 生图** | `gen_image.mjs --engine qwen` | Qwen-Image 2.1 纯文生图（无参考图，`TextEncodeQwenImage21`） | 方图 PNG（默认 1024×1024；像素预设默认引擎） |
| **Qwen 抠图** | `gen_cutout.mjs --input <源图> --out <图>` | Qwen-Image 2.1 图生图（`TextEncodeQwenImage21`） | **透明底 RGBA PNG**（生成式去背景） |
| **混元 3D 2.1 图生 3D** | `gen_model.mjs --input <参考图> --out <模型.glb>` | 原生 Hunyuan3Dv2 白模 + 自定义节点 `ComfyUI-Hunyuan3d-2-1` 多视图 PBR 贴图 | **GLB 模型**（默认带 albedo + metallic-roughness 贴图；`--no-paint` 只出白模） |

> 定位：像素画精修用 Aseprite、3D 模型用 Blender / [Sculta](../Sculta/README.md)、手绘插画用 Krita；**概念图 / 立绘 / 图标等文生图走 MOSS，去背景做透明素材走 Qwen 抠图**；低多边形素材的三视图参考图由 MOSS 生成（见第 3 节，后续建模交给 [Dust3D](../Dust3D/README.md)）；地表 / 场景贴图参考图见第 5 节（后续由程序化或手绘复刻为无缝贴图）；像素 sprite 底图默认用 Qwen-Image 2.1 文生图生成（见第 4 节，后续在 Aseprite 缩网格重绘；`--engine moss` / `--engine sd` 可切备选引擎）；**单张参考图生成带 PBR 贴图的 3D 模型走本地混元 3D 2.1**（见第 6 节）。

## 来源与环境

| 项 | 值 |
|----|----|
| 外部软件 | ComfyUI Windows 便携版 `D:\Program\ComfyUI_windows_portable` |
| 版本 | ComfyUI `0.49.0`（Python 3.12.10，PyTorch 2.7.1+cu126） |
| 监听地址 | `127.0.0.1:8188`（HTTP + WebSocket 同端口） |
| 启动命令 | 双击 `run_nvidia_gpu.bat`（等价于 `python_embeded\python.exe -s ComfyUI\main.py --windows-standalone-build`）；无 N 卡用 `run_cpu.bat` |
| 仓库根 MCP 配置 | [`.mcp.json`](../../../.mcp.json)（注册 `comfyui` MCP） |
| 本目录依赖 | 无（只用 Node ≥ 22 内置 `fetch` / `fs` / `crypto` / `FormData`），不需要 `npm install` |

### 本机模型文件

MOSS 生图（默认引擎）：

| 角色 | 文件 | 加载节点 |
|------|------|----------|
| diffusion model | `models/diffusion_models/moss_image_sft_int8_convrot.safetensors` | `UNETLoader` |
| 文本编码器 | `models/text_encoders/qwen3.5_9b_w4a8_gptq.safetensors` | `CLIPLoader`，`type: moss_image` |
| VAE | `models/vae/flux2-vae_small.safetensors` | `VAELoader` |

Qwen 抠图（Qwen-Image 2.1）：

| 角色 | 文件 | 加载节点 |
|------|------|----------|
| diffusion model | `models/diffusion_models/qwen_image_2.1_int8_convrot.safetensors` | `UNETLoader` |
| 文本编码器 | `models/text_encoders/qwen3vl_8b_int8_convrot.safetensors` | `CLIPLoader`，`type: qwen_image` |
| VAE | `models/vae/qwen_image_2.1_vae_bf16.safetensors` | `VAELoader`（解码输出 RGBA） |

SD checkpoint 生图（`--engine sd`）可用模型（`models/checkpoints/`，也可用 `/models/checkpoints` 或 MCP `comfyui_list_models` 实时查询）：

| checkpoint 文件名 | 说明 |
|--------------------|------|
| `pixelArtDiffusionXL_spriteShaper.safetensors` | 像素风 / sprite 向 SDXL 模型（像素预设可用 `--engine sd` 选作备选） |
| `revAnimated_v2Rebirth.safetensors` | 动漫插画风 SD1.5（sd 引擎默认） |
| `sd_turbo.safetensors` | SD Turbo 快速出图 |
| `v1-5-pruned-emaonly-fp16.safetensors` | SD1.5 基础模型（fp16） |
| `v1-5-pruned-emaonly.safetensors` | SD1.5 基础模型 |

> 另有 `models/loras/moss_image_edit_lora_rank_64_bf16.safetensors`（MOSS 编辑 LoRA）与 `nodes_moss_image.py` 的 MOSS 编辑节点，当前 CLI 未接入，需要时可用 `/prompt` 自拼工作流。

混元 3D 2.1（`gen_model.mjs`）：

| 角色 | 文件 / 目录 | 加载节点 |
|------|-------------|----------|
| 白模 checkpoint（约 7.0 GB） | `models/checkpoints/hunyuan_3d_v2.1.safetensors` | 原生 `ImageOnlyCheckpointLoader` |
| PBR 贴图管线模型（约 6.5 GB） | `models/Hunyuan3D-2.1/hunyuan3d-paintpbr-v2-1/`（HuggingFace `tencent/Hunyuan3D-2.1` 的 paintpbr-v2-1 权重） | 自定义节点 `ComfyUI-Hunyuan3d-2-1` 的 `Hy3DMultiViewsGenerator` 等 |
| 自定义节点 | `custom_nodes/ComfyUI-Hunyuan3d-2-1/`（[Tencent-Hunyuan/Hunyuan3D-2.1](https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1) 的 ComfyUI 封装，`nodes.py` 提供 `Hy3D21*` 节点） | `Hy3D21LoadMesh` / `Hy3D21MeshUVWrap` / `Hy3D21CameraConfig` / `Hy3D21LoadImageWithTransparency` / `Hy3DMultiViewsGenerator` / `Hy3DBakeMultiViews` / `Hy3DInPaint` |

## 1. MOSS 生图（默认）

```powershell
# 1. 确保本地 ComfyUI 已启动（run_nvidia_gpu.bat），以下命令在仓库根执行

# 2. MOSS 文生图（不写 --engine 默认就是 moss，默认 1024x1024 / cfg 2.5 / er_sde / simple / 25 步）
node Tools/Cli/ComfyUI/gen_image.mjs --prompt "pixel art fantasy sword icon, steel blade, gold hilt, clean composition" `
  --width 768 --height 768 --seed 42 `
  --out GamePrograms/<工程>/assets/generated/sword.png

# 3. 也可从提示词文件读取，或切到 SD checkpoint 引擎
node Tools/Cli/ComfyUI/gen_image.mjs --prompt-file prompt.txt --out GamePrograms/<工程>/assets/generated/hero.png
node Tools/Cli/ComfyUI/gen_image.mjs --engine sd --model revAnimated_v2Rebirth.safetensors `
  --width 512 --height 768 --out GamePrograms/<工程>/assets/generated/hero-sd.png
```

MOSS 工作流（API 格式，节点 1~9）：
`UNETLoader(1, moss_image_sft_int8_convrot)` + `CLIPLoader(2, qwen3.5_9b_w4a8_gptq, type=moss_image)` + `VAELoader(3, flux2-vae_small)`
→ 双 `CLIPTextEncode(4/5)` + `EmptyFlux2LatentImage(6)` → `KSampler(7)` → `VAEDecode(8)` → `PreviewImage(9)`。

- 默认采样：`steps=25`、`cfg=2.5`、`sampler_name=er_sde`、`scheduler=simple`、`denoise=1.0`；尺寸需为 **16 的倍数**（默认 `1024`×`1024`）。
- 已在 `GamePrograms/yujian-arena/public/art/` 生成过立绘 / 图标 / 主视觉等 13 张素材（参数与种子记录在该工程 `docs/ASSETS.md`）。

## 2. Qwen 抠图（透明底）

```powershell
# 在仓库根执行：上传源图 → Qwen-Image 2.1 图生图去背景 → 输出 RGBA 透明底 PNG
node Tools/Cli/ComfyUI/gen_cutout.mjs `
  --input GamePrograms/<工程>/assets/generated/hero.png `
  --out GamePrograms/<工程>/assets/generated/hero-cutout.png

# 自定义编辑指令 / 分辨率（resolution 需 32 的倍数，0 保持原尺寸取整）
node Tools/Cli/ComfyUI/gen_cutout.mjs --input src.png --out dst.png `
  --prompt "Remove the background completely, keep only the main subject with original details, transparent background." `
  --resolution 1024 --seed 42
```

Qwen 抠图工作流（API 格式，节点 1~9）：
`UNETLoader(1, qwen_image_2.1_int8_convrot)` + `CLIPLoader(2, qwen3vl_8b_int8_convrot, type=qwen_image)` + `VAELoader(3, qwen_image_2.1_vae_bf16)`
→ `LoadImage(4)` → `TextEncodeQwenImage21(5，参考图 image_1，输出 positive / negative / latent)`
→ `QwenImage21Cache(6)` → `KSampler(7)` → `VAEDecode(8)` → `PreviewImage(9)`。

- 默认采样：`steps=25`、`cfg=1.0`、`sampler_name=euler`、`scheduler=simple`、`denoise=1.0`、`resolution=1024`（工具会自动把源图通过 `POST /upload/image` 复制到 `ComfyUI/input`）。
- 输出为 RGBA PNG，背景为 alpha 透明；尺寸跟随 `resolution` 与源图宽高比（按 32 取整）。
- 注意：Qwen 抠图是**生成式重绘**而不是像素级精确蒙版，主体细节 / 轮廓可能被轻微重画；需要尽量保真时在 `--prompt` 里强调保持主体形状、颜色与细节不变。

> Qwen-Image 2.1 也支持**纯文生图**：`gen_image.mjs --engine qwen`（`TextEncodeQwenImage21` 不接参考图，默认 `1024×1024 / cfg 2.5 / euler / simple`，仅支持方图：宽高相等且为 32 的倍数）。像素底图的默认引擎就是它（见第 4 节）。

## 3. 三视图参考图（低多边形素材）

给 [Dust3D](../Dust3D/README.md) 做低模用的三视图参考图（正面 / 侧面 / 背面）走 MOSS 文生图。推荐用 `--preset turnaround`：内置正交三视角模板（**正面朝前、侧面朝右、背面并排、同比例、头脚对齐、无透视、浅灰底、无文字标注**），`--prompt` 只写对象描述；未显式指定尺寸时默认 `1024×576`（宽幅横排三视图），并自动在同目录写 `<输出名>.prompt.txt` 记录提示词 / 种子 / 模型 / 尺寸。

```powershell
# 在仓库根执行：--prompt 只写对象描述即可
node Tools/Cli/ComfyUI/gen_image.mjs --preset turnaround `
  --prompt "chunky stone golem with mossy shoulders, low poly game monster" `
  --seed 42 `
  --out GamePrograms/<工程>/assets/generated/models/monster-turnaround.png
```

要点：

- 引擎用 `--engine moss`（默认）；尺寸取 **16 的倍数**，宽幅默认 `1024×576`（更大可用 `1280×720`，同样是 16 的倍数）；`--seed` 固定便于同对象重出。
- **一致性筛选**：同一 prompt 换 2~4 个 seed 各出一张，选三视图比例 / 朝向最一致的一张；也可在对象描述里强调「同一角色、一致服装与配色」。
- 背景优先直接生成**纯色浅灰 / 白底**，不要用 Qwen 抠图整理参考图（Qwen 是生成式重绘，会改轮廓细节）。
- 需要 Dust3D 独立 Front / Side 参考图时，用 Dust3D 桌面版自带的 Turnaround 裁图对话框从三视图裁出（见 [Dust3D README](../Dust3D/README.md) 第 3 节），或另行裁切为 `monster-front.png` / `monster-side.png`，与三视图同放 `<工程>/assets/generated/models/`。
- **生成记录可复现**：preset 模式会写出 `monster-turnaround.prompt.txt`；把其中的提示词 / 种子 / 模型与日期记进目标工程的 `docs/ASSETS.md`（若该工程有此文件），不要只留在工具目录。
- 产物归属：三视图属于目标游戏工程的素材中间产物，必须写到 `<工程>/assets/generated/models/`，不要留在工具目录；建模与导出见 [Dust3D README](../Dust3D/README.md)。

## 4. 像素 sprite 底图（AI 生成 → Aseprite 重绘）

项目约定的像素规格：**16×16 小件（道具 / 图标 / 小怪 / 图块）+ 32/48 角色**。主路线是先用 **Qwen-Image 2.1 纯文生图**（`--engine qwen`，默认，1024×1024）生成像素风底图，再由 Aseprite 缩到目标网格、限色并逐像素重绘——底图**不是**成品像素素材。`--engine moss` 或 `--engine sd` 可切换备选引擎。

```powershell
# 16×16 小件底图（默认 Qwen 2.1 文生图，1024x1024）
node Tools/Cli/ComfyUI/gen_image.mjs --preset pixel-item `
  --prompt "wooden treasure chest with gold trim" `
  --seed 42 `
  --out GamePrograms/<工程>/assets/pixel/ref/chest-raw.png

# 32/48 角色底图（做 48x48 角色时在 --prompt 里补 "48x48 sprite"）
node Tools/Cli/ComfyUI/gen_image.mjs --preset pixel-character `
  --prompt "masked ronin swordsman facing forward, 48x48 sprite" `
  --seed 7 `
  --out GamePrograms/<工程>/assets/pixel/ref/ronin-raw.png

# 备选引擎：--engine moss（MOSS，1024x1024）或 --engine sd（pixelArtDiffusionXL_spriteShaper，512x512）
node Tools/Cli/ComfyUI/gen_image.mjs --preset pixel-character --engine sd `
  --prompt "masked ronin swordsman facing forward" `
  --seed 7 `
  --out GamePrograms/<工程>/assets/pixel/ref/ronin-sd-raw.png
```

要点：

- 预设默认引擎 `qwen`（Qwen-Image 2.1 纯文生图，`1024×1024` / cfg 2.5 / euler / simple，方图），并自动拼接像素化提示词与反像素化负向词（anti-aliasing / smooth gradients / 3d render / multiple objects 等）；`--prompt` 只写对象描述。
- 三模型对比实测（同提示词同 seed）：**Qwen 2.1 文生图像素底图最佳——颜色数最少（1.5–2.5 万）、像素块最规整、轮廓最干净，Q 版粗描边角色最贴 32/48 sprite**（缺点：图面留白偏大，需先裁剪）；MOSS（~3–5 万色）小件也干净但角色偏写实精细、密度高；SD `pixelArtDiffusionXL_spriteShaper`（512×512，~4–7 万色）更 Q 版大色块但配色容易跑偏、背景偏灰，仅作备选。
- 生成的图是**伪像素**（Qwen 1.5–2.5 万色、其他 3–7 万色，白底不透明、边缘少量半透明）；直接进游戏会发糊、体积大。
- 后处理在 Aseprite 完成（MCP 工具流程见 [Tools/README.md](../../README.md) 的「像素素材工作流」）：`import_image_as_layer` 导入 → `resize_canvas` 缩到 16×16 或 32×32/48×48 → `set_palette` + `quantize_to_palette` 限到项目 16~32 色 → `erase_color` 去白底 / 补透明底 → `draw_pixels` / `draw_line` / `fill_area` 重绘轮廓与明暗（可配合 `outline_cel` 加 1px 描边）→ 导出 PNG / spritesheet + JSON。
- 同一对象换 2~4 个 seed 各出一张挑最好的；`--preset` 自动写 `<输出名>.prompt.txt`（提示词 / 负向词 / 种子 / 模型 / 采样），把参数与日期记进目标工程 `docs/ASSETS.md`。
- **不要用 Qwen 抠图处理像素素材**（实测：MOSS 像素底图经 Qwen 2.1 抠图 / 像素化重绘后可见颜色数仍有 2.6–11.7 万，alpha 中 12%–75% 为半透明过渡而非硬边透明，自定义「严格像素网格」指令也无明显降色，角色图还会带出网格线）；透明底在 Aseprite 里用色键删除或重绘。
- 成品落盘：参考底图 `<工程>/assets/pixel/ref/`；`.aseprite` 源文件 `<工程>/assets/pixel/src/`；游戏读取的 1x PNG / 图集 `<工程>/public/assets/pixel/`；用 `node Tools/Cli/PixelSearch/pixel_check.mjs --input <png> --size 16 --max-colors 32 --require-transparent [--sheet <json>] --frame-size 32` 体检。

## 5. 贴图参考图（地表 / 场景表面）

通用地表 / 墙面 / 场景物件贴图走 MOSS 文生图参考：`--preset tile-texture`（无缝地表或材质贴图，1024×1024，俯视正交 / 均匀漫射光 / 无阴影 / 无物件 / 无文字 / 无边框 / 无网格）与 `--preset prop-texture`（俯视场景物件或建筑表面，1024×1024，单个居中设计 / 均匀光 / 无透视，例如圆形石台、地毯、法阵）。`--prompt` 只写材质或物件描述与风格关键词，自动在同目录写 `<输出名>.prompt.txt`。

```powershell
# 在仓库根执行
# 1. 无缝地表 / 材质参考（如草地 + 裸土 + 碎石）
node Tools/Cli/ComfyUI/gen_image.mjs --preset tile-texture `
  --prompt "dark mossy grass ground, damp earth patches, sparse grass tufts, small flat grey pebbles, thin cracks, muted nighttime valley palette" `
  --seed 42 `
  --out GamePrograms/<工程>/assets/generated/textures/ground-ref.png

# 2. 俯视场景表面参考（如营地圆形石台）
node Tools/Cli/ComfyUI/gen_image.mjs --preset prop-texture `
  --prompt "circular dark slate stone platform disc, concentric ring joints, radial flagstone seams, faint moss at the outer rim, muted nighttime valley palette" `
  --seed 77 `
  --out GamePrograms/<工程>/assets/generated/textures/platform-ref.png
```

要点：

- 参考图只用于确定构图、元素密度与配色方向；运行时贴图优先在目标工程内用固定种子噪声 + Canvas 2D / WebGL 复刻（颜色贴图 + 高度 / 法线贴图共用特征位置，九宫格回卷保证无缝），或手绘平铺图后检查四边衔接；不把 AI 参考图直接当平铺贴图（通常不无缝且带透视 / 阴影）。
- 同一 prompt 换 2~4 个 seed 挑构图最清晰的一张；参考图与 `.prompt.txt` 写到目标工程的 `<工程>/assets/generated/textures/`（或工程既有目录约定），参数 / 种子按工程记进 `docs/ASSETS.md`。
- 跨工程完整流程见 [Tools/README.md](../../README.md)「地表与场景贴图工作流」；参考实现：`xiuxian-world` 的 `src/render/groundTexture.ts`。

## 6. 本地混元 3D 2.1 模型（参考图 → 白模 → PBR 贴图）

单张参考图生成带贴图的 3D 模型：**ComfyUI MOSS 生成单主体正面全身参考图 → 本地混元 3D 2.1 生成几何白模 GLB → 自定义节点多视图 PBR 贴图（albedo + metallic-roughness）→ `glb_check.mjs` 体检（可选 Blender 减面 / 重拓扑）→ 落目标工程并存档**。全程走本机 `127.0.0.1:8188` HTTP API，`gen_model.mjs` 已封装两段工作流；本机 RTX 4070 Ti SUPER 16GB 已验证。

```powershell
# 在仓库根执行；先启动 ComfyUI（run_nvidia_gpu.bat）
# 1. 参考图：MOSS 单主体正面全身图（--preset front-view 1024x1024；--prompt 只写对象描述）
node Tools/Cli/ComfyUI/gen_image.mjs --preset front-view `
  --prompt "chibi cartoon xianxia sword cultivator boy, huge head small body, amber eyes, dark brown topknot with jade hairpin and teal ribbon, white cross-collar inner robe, jade-green and teal short outer robe, teal sash with jade pendant, brown boots, tiny gourd and short sword on his back, cheerful smile" `
  --seed 42 `
  --out GamePrograms/<工程>/assets/generated/models/hero-front.png

# 2. 混元 3D 2.1：参考图 → 白模 → 多视图 PBR 贴图 GLB（默认带贴图；约数分钟）
node Tools/Cli/ComfyUI/gen_model.mjs `
  --input GamePrograms/<工程>/assets/generated/models/hero-front.png `
  --out GamePrograms/<工程>/public/models/hero.glb `
  --seed 42

# 只要白模（不跑 PBR 贴图）：
node Tools/Cli/ComfyUI/gen_model.mjs --no-paint --input <参考图.png> --out <白模.glb>

# 3. 体检（三角面 / 贴图 / 包围盒）；按游戏预算决定是否先减面
node Tools/Cli/Dust3D/glb_check.mjs `
  --input GamePrograms/<工程>/public/models/hero.glb --max-tris 40000
```

两段工作流（`comfy_client.mjs` 的 `buildHunyuan3DGeometryPrompt` / `buildHunyuan3DPaintPrompt`）：

1. **白模（原生节点，节点 1~10）**：`ImageOnlyCheckpointLoader(1, hunyuan_3d_v2.1.safetensors)` + `LoadImage(2)` → `CLIPVisionEncode(3)` → `Hunyuan3Dv2Conditioning(4)` + `EmptyLatentHunyuan3Dv2(5, resolution 4096)` + `ModelSamplingAuraFlow(6, shift 1.0 / flow)` → `KSampler(7, 30 步 / cfg 5.0 / euler / normal)` → `VAEDecodeHunyuan3D(8, num_chunks 8000 / octree_resolution 256)` → `VoxelToMesh(9, surface net / threshold 0.6)` → `SaveGLB(10, filename_prefix 3d/ComfyUI)`；产物在 `ComfyUI/output/3d/ComfyUI_*.glb`（实测约 7.3 MB）。
2. **PBR 贴图（自定义节点，节点 1~7）**：`Hy3D21LoadMesh(1, glb_path=上一步 GLB 的本机绝对路径)` → `Hy3D21MeshUVWrap(2)` + `Hy3D21CameraConfig(3, 方位 0/90/180/270/0/180、俯仰 0/0/0/0/90/-90、权重 1/0.5/1/0.5/1/1、ortho_scale 1.1)` + `Hy3D21LoadImageWithTransparency(4, 同一参考图)` → `Hy3DMultiViewsGenerator(5, view_size 768 / steps 10 / guidance_scale 3.0 / texture_size 1024 / unwrap_mesh false)` → `Hy3DBakeMultiViews(6)` → `Hy3DInPaint(7, output_mesh_name)`；带 albedo + metallic-roughness 贴图的 GLB 写到 `ComfyUI/output/<output_mesh_name>.glb`（实测约 13.9 MB、410,916 三角面）。`Hy3DInPaint` 不返回 UI 图片，CLI 在任务完成后按固定文件名从 `/view` 下载。

要点与限制：

- **参考图**：必须用**单主体、单视角的正面全身图**（纯色 / 浅灰底、完整轮廓、居中留边），推荐 `--preset front-view`（MOSS `1024×1024` 方图）并换 2~4 个 seed 挑构图最清晰的一张。三个实测坑：① **不要直接喂并排的三视图 / 多角色图**：2026-12-19 实测 1024×576 的 `--preset turnaround` 三视图被混元 3D 2.1 识别成三个并排对象，产出三个连在一起的模型（包围盒 X 宽 1.97 ≈ 三倍身高 1.88）；② **参考图须接近 1:1 方图且背景连续**：把三视图裁成 380×576 竖图输入时，模型按方形中心裁剪，头顶发髻与脚部靴子被裁掉；把裁片贴到不同灰度的新画布上留下的竖直色差边界也会被重建成角色身后的一块竖板。已有三视图时可抠出角色放到统一的纯灰方图再用（如 `xiuxian-world` 早期尝试），更推荐直接用 `--preset front-view` 出方图。③ **背景尽量用均匀纯色**：同一张接近纯灰的方图在默认体素 256 下仍可能把灰色背景重建为整块背景板（实测 727,160 面、约 22 分钟），降到 `--octree-resolution 192` 后干净无背景板（147,790 面）；遇到背景板先降低体素分辨率或换更纯的底色。复杂细小部件（手指 / 飘带 / 文字）容易粘连或丢失；生成后先 `glb_check.mjs` 看面数 / 包围盒（单模型 X 宽应接近身高的一半左右，而不是身高的 1.5 倍以上），再进 Blender 或游戏目视检查。不宜用 Qwen 抠图重绘后当参考图（生成式重绘会改造型）。
- **显存与耗时**：16GB 显存上白模与 PBR 贴图切换前 CLI 会 `POST /free` 释放模型；实测白模 30 步 + PBR 贴图需数分钟（远超文生图），`--timeout` 默认 1800 秒；生成期间不要同时提交其它 ComfyUI 任务（排队会拉长总耗时）。PBR 阶段 `Hy3D21MeshUVWrap` 用 xatlas 做 UV 展开：离线实测 410,916 面白模约 85 秒、713,620 面约 1010 秒（约 17 分钟），展开期间占满多核 CPU、ComfyUI 事件循环被阻塞，`/history` 完全无响应。CLI 把「请求超时」视为服务正忙、继续等到 `--timeout` 总超时（713k 面这类重模型建议显式加 `--timeout 2400` 留足余量）；「连接被拒绝 / 进程退出」只容忍 3 次即报错。白模三角面越多，PBR 阶段越慢；如果不想等十几分钟，可加 `--octree-resolution 192`（或 `160`）让白模降到约 30~40 万面、UV 展开缩短到 1 分钟左右（造型细节略降）。
- **只走本机路径**：PBR 阶段的 `Hy3D21LoadMesh` 需要白模 GLB 的本机绝对路径，工具从 `--comfy-dir`（默认 `COMFYUI_DIR` 或 `D:/Program/ComfyUI_windows_portable/ComfyUI`）拼出 `<comfyDir>/output/<subfolder>/<filename>`；ComfyUI 不在本机默认路径时务必传 `--comfy-dir`。自定义节点 `Hy3D21MeshGenerator` 所需的 `hunyuan3d-dit-v2-1-fp16.ckpt` / VAE ckpt 未安装，当前白模路线是原生 `hunyuan_3d_v2.1.safetensors`。
- **减面 / 重拓扑（可选后期）**：PBR 产物约 41 万三角面，直接进游戏偏重；`--no-paint` 白模约 7.3 MB、无贴图，`glb_check.mjs` 会提示「存在材质但没有图片贴图」，属预期。本机已验证路线：Blender `Decimate(COLLAPSE)` 保留 UV + PBR 贴图降到 40k / 20k 三角面；或 QRemeshify 全四边面重拓扑（约 22k quads，导出约 44k tris）后用 Smart UV 重新展开并从高模烘焙 1024×1024 BaseColor / Roughness / Normal（参考结果在本机 `D:\Program\ComfyUI_windows_portable\hy3d_output\retopo\`，未入仓库）。减面后重新跑 `glb_check.mjs --max-tris`，确认贴图 / 材质仍然内嵌。
- **产物归属**：参考图与 `.prompt.txt` → `<工程>/assets/generated/models/`；带贴图 GLB → `<工程>/public/models/`（游戏运行期读取）；生成参数（种子 / 步数 / 视图 / 贴图尺寸 / 日期）与是否减面记录进工程 `docs/ASSETS.md`。`ComfyUI/output/` 与 `hy3d_output/` 中的中间白模 / 测试模型只是本机缓存，不随工程发布，可定期清理。
- **许可**：混元 3D 2.1 权重（`tencent/Hunyuan3D-2.1`）与 `ComfyUI-Hunyuan3d-2-1` 节点各有许可，商用 / 发布前请确认模型 license；AI 生成模型发布前人工过目。
- 跨工程链路见 [Tools/README.md](../../README.md)「本地混元 3D 2.1 模型工作流」。

## 命令行参数

### `gen_image.mjs`

| 参数 | 说明 |
|------|------|
| `--prompt` / `-p` | 正向提示词（与 `--prompt-file` 二选一，后者优先） |
| `--prompt-file` | 从 UTF-8 文本文件读取正向提示词 |
| `--preset` | 可选提示词预设，自动追加在 `--prompt` 前并写 `<输出名>.prompt.txt`：`turnaround` = 低模三视图（MOSS，`1024×576`）；`front-view` = 单主体正面全身参考图（MOSS，`1024×1024`，给混元 3D 2.1 用）；`tile-texture` = 无缝地表 / 材质贴图参考（MOSS，`1024×1024`）；`prop-texture` = 俯视场景物件 / 表面贴图参考（MOSS，`1024×1024`）；`pixel-item` = 16×16 像素小件底图（Qwen 2.1 文生图，`1024×1024`）；`pixel-character` = 32/48 像素角色底图（Qwen 2.1 文生图，`1024×1024`）；像素预设可用 `--engine moss` / `--engine sd` 覆盖引擎 |
| `--out` | **必填**。输出图片文件路径（PNG），父目录自动创建 |
| `--engine` | `moss`（默认）/ `sd` / `qwen`（Qwen-Image 2.1 纯文生图，方图） |
| `--model` / `-m` | 仅 sd 引擎：checkpoint 文件名，默认 `revAnimated_v2Rebirth.safetensors` |
| `--unet` / `--clip` / `--vae` | 可选：覆盖 moss / sd / qwen 引擎使用的 diffusion model / 文本编码器 / VAE 文件名 |
| `--negative-prompt` / `-n` | 负向提示词，缺省按引擎使用默认负面词 |
| `--width` / `-W`、`--height` / `-H` | 尺寸：moss 默认 `1024`×`1024`（16 的倍数）；sd 默认 `512`×`768`（8 的倍数）；qwen 默认 `1024`×`1024`（仅方图，宽必须等于高且为 32 的倍数、≤4096） |
| `--seed` / `-s` | 随机种子，默认 `42`；`-1` 表示随机 |
| `--steps` | 采样步数，默认 `25` |
| `--cfg` | CFG：moss 默认 `2.5` / sd 默认 `7` / qwen 默认 `2.5` |
| `--sampler` / `--scheduler` | 采样器与调度器：moss 默认 `er_sde` / `simple`，sd 默认 `euler` / `normal`，qwen 默认 `euler` / `simple` |
| `--server` | ComfyUI 地址，默认 `127.0.0.1:8188` |
| `--timeout` | 等待上限（秒），默认 `600` |

### `gen_cutout.mjs`

| 参数 | 说明 |
|------|------|
| `--input` / `-i` | **必填**。待抠图的源图片路径（PNG / JPG 等） |
| `--out` / `-o` | **必填**。输出透明底 PNG 路径 |
| `--prompt` / `-p`、`--prompt-file` | 编辑指令；缺省为去背景 + 透明底 + 保持主体不变的提示词 |
| `--negative-prompt` / `-n` | 负向提示词，默认空 |
| `--resolution` | 参考图工作分辨率（32 的倍数），默认 `1024`；`0` 表示保持原尺寸取整 |
| `--seed` / `-s` | 随机种子，默认 `42`；`-1` 表示随机 |
| `--steps` | 采样步数，默认 `25` |
| `--cfg` | CFG，默认 `1.0` |
| `--sampler` / `--scheduler` | 默认 `euler` / `simple` |
| `--unet` / `--clip` / `--vae` | 可选：覆盖 Qwen-Image 模型文件名 |
| `--server` | ComfyUI 地址，默认 `127.0.0.1:8188` |
| `--timeout` | 等待上限（秒），默认 `600` |

### `gen_model.mjs`

| 参数 | 说明 |
|------|------|
| `--input` / `-i` | **必填**。3D 参考图路径（单主体正面全身图，建议 MOSS `--preset front-view`；不要用并排三视图） |
| `--out` / `-o` | **必填**。输出 GLB 路径（默认带 PBR 贴图；写到目标工程内） |
| `--model` / `-m` | 白模 checkpoint，默认 `hunyuan_3d_v2.1.safetensors` |
| `--resolution` | 白模隐空间分辨率，默认 `4096` |
| `--octree-resolution` | 白模体素网格分辨率，默认 `256`；降到 `160`~`192` 可显著减少三角面数与 PBR 的 UV 展开耗时（约 1~3 分钟，造型细节略降） |
| `--steps` | 白模采样步数，默认 `30` |
| `--cfg` | 白模 CFG，默认 `5.0` |
| `--sampler` / `--scheduler` | 白模采样器 / 调度器，默认 `euler` / `normal` |
| `--seed` / `-s` | 随机种子，默认 `42`；`-1` 表示随机 |
| `--no-paint` | 只生成白模并保存，跳过 PBR 多视图贴图 |
| `--paint-steps` | PBR 多视图生成步数，默认 `10` |
| `--paint-guidance` | PBR 多视图 guidance scale，默认 `3.0` |
| `--view-size` | 多视图渲染边长，默认 `768` |
| `--texture-size` | PBR 贴图边长，默认 `1024` |
| `--unwrap-mesh` | 自动展开 UV（`unwrap_mesh=true`，默认关闭） |
| `--comfy-dir` | 本机 ComfyUI 目录（PBR 阶段拼出白模绝对路径），默认 `COMFYUI_DIR` 或 `D:/Program/ComfyUI_windows_portable/ComfyUI` |
| `--server` | ComfyUI 地址，默认 `127.0.0.1:8188` |
| `--timeout` | 单阶段等待上限（秒），默认 `1800` |

三个脚本均在参数错误 / 调用失败时退出码 1；可在 `Tools/Cli/ComfyUI` 下运行 `npm run typecheck` 自检脚本语法。

## MCP 服务

仓库根 [`.mcp.json`](../../../.mcp.json) 已注册 `comfyui` MCP（stdio，无需先 `npm install`）：

```json
{
  "mcpServers": {
    "comfyui": {
      "type": "stdio",
      "command": "node",
      "args": ["D:\\QuickGameStudio\\Tools\\Cli\\ComfyUI\\comfyui_mcp.mjs"],
      "env": { "COMFYUI_SERVER": "127.0.0.1:8188" }
    }
  }
}
```

也可以手动启动 / 在任意支持 stdio MCP 的客户端里注册：

```powershell
cd Tools/Cli/ComfyUI
npm run mcp          # 等价于 node comfyui_mcp.mjs
```

MCP 工具（8 个）：

| 工具 | 作用 | 主要参数 |
|------|------|----------|
| `comfyui_status` | ComfyUI 版本 / 显存 / 设备 + 队列计数 | 无 |
| `comfyui_list_models` | 列出某类模型文件名 | `folder`（默认 `checkpoints`） |
| `comfyui_generate_image` | 文生图并保存到指定文件 | `prompt`、`out`（必填）；`engine`（`moss` 默认 / `sd` / `qwen`）、`model`（sd）、`negative_prompt`、`width`、`height`、`seed`、`steps`、`cfg`、`sampler`、`scheduler`、`timeout_seconds` |
| `comfyui_cutout_image` | Qwen 抠图：去背景输出透明底 RGBA PNG | `input`、`out`（必填）；`prompt`、`negative_prompt`、`resolution`、`seed`、`steps`、`cfg`、`sampler`、`scheduler`、`timeout_seconds` |
| `comfyui_generate_model` | 混元 3D 2.1 图生 3D：参考图 → 白模 → PBR 贴图 GLB | `input`、`out`（必填）；`model`、`resolution`、`steps`、`cfg`、`sampler`、`scheduler`、`seed`、`paint`（默认 `true`）、`paint_steps`、`paint_guidance_scale`、`view_size`、`texture_size`、`unwrap_mesh`、`comfy_dir`、`timeout_seconds` |
| `comfyui_queue_status` | 查看运行中与等待中的任务 | 无 |
| `comfyui_node_info` | 读取单个节点输入 / 输出定义 | `node`（如 `KSampler`） |
| `comfyui_interrupt` | 中断当前任务 | 无 |

> 通过 MCP 生成 / 抠图 / 建 3D 模型时，`out` 同样必须显式指向目标游戏工程内的固定子目录（如 `GamePrograms/<工程>/assets/generated/` 或 `public/models/`），不要留在工具目录。

## HTTP API 接口

ComfyUI 服务启动后即可直接用 HTTP 调用；请求体 / 响应均为 JSON（图片上传 / 下载除外）。

| 接口 | 方法 | 说明 |
|------|------|------|
| `/system_stats` | GET | 系统状态：ComfyUI 版本、Python/PyTorch 版本、显存、设备 |
| `/models`、`/models/{folder}` | GET | 模型目录清单 / 某目录下文件名（如 `/models/checkpoints`、`/models/diffusion_models`、`/models/text_encoders`） |
| `/object_info`、`/object_info/{节点类名}` | GET | 节点定义（拼自定义工作流时查参数）；全部节点体积很大，建议指定类名 |
| `/upload/image` | POST | 上传源图到 `ComfyUI/input`（multipart：`image` 文件、`overwrite`=`false`/`true`、`type`=`input`），抠图工作流的 `LoadImage` 使用返回的 `name` |
| `/prompt` | POST | 提交 API 格式工作流，body `{"prompt": {...}, "client_id": "..."}`，返回 `prompt_id` |
| `/history/{prompt_id}` | GET | 查询任务执行结果与输出图片列表（`outputs.<节点>.images[]`） |
| `/view?filename=&subfolder=&type=` | GET | 下载生成图片二进制（`type` 通常为 `output` / `temp`；保留 RGBA 透明通道） |
| `/queue` | GET | 查看 `queue_running` 与 `queue_pending` |
| `/interrupt` | POST | 中断当前正在执行的任务（body `{}`） |
| `/free` | POST | 释放已缓存模型与显存（body `{"unload_models": true, "free_memory": true}`），混元 3D 在两段切换前调用 |
| `/ws?clientId=...` | WebSocket | 实时进度事件（`executing` / `progress` / `executed`），本仓库 CLI 用 `/history` 轮询替代 |

常用 curl 示例（Windows 下用 `curl.exe`）：

```powershell
# 状态与模型
curl.exe http://127.0.0.1:8188/system_stats
curl.exe http://127.0.0.1:8188/models/checkpoints
curl.exe http://127.0.0.1:8188/models/diffusion_models
curl.exe http://127.0.0.1:8188/object_info/KSampler
curl.exe http://127.0.0.1:8188/queue

# 上传待抠图源图（返回 {"name":"xxx.png","subfolder":"","type":"input"}，供 LoadImage 引用）
curl.exe -X POST http://127.0.0.1:8188/upload/image -F "image=@src.png" -F "overwrite=false" -F "type=input"

# 提交工作流（prompt 为 API 格式 JSON）
curl.exe -X POST http://127.0.0.1:8188/prompt -H "Content-Type: application/json" -d @prompt.json

# 查询结果并下载图片（filename 取自 history 的 outputs.*.images[].filename）
curl.exe http://127.0.0.1:8188/history/<prompt_id>
curl.exe "http://127.0.0.1:8188/view?filename=<filename>&subfolder=&type=temp" -o out.png

# 中断当前任务
curl.exe -X POST http://127.0.0.1:8188/interrupt -H "Content-Type: application/json" -d "{}"

# 释放模型 / 显存
curl.exe -X POST http://127.0.0.1:8188/free -H "Content-Type: application/json" -d "{\"unload_models\":true,\"free_memory\":true}"
```

`/prompt` 提交的 API 格式工作流是「节点 ID → 节点对象」的映射；内置工作流的完整构造见 [`comfy_client.mjs`](./comfy_client.mjs) 的 `buildMossPrompt()` / `buildCheckpointPrompt()` / `buildQwenCutoutPrompt()` / `buildQwenT2IPrompt()` / `buildHunyuan3DGeometryPrompt()` / `buildHunyuan3DPaintPrompt()`，查询节点参数用 `/object_info/{节点类名}` 或 MCP `comfyui_node_info`。

## 输入 / 输出

| 项 | 内容 |
|----|------|
| 输入 | 文生图提示词 / 引擎 / 尺寸采样参数，待抠图的源图片，或混元 3D 的参考图 |
| 输出 | `--out` 指定的 PNG（抠图为透明底 RGBA）或 GLB（混元 3D 默认带 PBR 贴图）；控制台 / MCP 返回任务 ID、模型、种子、保存路径 |
| 副作用 | 向 `127.0.0.1:8188` 提交生成任务；抠图 / 3D 参考图会复制到 `ComfyUI/input`；ComfyUI 临时目录产生临时图，混元 3D 白模写到 `ComfyUI/output/3d/`、贴图模型写到 `ComfyUI/output/`；父目录自动创建 |
| 外部软件 | `D:\Program\ComfyUI_windows_portable`（不进 Tools/manifest，外部软件无仓内路径；本目录包装器登记在 `Tools/manifest.json` 的 `ComfyUI` 条目） |

## 限制

- 必须先在 `D:\Program\ComfyUI_windows_portable` 启动 ComfyUI（`run_nvidia_gpu.bat`），网关未启动时所有调用直接报错。
- 像素预设产出的是 1024×1024（或 `--engine sd` 时 512×512）伪像素底图，不能直接当成品像素素材使用；需在 Aseprite 里缩到 16/32/48 网格并限色重绘，用 Qwen 抠图去背景会破坏像素网格。
- 内置 CLI / MCP 支持：MOSS 文生图（默认）、SD checkpoint 文生图（`--engine sd`）、Qwen-Image 2.1 纯文生图（`--engine qwen`，仅方图）、抠图 / 图生图，以及混元 3D 2.1 白模 + PBR 贴图；MOSS 编辑 LoRA、图生图参数微调、`Hy3D21MeshGenerator` 等未接入的工作流需自己拼 API 并通过 `/prompt` 提交。
- 混元 3D 2.1：白模约 7 GB、PBR 管线约 6.5 GB，16GB 显存机器在切换阶段靠 `POST /free` 释放，生成耗时可达数分钟；`--comfy-dir` 必须指向实际 ComfyUI 目录（PBR 阶段按本机绝对路径加载白模）；输出为高面数（实测约 41 万三角面），进游戏前通常需在 Blender / QRemeshify 减面或重拓扑并烘焙贴图（见第 6 节）。
- 首次加载模型较慢：本机 RTX 4070 Ti SUPER 16GB 实测 MOSS 首次约 130 秒（后续 768×768 / 25 步约 40 秒），Qwen-Image 首次约 150 秒（模型已加载时 512×512 / 4 步约 10 秒）；采样步数 / 尺寸增加时耗时线性上升。
- MOSS 尺寸需为 16 的倍数（默认 1024×1024）；SD 尺寸需为 8 的倍数；Qwen 抠图 `resolution` 需为 32 的倍数。
- Qwen 抠图为生成式重绘，不是像素级精确抠像；输出 alpha 常含大量半透明过渡像素（像素素材要求 0/255 硬边，需重做），复杂镂空 / 半透明边缘可能需要调整提示词或手动修补；参考图通过 `TextEncodeQwenImage21` 的 autogrow 输入 `images.image_1` 接入，API 格式必须用这一扁平键。
- 生成的图片 / 3D 模型版权与模型许可由各自模型决定（混元 3D 2.1 权重与 `ComfyUI-Hunyuan3d-2-1` 节点各有许可），商用前请确认 license；`ComfyUI/input` 与 `ComfyUI/output` 会累积上传源图、中间白模与截图，可定期手动清理。
