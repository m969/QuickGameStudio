# 美术资产说明（概念设计 + 3D 模型 + MOSS 2D 美术）

本工程的视觉资产分层：先用 OpenArt 生成三视图设计参考，再用 Sculta 程序化建模成 GLB，
游戏内全部渲染走 `src/render/scene.ts`，模型缺失时自动回退程序化占位几何；
立绘 / 技能与装备图标 / 开始界面主视觉 / 应用图标由本地 **ComfyUI + MOSS-Image** 生成，落在 `public/art/`。

## 1. 概念设计图（OpenArt）

- 模型：`gpt-image-2-6-flare`（GPT Image 2.6 Flare）
- 配置：`quality: low`、`resolutionTier: 1k`、`aspectRatio: 16:9`、`imageCount: 1`、`outputFormat: png`
- 单张 12 credits，共 3 张（36 credits）；输出 1792×1008
- 本地产物（`docs/concept/`）：

| 文件 | 内容 | OpenArt historyId |
|------|------|-------------------|
| `character-3view.png` | Q 版修士正面 / 侧面 / 背面三视图（青玉道袍、发髻金簪、背剑） | `LUTA8D3Ev573RaEKyESp` |
| `props-3view.png` | 飞剑（三视）/ 符箓（正反）/ 镇灵塔 / 石灯 / 石碑 | `pQQ0QWAbVNtzmsgYbLVD` |
| `arena-layout.png` | 浮空仙台场景稿（透视 + 俯视布局：青玉台面、金色八卦纹、云海远山） | `xn8NvIaROH8oBDpcxcIu` |

提示词要点：Q 版大头短身修士、青玉道袍 + 米白内衬 + 金边 + 红腰带、发髻金簪、背剑；
资产页要求飞剑 / 符箓 / 三层镇灵塔 / 石灯 / 石碑并排正交视图；场景页要求透视与俯视布局并排。
全部要求无文字、无水印、纯灰背景。

## 2. Sculta 3D 模型（GLB）

建模方式：Sculta MCP（`eval` 程序化实体 DSL）逐件建模，`scene: true` 导出多节点 GLB 到 `public/models/`；
用 `mat(name, color, metallic, roughness, emissive)` 给部件命名并上色，材质名会保留到 GLB 供渲染层合并与染色。

| 文件 | 尺寸（建模单位，Z 轴向上） | 材质名 | 用途 / 说明 |
|------|---------------------------|--------|-------------|
| `sword.glb` | 高约 2.55（剑身 1.45 + 剑柄 / 剑穗约 1.1） | `jade`, `jade_core`, `gem`, `gold`, `grip`, `red` | 每名修士身侧漂浮的本命飞剑（由它斩出主攻剑气）；`jade*` / `gem` 按玩家配色染色 |
| `talisman.glb` | 高 0.94、宽 0.5、厚 0.06 | `paper`, `seal` | 符箓飞行物；纸面暖黄微发光、朱砂印记 / 符文凸起 |
| `pagoda.glb` | 高约 5.4、底半径约 1.85 | `stone_light`, `stone_dark`, `gold`, `roof`, `jade_glow` | 中心镇灵塔：三层塔身 + 四角金铃 + 发光窗 / 塔刹宝珠（场景缩放 0.95） |
| `lantern.glb` | 高约 2.6、底宽 1.25 | `stone_light`, `stone_dark`, `roof`, `glow` | 石灯掩体：台基 / 八角柱 / 四面暖光窗 / 青绿攒尖顶（缩放 0.85） |
| `stele.glb` | 高约 2.8、底宽 1.42 | `stone_light`, `stone_dark`, `gold`, `jade_glow` | 石碑掩体：台阶底座 / 碑身 / 云头碑首 / 青玉符文面板（缩放 0.82） |
| `cultivator.glb` | 高约 2.6（含发髻约 2.65） | `robe`, `cream`, `gold`, `dark`, `skin`, `hair`, `red`, `eye`, `jade`, `brown` | Q 版修士：圆角躯干 + 大头 + 面罩眼 + 高发髻金簪 + 广袖 + 米白围裳 + 红腰带 + 玉佩 + 背后剑鞘；`robe` / `jade` 按玩家配色染色，场景缩放 0.82 |

模型预览（Sculta `quad` / `iso` 渲染）保存在 `docs/concept/model-*.png`。

### 渲染层处理

1. `GLTFLoader` 加载后用 `mergeByMaterial` 按材质名合并网格（`position` + `normal` 非索引几何），统一转 `MeshToonMaterial`（4 阶渐变贴图）。
2. 角色 8 套配色：只克隆模板网格并替换 `robe` / `jade` 材质，共享几何体；漂浮本命飞剑同理只染 `jade` / `jade_core` / `gem`。
3. 描边：`addOutlineGroup` 给非发光材质网格加反壳描边子节点（BackSide + 视空间法线外扩）。
4. 掩体有程序化占位（简化塔 / 灯 / 碑），GLB 就绪后再替换；任何加载 / 合并失败都保留占位并 `console.warn`，不黑屏。
5. 剑气不再用兵刃 GLB 做弹体：`createSwordQiGeometry` 生成新月形平面几何，亮核 + 外层加色光晕两层 `InstancedMesh`（容量 96），按开火者配色，新月横向铺开且弧顶对齐飞行方向（两角左右后掠）。
6. 符箓的实例池由合并后的 GLB 模板生成：整体包围盒居中后为每种材质建一个 `InstancedMesh`（容量 96），弹体周围叠加统一脉动光晕。

### 与玩法尺寸的对应

- 芯核碰撞用圆柱：镇灵塔 `r=2.0, h=5.2`；石灯 `r=1.15, h=2.1`；石碑 `r=1.0, h=2.3`（见 `src/kernel/config.ts` 的 `OBSTACLES`）。
- 视觉模型尽量贴合碰撞尺寸（略高于 / 宽于判定属于正常余量）；内核不引用任何模型路径，只认 `kind`。

## 3. MOSS 2D 美术（立绘 / 图标 / 主视觉）

- 生成方式：本地 ComfyUI（`127.0.0.1:8188`，`D:\Program\ComfyUI_windows_portable`）+ **MOSS-Image** 文生图，
  产物经 `public/art/` 随构建复制到 `dist/art/`；生成脚本与工具见仓库 [`Tools/Cli/ComfyUI`](../../../Tools/Cli/ComfyUI/README.md)。
- 工作流（API 格式）：`UNETLoader`（`moss_image_sft_int8_convrot.safetensors`）+ `CLIPLoader`（`qwen3.5_9b_w4a8_gptq.safetensors`，`type: moss_image`）
  + `VAELoader`（`flux2-vae_small.safetensors`）+ 双 `CLIPTextEncode` + `EmptyFlux2LatentImage` + `KSampler` + `VAEDecode` + `PreviewImage`。
- 固定采样参数：`steps: 25`、`cfg: 2.5`、`sampler_name: er_sde`、`scheduler: simple`、`denoise: 1.0`；各图种子见下表。
- 风格约束：国风卡通 / 赛璐璐三阶明暗 + 深蓝粗描边（`bold dark navy outline`）+ 青玉 / 金色主色 + 深蓝背景，禁止文字 / 水印。

| 文件（`public/art/`） | 尺寸 | 用途 / 游戏内接点 | 提示词要点 | seed |
|-----------------------|------|-------------------|------------|------|
| `portrait-hero-qingfeng.png` | 896×1152 | 男修士全身立绘（宣传 / 设计参考） | Q 版青玉道袍修士、金簪发髻、身侧飞剑、青色剑气、浮空青玉仙台与云海 | 20261230 |
| `portrait-hero-liuguang.png` | 896×1152 | 女剑修全身立绘（宣传 / 设计参考） | Q 版白紫道袍剑仙、金簪飘带、三把紫青飞剑、星尘流光、浮空仙台 | 20261231 |
| `splash-yujian-lingxiao.png` | 1024×576 | 开始界面背景主视觉（`#start .start-bg`） | 两队 Q 版剑修在浮空青玉仙台（金色八卦阵）混战，剑气 / 符箓爆炸 / 天雷，云海远山 | 20261232 |
| `app-icon.png` | 512×512 | 浏览器图标 / 应用图标（`index.html`） | 青玉飞剑穿过金色新月环 + 祥云 + 青光，深蓝圆角方块 | 20261233 |
| `icon-weapon-qingfeng.png` | 768×768 | 拂云剑气装备卡片图标 | 青白色新月剑气斩击波 + 祥云 + 青玉金边 | 20261218 |
| `icon-weapon-chongyue.png` | 768×768 | 镇岳剑气装备卡片图标 | 金色山峦形厚重剑气波 + 浮石与符纹，琥珀色光晕 | 20261219 |
| `icon-weapon-liuguang.png` | 768×768 | 流光剑气装备卡片图标 | 三道扇形紫青星光剑气 + 星尘尾迹 | 20261220 |
| `icon-artifact-huyu.png` | 768×768 | 护体玉符装备卡片图标 | 青玉护盾符阵 + 金色符纹 + 半透明青色能量罩 | 20261221 |
| `icon-artifact-xuanjia.png` | 768×768 | 玄龟甲装备卡片图标 | 深青黑六角龟甲盾 + 金色包边与古符纹 | 20261222 |
| `icon-artifact-huichun.png` | 768×768 | 回春葫芦装备卡片图标 | 青玉葫芦 + 红缎带 + 桃花花瓣与暖金色治愈光 | 20261223 |
| `icon-skill-talisman.png` | 768×768 | 旧符箓技能图标（五行灵器实装后兼容保留） | 黄色符纸朱砂符纹 + 金色爆闪火花 | 20261224 |
| `icon-skill-thunder.png` | 768×768 | 天雷诀技能图标（冷却条 / 触屏按钮） | 紫白神雷自墨蓝雷云劈下 + 电弧与金色火花 | 20261225 |
| `icon-skill-dash.png` | 768×768 | 御风冲刺图标（冷却条 / 触屏按钮） | 青白风旋 + 白羽 + 速度轨迹 | 20261226 |

### 2D 美术在界面里的接点

- 装备卡片：`src/render/hud.ts` 的 `buildLoadoutHead()` 给三种剑气与三种防御法器卡片加上图标（`./art/icon-weapon-*.png` / `./art/icon-artifact-*.png`）；五行灵器卡片以五行汉字徽记 + 配色渲染（`SPIRITS[id].element` / `color`）。
- 技能图标：`index.html` 的桌面冷却条 `#ability-bar` 与触屏按钮 `#btn-thunder` / `#btn-dash` 引用 `icon-skill-thunder.png` / `icon-skill-dash.png`；五行灵器槽 `#ab-spirit` / `#btn-spirit` 用动态五行徽记、主动名与配色。`icon-skill-talisman.png` 兼容保留。
- 开始界面：`#start` 内的 `.start-bg` 引用 `splash-yujian-lingxiao.png`，以 `object-fit: cover` + `opacity: 0.5` 铺满背景。
- 站点图标：`index.html` 的 `link[rel=icon]` / `apple-touch-icon` 指向 `app-icon.png`；旧 `public/favicon.svg` 保留。
- 立绘仅作为素材与宣传参考落库，当前未在游戏 HUD 内展示；后续做选人 / 加载界面时直接用 `public/art/portrait-hero-*.png`。

## 4. SuperSplat 高斯泼溅角色（古风短装女修）

- 参考图：`D:/Program/ComfyUI_windows_portable/ComfyUI/output/gufeng_turnaround_shorts_00001_.png`
  （正面 / 侧面 / 背面三视图：白抹胸 + 青纹、墨青短裤、青色腰绳与玉佩、半透明水袖飘带、白短靴、黑长发高髻玉饰）。
- 生成方式：本地 SuperSplat `v3.10.2`（[`Tools/Cli/SuperSplat`](../../../Tools/Cli/SuperSplat/README.md) 的 WebMCP 桥接）调用
  `create_from_generator`，运行程序化 splat-transform 生成器（源码 [`Tools/Cli/SuperSplat/examples/gufeng_character.mjs`](../../../Tools/Cli/SuperSplat/examples/gufeng_character.mjs)）。
  共 **17066 个高斯点**；Y 向上、正面朝 +Z、脚底 `y=0`、总高约 `2.64` 世界单位；固定随机种子 `20261218`。
- 运行时产物（`public/splats/gufeng-girl/`）：

| 文件 | 大小 | 说明 |
|------|------|------|
| `gufeng-girl.ply` | 约 956 KB | 标准 3DGS PLY（14 列：位置 / 尺度 / 旋转 / DC 颜色 / opacity），可在 SuperSplat 继续编辑 |
| `gufeng-girl.spz` | 约 131 KB | Niantic SPZ 压缩格式，适合 Web / 轻量分发 |
| `gufeng-girl.sog` | 约 140 KB | PlayCanvas SOG 自压缩格式（bundled），适合 Web 实时加载 |

- 预览图（`docs/concept/`）：`splat-gufeng-girl-front.png`、`-side.png`、`-back.png`、`-face.png`、`-turnaround.png`
  （由 SuperSplat `render_view` 正交三视图 / 近景渲染输出，背景 `#e9e7e0`）。
- 说明：该角色为程序化高斯泼溅静态模型，无骨骼蒙皮与动画；适合展示 / 过场 / 宣传或作为 3DGS 美术参考，
  实时对战中的可动角色仍用 GLB 网格管线（Sculta / Blender）。

## 5. Dust3D 低模角色（古风短装女修）

- 参考图：`D:/Program/ComfyUI_windows_portable/ComfyUI/output/gufeng_turnaround_shorts_00001_.png`（与第 4 节同一张三视图）。
- 生成方式：本地 Dust3D Web MCP（`dust3d-web-mcp@0.1.2`，通过 Dust3D Web 标签页）`build_model` 编译 JSON spec 建模，
  再用 `get_model({format:"xml"})` 导出 Dust3D snapshot XML，经 Dust3D 桌面版 v1.1.6 批量模式
  （`Tools/Cli/Dust3D/gen_dust3d_asset.mjs`）导出 GLB；spec 源码已入库
  [`Tools/Cli/Dust3D/examples/gufeng_character.json`](../../../Tools/Cli/Dust3D/examples/gufeng_character.json)（56 个部件）。
- 模型规格：**13,570 三角面 / 6,940 顶点 / 82 个独立壳体**（1 个合并身体 + 发饰 / 衣物 / 丝带等 Uncombined 分层壳体）；
  世界尺寸约 `0.3511 × 0.9983 × 0.1651`（x y z，约 1 世界单位高）；Y 向上、正面朝 +Z、脚底在 `y ≈ 0.025`；
  内置烘焙颜色贴图（单材质）。
- 造型还原：墨青长髮高髻 + 金簪与青玉发冠 / 垂带、白色抹胸 + 青色花边与胸纹、墨青短裤 + 浅青滚边、
  青色腰封 / 蝴蝶结与垂带、玉佩 + 玉珠 + 流苏、蕾丝臂环 / 袖口、浅青半透明叠层水袖、白色刺绣短靴 + 青色靴口与前饰。
- 产物：

| 文件 | 大小 | 说明 |
|------|------|------|
| `public/models/gufeng-girl.glb` | 约 1.47 MB | glTF 2.0 二进制，单 mesh + 烘焙贴图；已验证 bbox `0.3511 × 0.9983 × 0.1651`、y `0.0247..1.023` |
| `assets/models/gufeng-girl.ds3` | 约 88 KB | Dust3D 可继续编辑的文档（已修正 canvas origin，可直接用 Dust3D 桌面版打开） |
| `docs/concept/dust3d-gufeng-girl-turnaround.png` | 163 KB | Dust3D Web `render_views` 四视图（front / left / back / three-quarter，1024×1106） |

- 说明：当前为静态低模（未加 Biped rig / 动画）；身体合并检查报 `seams total penalty 2.0`（仅肩部一处被袖子遮住的 fan 接缝）
  与 4 条开放边界边警告，未影响视觉与导出；若需游戏内可动角色可在 Dust3D 中继续绑骨 / 做动画，或交给 Blender 精修后重导出。
  尚未接入 `src/render/scene.ts` 的角色加载（该工程仍使用 Sculta GLB + 程序化占位），可作为新角色素材供后续替换。
