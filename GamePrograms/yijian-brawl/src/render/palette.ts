/**
 * render · 配色与渲染常量（一剑独尊大乱斗 · 浮空剑冢秘境）
 *
 * 定位：渲染层唯一的视觉参数落点（洞天天空 / 云海 / 古剑台 / 断剑 / 剑碑 / 剑匣等）。
 *       卡通 Shader 的亮面、暗面、边缘光都从这里取色，换主题只改本文件与 scene.ts。
 */
export const PALETTE = {
    /** 紫青洞天渐变：顶 / 中 / 地平线暖光。 */
    skyTop: 0x3a3aa0,
    skyMid: 0x8c8ae8,
    skyBottom: 0xffd9b8,
    /** 云海：云影紫蓝 / 云面亮白 / 浪花白。 */
    cloudDeep: 0x6f76c8,
    cloudShallow: 0xdfe6ff,
    cloudFoam: 0xffffff,
    /** 浮空剑冢台面与石缝（青玉古石）。 */
    arenaStoneA: 0x9fb8b0,
    arenaStoneB: 0xb7cbc2,
    arenaLine: 0x55736d,
    arenaRune: 0xffe6a8,
    arenaRuneAlt: 0x9beff0,
    /** 古剑台十字主路（浅金沙石）与路沿。 */
    arenaPath: 0xd9c9a4,
    arenaPathEdge: 0xb9aa88,
    /** 灵泉池：深 / 浅 / 浪花。 */
    pondDeep: 0x3f8fb0,
    pondShallow: 0x8fe3e0,
    pondFoam: 0xffffff,
    /** 建筑：石墙 / 紫瓦屋顶 / 木柱 / 灯芯。 */
    wallBase: 0xc7d6e6,
    wallShadow: 0x8ea0be,
    roofBase: 0x5c4a9c,
    roofShadow: 0x3b2f6e,
    woodBase: 0x8a5a3c,
    woodShadow: 0x5c3a26,
    lanternBase: 0xffe6a8,
    lanternShadow: 0xd9a52f,
    /** 台地边缘苔石与浮空岩壁。 */
    mossBase: 0x5f9a7a,
    mossShadow: 0x3a6a55,
    cliffBase: 0x8a7ab8,
    cliffShadow: 0x5d4f86,
    /** 场地内草斑与树冠。 */
    grassBase: 0x7ed957,
    grassShadow: 0x4c9e4a,
    grassLight: 0xa8e66e,
    grassDark: 0x62bf5a,
    leafBase: 0x4fb85a,
    leafShadow: 0x2f7d46,
    leafLight: 0x8fe07a,
    /** 巨剑 / 断剑材质：寒铁、青铜、青玉。 */
    steelBase: 0xd3dcef,
    steelShadow: 0x8e9bbd,
    bronzeBase: 0xd9b36c,
    bronzeShadow: 0x9b7438,
    bladeJadeBase: 0x7fd4c1,
    bladeJadeShadow: 0x4a9b8f,
    /** 剑碑 / 残柱石材。 */
    steleBase: 0x6f7a9c,
    steleShadow: 0x4a5370,
    pillarBase: 0x7383a0,
    pillarShadow: 0x4a5772,
    /** 灵晶 / 符文发光。 */
    crystalCyanBase: 0x8ff0ff,
    crystalCyanShadow: 0x4fb8cc,
    crystalVioletBase: 0xb388ff,
    crystalVioletShadow: 0x7450c4,
    /** 角色皮肤 / 头发 / 眼睛 / 腰带。 */
    skinBase: 0xffe0bd,
    skinShadow: 0xd9a97e,
    hairBase: 0x2b2d42,
    hairShadow: 0x141620,
    beltBase: 0xfff1c1,
    beltShadow: 0xc9a234,
    /** 古剑匣：青玉匣身 + 鎏金边扣。 */
    chestWoodBase: 0x4f8f8a,
    chestWoodShadow: 0x2f5f5c,
    chestGoldBase: 0xffd166,
    chestGoldShadow: 0xd9a52f,
    /** 反壳描边颜色（深蓝，不用纯黑，画面更柔）。 */
    outline: 0x1f2430,
    /** 投影贴片 / 护盾环默认色。 */
    blobShadow: 0x1f2a44,
    shield: 0x8ff0ff,
    /** 主光方向（世界空间，卡通三阶明暗按它计算）。 */
    lightDir: { x: 0.45, y: 0.85, z: 0.32 },
} as const;

/** 卡通边缘光默认颜色。 */
export const RIM_COLOR = 0xfff3d6;

/** 像素比上限：高分屏再高只烧 GPU，观感提升很小。 */
export const MAX_PIXEL_RATIO = 2;
