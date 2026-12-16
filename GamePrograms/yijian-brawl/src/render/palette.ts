/**
 * render · 配色与渲染常量（一剑独尊大乱斗 · 卡通美术）
 *
 * 定位：渲染层唯一的视觉参数落点（天空 / 海水 / 草地 / 擂台 / 宝箱 / 描边颜色）。
 *       卡通 Shader 的亮面、暗面、边缘光都从这里取色，换画风只改本文件。
 */
export const PALETTE = {
    /** 天空渐变：顶 / 中 / 地平线暖色。 */
    skyTop: 0x4aa3e8,
    skyMid: 0x9fd8ff,
    skyBottom: 0xfff0c9,
    /** 卡通海水：深海 / 浅滩 / 浪花白。 */
    oceanDeep: 0x2c7fb8,
    oceanShallow: 0x67d2ea,
    oceanFoam: 0xffffff,
    /** 岛屿草地与土崖。 */
    grassBase: 0x7ed957,
    grassShadow: 0x4c9e4a,
    grassLight: 0xa8e66e,
    grassDark: 0x62bf5a,
    cliffBase: 0xd59a63,
    cliffShadow: 0xa86a3f,
    /** 中间擂台：浅玉色地面 + 石边。 */
    arenaBase: 0xd9e8a8,
    arenaShadow: 0xa8c480,
    arenaRimBase: 0xf2f7ff,
    arenaRimShadow: 0xcfe0f0,
    /** 树木。 */
    trunkBase: 0x9c6b45,
    trunkShadow: 0x6e472c,
    leafBase: 0x4fb85a,
    leafShadow: 0x2f7d46,
    leafLight: 0x8fe07a,
    /** 岩石。 */
    rockBase: 0x9aa7b4,
    rockShadow: 0x66707f,
    /** 角色皮肤 / 头发 / 眼睛。 */
    skinBase: 0xffe0bd,
    skinShadow: 0xd9a97e,
    hairBase: 0x2b2d42,
    hairShadow: 0x141620,
    beltBase: 0xfff1c1,
    beltShadow: 0xc9a234,
    /** 宝箱：木身 + 金边。 */
    chestWoodBase: 0xc98b5a,
    chestWoodShadow: 0x8f5a34,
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
