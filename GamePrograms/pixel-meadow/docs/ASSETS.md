# 像素美术素材

本工程使用 **16×16 CC0 像素素材** 替换了初版纯 ASCII 小人 / 金币的美术表现，素材全部来自本地
[`Tools/Cli/PixelSearch`](../../../Tools/Cli/PixelSearch/README.md) 包装的 **Pixel Search（pixel-search-zh）** 图库
（Pixel Art Atlas 1.4M，**CC0 1.0，Angais/pixel-art-atlas-1.4m**，可商用、修改、无需署名；
AI 生成素材商用前建议人工过一眼是否撞现有作品）。

- **出图命令**：在仓库根通过 `node Tools/Cli/PixelSearch/gen_pixel_assets.mjs pick "<ids>" --cols 6 --scale 1` 导出 1x 原图
  （进游戏只用 `--scale 1`，不使用 8x 预览图）；`--scale 8 --bg "#101820"` 另出一张 8x 概览图存
  `assets/pixel/ref/art-pass-overview.png` 供人工核对与文档引用。
- **原始搜索记录**：`wizard mage`、`magic herb flower`、`fireball`、`ice crystal snowflake`、`lightning bolt`、
  `explosion magic burst`、`boulder rock`、`grass ground flowers bush`、`clover flower patch grass`、
  `grass terrain moss ground cover`、`grass patch ground cover meadow`、`crosshair target reticle` 等
  （均为英文直搜，避免中文词表误译；已人工看过 `sheet.png` 后按同描边 / 同色系挑选）。
- **体检**：全部 32 张运行时 PNG 均通过
  `node Tools/Cli/PixelSearch/pixel_check.mjs --input <png> --size 16 --max-colors 32 --require-transparent`：
  16×16、硬边透明底（`semiTransparentPixels = 0`）、可见颜色 ≤ 32（实际 10~29 色）。
- **落盘约定**：运行时 1x PNG 在 `public/assets/pixel/`，按 `characters / items / spells / icons / effects / terrain / ui` 分类；
  8x 概览参考图在 `assets/pixel/ref/art-pass-overview.png` 与 `assets/pixel/ref/ground-pass-overview.png`；
  代码通过 `src/render/assets.ts` 统一预加载与绘制，
  素材未就绪 / 失败时角色、灵草、石墩回退到 `src/render/sprites.ts` 的 ASCII / 程序化占位。
- **日期**：2026-12-19。

## 角色 `public/assets/pixel/characters/`

同一 16×16 法师系列的四个配色 / 造型（深色描边、平涂色块一致）；同灵根多人时由脚下玩家身份色环区分。

| 文件 | Pixel Search 编号 | 类别 / 英文说明 | 游戏内用途 |
|---|---|---|---|
| `mage-fire.png` | 741045 | mage — front-view staff-raised red mage with a short mantle | 火 · 离火灵根修士 |
| `mage-ice.png` | 741043 | mage — levitating white mage with rune-marked sleeves | 冰 · 玄水灵根修士 |
| `mage-wood.png` | 741048 | mage — spinning green mage with a long robe in bright colors | 木 · 青木灵根修士 |
| `mage-thunder.png` | 741041 | mage — front-view wand-pointing mage in flat colors | 雷 · 引雷灵根修士 |

## 道具与法术 `public/assets/pixel/items/`、`spells/`、`icons/`

| 文件 | Pixel Search 编号 | 类别 / 英文说明 | 游戏内用途 |
|---|---|---|---|
| `items/herb.png` | 751291 | mana herb — shimmering mana herb with magic dust | 灵草拾取物 |
| `spells/fireball.png` | 450129 | fireball — fireball | 炎符飞行物 |
| `icons/root-fire.png` | 450129 | fireball — fireball | 开始界面火灵根卡片 / HUD 灵根图标（与炎符同源） |
| `spells/frost-crystal.png` | 635143 | ice crystal — ice crystal | 霜雾区域中心图标 |
| `spells/vine-leaf.png` | 648592 | ivy leaf — ivy leaf | 缠藤区域中心图标 |
| `icons/root-wood.png` | 648592 | ivy leaf — ivy leaf | 开始界面木灵根卡片 / HUD 灵根图标 |
| `spells/lightning.png` | 718109 | lightning bolt — glowing lightning bolt with a motion trail | 落雷预警区域中心图标 |
| `icons/root-thunder.png` | 718109 | lightning bolt — glowing lightning bolt with a motion trail | 开始界面雷灵根卡片 / HUD 灵根图标 |
| `icons/root-ice.png` | 1143076 | snowflake — snowflake | 开始界面冰灵根卡片 / HUD 灵根图标 |

## 爆发特效 `public/assets/pixel/effects/`

| 文件 | Pixel Search 编号 | 类别 / 英文说明 | 游戏内用途 |
|---|---|---|---|
| `burst-fire.png` | 459390 | flame burst — exploding red flame burst with curled tips in bright colors | 炎符爆炸 |
| `burst-ultimate.png` | 414242 | energy burst — energy burst | 灵脉爆发奥义 |
| `burst-blue.png` | 1157918 | spark burst — round blue spark burst with eight streaks | 霜雾施法 / 落雷命中 |
| `burst-green.png` | 1157939 | spark burst — exploding green spark burst | 缠藤施法 |

## 地形与装饰 `public/assets/pixel/terrain/`

石墩掩体按 `OBSTACLES` 顺序轮换三种造型；小花草只铺在地面层（不参与碰撞），场地外的草地上随机铺灌木与玫瑰。

| 文件 | Pixel Search 编号 | 类别 / 英文说明 | 游戏内用途 |
|---|---|---|---|
| `boulder-a.png` | 127914 | boulder — wet sandstone boulder with a sprouting plant | 石墩掩体造型 A |
| `boulder-b.png` | 127916 | boulder — top-down lopsided limestone boulder with small pebbles around | 石墩掩体造型 B |
| `boulder-c.png` | 127915 | boulder — marble boulder with a tiny flower | 石墩掩体造型 C |
| `decor-daisy.png` | 330071 | daisy flower — top-down tall daisy flower with a grass tuft at its base | 场地内 / 场外小雏菊 |
| `decor-flower.png` | 330069 | daisy flower — daisy flower | 场地内小白菊 |
| `decor-clover.png` | 485227 | four leaf clover — tiny four leaf clover with floating lights | 场地内四叶草 |
| `decor-grass.png` | 548986 | grass tuft — side-view yellow-green grass tuft with a white flower | 场地内草花 |
| `decor-tallgrass.png` | 1251678 | tall grass clump — tall grass clump | 场地内高草丛 |
| `decor-moss-a.png` | 801259 | moss patch — moss patch | 场地内苔藓 / 草丛垫（地面优化补充） |
| `decor-moss-b.png` | 801269 | moss patch — damp moss patch | 场外苔藓 / 草丛垫（地面优化补充） |
| `decor-tuft.png` | 548984 | grass tuft — grass tuft | 场地内外草丛点缀（地面优化补充） |
| `decor-spikygrass.png` | 548988 | grass tuft — top-down spiky grass tuft with bent blades in warm colors | 场地内外尖叶草丛（地面优化补充） |
| `decor-bush.png` | 705796 | leafy bush — leafy bush | 场外灌木 |
| `decor-rose.png` | 1022450 | rose bush — rose bush | 场外玫瑰丛 |

## 鼠标准星 `public/assets/pixel/ui/`

| 文件 | Pixel Search 编号 | 类别 / 英文说明 | 游戏内用途 |
|---|---|---|---|
| `crosshair.png` | 1256774 | target crosshair icon — cyan target crosshair icon with four tick marks | 桌面鼠标 32px 像素准星（CSS 最近邻放大，中心对准鼠标；画布系统指针在准星显示时隐藏） |

## 参考概览

- `assets/pixel/ref/art-pass-overview.png`：第一版 24 张入选素材的 8x 最近邻放大概览（底色 `#101820`），
  顺序：四灵根法师 → 灵草 → 火球 → 冰晶 → 藤叶 → 落雷 → 雪花 → 四种爆发 → 三种石墩 → 七种花草灌木。
- `assets/pixel/ref/ground-pass-overview.png`：地面与准星补充的 5 张素材 8x 概览（苔藓 A/B、草丛、尖叶草、青色四刻线准星）。
- 8x 出图只作人工核对，运行时不加载；运行时一律加载 `public/assets/pixel/` 下的 1x 原图。
