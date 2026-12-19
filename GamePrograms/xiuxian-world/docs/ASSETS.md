# 3D 美术资产记录

**《问道九州》**（`xiuxian-world`）的低多边形 GLB 资产清单、来源与接入方式。
模型由 Dust3D 规格（`assets/models/specs/*.json`）生成 `.ds3` 源文件并导出 `.glb`；
游戏运行时由 `src/render/models.ts` 载入 `public/models/*.glb`，缺失或载入失败时自动回退到 `src/render/scene.ts` 的程序化几何。

## 工作流

1. 三视图参考：先用本机 ComfyUI MOSS（`--preset turnaround`，1024×576）为 8 个模型生成 `assets/generated/models/<name>-turnaround.png`（参数与完整提示词见同名 `.prompt.txt`，提示词与种子见下表「参考图参数」）。
2. 造型规格：Dust3D 规格（`assets/models/specs/<name>.json`）以三视图为准重做/修订 — 狼王改写为双足巨角狼人、山精改为石木苔藓魔像、灵松改为虬曲云片松、灵岩改为单块绿纹灵石，角色与妖狼的配色、毛簇、服饰细节也按图对齐；完成后用四视图预览 `assets/generated/models/preview-<name>-0.png` 验收。
3. 建模与导出：Dust3D Web（经 `dust3d-web-mcp` MCP 驱动）`build_model` → 检查 lint / seam / 三角面 → `export_file` 导出：
   - 可编辑源文件：`assets/models/<name>.ds3`
   - 运行期模型：`public/models/<name>.glb`（内嵌基础色贴图 / 骨骼 / idle+walk 动画）
4. 体检：`node Tools/Cli/Dust3D/glb_check.mjs --input GamePrograms/xiuxian-world/public/models/<name>.glb --max-tris <预算>`，全部通过后才接入工程。
5. 运行时接入（`src/render/scene.ts` + `src/render/models.ts`）：
   - 玩家 → `cultivator`；NPC 按 `npc.id` 对应 `elder` / `herbalist`
   - 妖物按 `monster.typeId` 对应 `green-wolf` / `mountain-spirit` / `wolf-king`
   - 障碍：`tree` → `spirit-pine`（缩放 `r × 2.8`）；`rock` → `spirit-rock`（缩放 `r × 2.0`）
   - 模型拆分模板只解析一次，运行期用 `SkeletonUtils.clone` 克隆实例并放入按模型名分组的对象池；每个实例独立 `AnimationMixer`，移动时切 `walk`，静止切 `idle`。
   - 所有 GLB 并行异步载入；未就绪或 404 时保持原有程序化几何，载入成功后静态 NPC/障碍一次性升级、动态实体在下一帧检查并切换，程序化人形池仍保留可用。
6. 地面贴图参考：按通用工作流 [Tools/README.md](../../../Tools/README.md)「地表与场景贴图工作流」（ComfyUI `--preset tile-texture` / `prop-texture`）先用 MOSS 生成地面与营地石台的俯视参考效果图（本工程实际产物：`assets/generated/ground/ground-texture-moss.png`、`camp-platform-moss.png`，参数与提示词见同名 `.prompt.txt`）；再在 `src/render/groundTexture.ts` 中用确定性噪声 + Canvas 2D 复刻其构图与配色（配色集中在 `palette.ts`），生成可无缝平铺的运行时贴图，不直接引用参考图片。
7. 三视图对照要点（第二轮修订）：
   - `cultivator`：淡青外袍 + 白色中衣/大袖/交领，青色腰带与玉扣、长玉坠，高髻发簪，长发垂背，背负白鞘青柄长剑。
   - `elder`：金黄宽袍 + 深褐内衬，褐色腰带、玉扣与红流苏，加长白须与脑后白发尾，藤木杖顶双节青玉葫芦、木叉与红穗。
   - `herbalist`：单顶髻绿发带，白交领与白袖口，绿外衣、褐腰带与红褐结，灯笼裤、布靴，竹篓与多簇草药。
   - `green-wolf`：苔绿躯干、米白胸腹与尾尖，青绿多层叶状鬃毛（颈圈、两侧毛簇、背脊、腮毛、腿侧毛簇、尾鬃），琥珀色发光眼。
   - `mountain-spirit`：宽肩壮硕石魔像，灰石肌肉躯干 + 树皮条（臂、背侧）、苔藓（肩、头顶、前臂）、叶裙与头顶/肩/臂嫩芽，翠绿发光眼、重眉骨。
   - `wolf-king`：由四足狼改为双足巨角狼人（Biped 骨架 35 骨），炭灰躯体，深红胸鬃/背披/肩鬃/前臂毛/腰裙/尾鬃与上臂毛簇，弯角、獠牙、红眼、利爪。
   - `spirit-pine`：虬曲主干、侧枝、放射状裸露树根，5 层扁平云片针叶冠，根部两枚发光蓝灵晶。
   - `spirit-rock`：单块高重蓝灰灵岩，正面/两侧翠绿发光灵纹、符文、顶部苔冠与新芽，底部两块小石。

## 模型清单

角色 / 妖物三角面预算 3000，环境道具预算 1500。坐标约定：`+Y up`、`+Z forward`、`+X 角色左侧`，原生最大尺寸约 1（场景内再按 `MODEL_SCALE` 放大）。

| 模型 | 游戏内用途 | 三角面 / 预算 | 顶点 | 包围盒 宽×高×深 | 骨骼 / 动画 | 材质 / 贴图 | GLB 大小 | .ds3 大小 |
|------|-----------|---------------|------|-----------------|-------------|-------------|----------|-----------|
| `cultivator` | 玩家（修士） | 2694 / 3000 | 1379 | 0.569 × 1.087 × 0.319 | 35 骨 / idle、walk | 1 材质 / 1 内嵌贴图 | 932,584 B | 27,216 B |
| `elder` | NPC 清虚长老（持葫芦法杖） | 2576 / 3000 | 1318 | 0.598 × 1.110 × 0.321 | 35 骨 / idle、walk | 1 材质 / 1 内嵌贴图 | 905,376 B | 27,353 B |
| `herbalist` | NPC 采药童子（背药篓） | 2876 / 3000 | 1482 | 0.470 × 0.949 × 0.373 | 35 骨 / idle、walk | 1 材质 / 1 内嵌贴图 | 967,592 B | 28,398 B |
| `green-wolf` | 妖物 青毛妖狼 | 2726 / 3000 | 1403 | 0.374 × 0.947 × 1.720 | 22 骨 / idle、walk | 1 材质 / 1 内嵌贴图 | 810,860 B | 31,817 B |
| `mountain-spirit` | 妖物 山林山精 | 2896 / 3000 | 1514 | 1.175 × 1.131 × 0.370 | 35 骨 / idle、walk | 1 材质 / 1 内嵌贴图 | 918,184 B | 30,121 B |
| `wolf-king` | 妖物 赤目妖狼王（首领） | 2916 / 3000 | 1522 | 0.886 × 1.238 × 0.565 | 35 骨 / idle、walk | 1 材质 / 1 内嵌贴图 | 919,916 B | 31,524 B |
| `spirit-pine` | 障碍 古灵松（树） | 1440 / 1500 | 748 | 1.003 × 1.152 × 0.689 | 无 / 无 | 顶点色基础材质 / 无贴图 | 174,060 B | 19,705 B |
| `spirit-rock` | 障碍 青石灵岩（岩石） | 1492 / 1500 | 766 | 0.742 × 1.080 × 0.644 | 无 / 无 | 顶点色基础材质 / 无贴图 | 180,300 B | 13,790 B |

场景缩放（`src/render/models.ts` 的 `MODEL_SCALE`）：`cultivator` 1.5、`elder` 1.55、`herbalist` 1.3、`green-wolf` 1.3、`mountain-spirit` 1.6、`wolf-king` 1.95；松树 / 岩石按障碍半径计算（见上）。

### 体检结论（`glb_check.mjs`）

- 8 个模型三角面均在预算内，无骨骼/动画/贴图外部依赖警告。
- `spirit-pine` / `spirit-rock` 提示「存在材质但没有图片贴图」——为预期：环境道具只有基础色 + 顶点色，不烘贴图。
- 全部贴图内嵌（GLB 无外部 `.bin` / 图片依赖），可直接由 Vite 作为 `public/` 静态资源托管。
- Dust3D 建模提示：`green-wolf` 有一个非流形边提示、若干接缝夹角提示（低模毛簇重叠所致），不影响导出的 GLB；其余 7 个模型接缝检查均为 0 问题或仅有提示。

## 参考图参数（ComfyUI MOSS，`Tools/Cli/ComfyUI/gen_image.mjs --preset turnaround`）

| 模型 | seed | 正向提示词（追加在 turnaround 预设后） |
|------|------|------------------------------------------|
| `cultivator` | 42 | xianxia cultivator swordsman in pale teal and white layered robe, dark hair in a high bun, jade waist sash, sheathed spirit sword on the back, slender heroic proportions, game character |
| `elder` | 77 | xianxia village elder with a long white beard, golden-yellow outer robe, dark inner robe, wooden spirit staff topped with a jade gourd, kind stern face, game character |
| `herbalist` | 123 | young xianxia herb gatherer boy, green short tunic, woven bamboo herb basket on the back, cloth boots, lively expression, game character |
| `green-wolf` | 314 | low poly green-furred spirit wolf, moss green and teal fur, white fangs and chest fur, glowing amber eyes, four-legged beast, game creature |
| `mountain-spirit` | 271 | low poly mossy mountain spirit golem, bark and gray stone body with green moss patches and sprouting leaves, glowing green eyes, stubby arms and legs, game monster |
| `wolf-king` | 161 | low poly giant red-eyed demon wolf king, dark charcoal and crimson fur, thick mane, two curved horns, glowing red eyes, menacing quadruped boss, game creature |
| `spirit-pine` | 88 | low poly ancient spirit pine tree, twisted brown trunk with exposed roots, three tiers of deep green needle canopy, small glowing blue spirit stones at the roots, environment prop |
| `spirit-rock` | 512 | low poly mossy blue-grey spirit rock boulder, faceted angular stone with pale jade veins and green moss cap, small glowing runes, environment prop |

尺寸 1024×576，MOSS 默认采样（cfg 2.5 / er_sde / simple / 25 步）。模型规格的配色与部件以上表三视图实际画面为准，并用 Dust3D 四视图预览验收（`wolf-king` 的提示词写的是 quadruped，MOSS 产出的是双足巨角狼人；`mountain-spirit` 产出的是魁梧石木魔像，模型均按图重建）。

## 地面与营地石台贴图（ComfyUI MOSS 参考）

运行时的地面与石台贴图均由 `src/render/groundTexture.ts` 程序化生成，不直接使用下列图片；参考图只用于确定构图、元素密度与配色方向。通用生成流程见 [Tools/README.md](../../../Tools/README.md)「地表与场景贴图工作流」与 ComfyUI `--preset tile-texture` / `prop-texture`；本节只记录本工程的参数与产物。

| 参考图 | seed | 用途 | 提示词 |
|--------|------|------|--------|
| `assets/generated/ground/ground-texture-moss.png` | 42 | 无缝草地 / 苔藓 / 裸土 / 草叶 / 碎石参考 | low poly fantasy game terrain texture, seamless tileable top-down view of dark mossy grass ground, deep forest green base, soft moss patches, damp dark earth spots, sparse short grass tufts, small flat grey pebbles, thin cracks, muted nighttime valley palette, matte stylized hand-painted texture, even diffuse lighting, no shadows, no objects, no text, no border, no grid |
| `assets/generated/ground/camp-platform-moss.png` | 77 | 营地圆形石台参考 | low poly fantasy game stone platform top-down texture, circular dark slate stone disc, concentric ring joints, radial flagstone seams, weathered blue-grey stone with subtle speckles and fine cracks, faint moss at the outer rim, muted nighttime valley palette, matte hand-painted style, even diffuse lighting, no shadows, no text, no labels |

尺寸 1024×1024，MOSS 默认采样（cfg 2.5 / er_sde / simple / 25 步）。程序化贴图按参考图对齐的要素：

- 地面：明暗草地底噪 + 苔藓斑块；不规则裸土斑块（核心深褐、边缘暗环）；裸土上的碎石簇与细砾；根部深绿、叶尖黄绿的尖叶草簇；泥地边缘的细裂纹；高度凹凸图与颜色贴图共用同一套特征位置。
- 石台：中心圆盘 + 扇形拼板环 + 外圈窄条三层石环，错缝放射拼缝，石面斑驳与细裂纹，环缝 / 拼缝处零星苔痕，外圈收边。
- 全部特征按九宫格回卷绘制，贴图四边可无缝平铺；颜色 / 种子固定，启动观感一致。

## 混元 3D 2.1 试验：chibi 卡通修仙角色（未接入运行期）

通用流程见 [Tools/README.md](../../../Tools/README.md)「本地混元 3D 2.1 模型工作流」与 [Tools/Cli/ComfyUI/README.md](../../../Tools/Cli/ComfyUI/README.md) 第 6 节；本节只记录本工程这次试验的参数、产物与实测坑。

- **参考图**：
  - `assets/generated/models/chibi-cultivator-turnaround.png`：MOSS `--preset turnaround`，1024×576、seed 42（2026-12-19，参数见同名 `.prompt.txt`），作为过程稿保留；
  - `assets/generated/models/chibi-cultivator-front.png`：MOSS `--preset front-view`，1024×1024 方图、seed 42（2026-12-19，参数与完整提示词见同名 `.prompt.txt`），**最终实际使用的混元参考图**（浅灰纯底、单角色正面全身）。
- **生成命令与参数**：`node Tools/Cli/ComfyUI/gen_model.mjs --input GamePrograms/xiuxian-world/assets/generated/models/chibi-cultivator-front.png --out GamePrograms/xiuxian-world/public/models/chibi-cultivator.glb --seed 42 --octree-resolution 192 --timeout 1200`；白模 `resolution 4096 / 体素 192 / steps 30 / cfg 5.0 / euler / normal`，PBR 多视图 `view 768 / steps 10 / guidance 3.0 / texture 1024`，整条约 5 分钟（2026-12-19 实测）。
- **产物与体检**：`public/models/chibi-cultivator.glb`（9,282,672 字节；147,790 三角面；1 材质 / 2 张内嵌 PBR 贴图；无骨骼 / 动画；包围盒 宽 1.207 × 高 1.925 × 深 0.627），`glb_check.mjs` 报告「✅ 未发现警告」。该模型仅作混元 3D 工作流效果样例，**未接入游戏运行期**（无骨骼动画、面数也超出当前 3000 三角面角色预算，保留在 `public/models/` 供预览 / 后续减面重拓扑）。
- **预览渲染**（Blender 5.2 EEVEE，720×720，位于 `docs/concept/`）：`chibi-cultivator-front.png`、`chibi-cultivator-three-quarter.png`、`chibi-cultivator-side.png`、`chibi-cultivator-back.png`。
- **实测坑**（已同步写入 `Tools/Cli/ComfyUI/README.md`）：
  1. 三视图并排直接喂混元 3D 2.1 会生成三个连在一起的模型（包围盒宽 1.967 ≈ 3 倍身高 1.88，532,444 三角面）——参考图必须用单主体正面图；
  2. 参考图须为 1:1 方图：把三视图裁成 380×576 竖图输入时，模型按方形中心裁剪，头顶发髻与脚部靴子被裁掉；
  3. 把裁片贴到不同灰度的新画布上，竖直色差边界会被重建成角色身后的一块竖板；把三视图直接裁成 380×576 也因非方形被中心裁剪；
  4. 默认体素 256 在这次参考图上还重建出了整块灰色背景板（727,160 三角面、PBR 阶段约 22 分钟）；改用 `--octree-resolution 192` 得到干净的单个 147,790 面模型（约 5 分钟），因此最终采用 192 版。

## 目录与产物归属

| 路径 | 内容 |
|------|------|
| `assets/models/specs/*.json` | Dust3D 建模规格（可复现 `.ds3` / `.glb` 的唯一源） |
| `assets/models/*.ds3` | Dust3D 桌面/Web 文档源文件（可在 Dust3D 中继续编辑） |
| `public/models/*.glb` | 游戏运行期读取的 GLB（Vite 原样复制到 `dist/models/`） |
| `assets/generated/models/preview-<name>-0.png` | Dust3D `build_model` 返回的四视图预览（造型验收记录） |
| `assets/generated/models/<name>-turnaround.png` | ComfyUI MOSS 三视图参考图（附同名 `.prompt.txt` 记录模型 / 尺寸 / 种子 / 提示词） |
| `assets/generated/models/chibi-cultivator-front.png` | 混元 3D 2.1 试验参考图：MOSS `--preset front-view` 方图（附同名 `.prompt.txt`） |
| `public/models/chibi-cultivator.glb` | 混元 3D 2.1 试验模型（未接入运行期；147,790 三角面，带 2 张 PBR 贴图） |
| `docs/concept/chibi-cultivator-*.png` | 试验模型的 Blender 四视角预览渲染（front / three-quarter / side / back） |
| `assets/generated/ground/*-moss.png` | ComfyUI MOSS 地面 / 石台贴图参考效果图（附同名 `.prompt.txt`） |
| `src/render/groundTexture.ts` | 地面与石台程序化颜色 / 凹凸贴图生成器 |
| `src/render/palette.ts` | 地面贴图配色与 `GROUND` 参数（平铺尺寸、凹凸强度、网格透明度） |
| `src/render/models.ts` | GLB 载入、实例克隆、动画与资源释放 |
| `src/render/scene.ts` | 模型映射、对象池调度与程序化几何回退 |

## 许可与来源

- 模型与贴图均由本工程 `assets/models/specs/*.json` 经 Dust3D 生成，属本工程原创产物；未引入第三方模型 / 贴图 / 字体素材。
- 三视图参考图与地面 / 石台参考图由本机 ComfyUI MOSS 模型（`moss_image_sft_int8_convrot.safetensors` + `qwen3.5_9b_w4a8_gptq` + `flux2-vae_small`）生成，仅作建模 / 贴图对齐参考，不随游戏发布。
- Dust3D 与 ComfyUI 为外部工具，不随本工程分发；运行游戏不需要它们，只需 `public/models/*.glb`。
