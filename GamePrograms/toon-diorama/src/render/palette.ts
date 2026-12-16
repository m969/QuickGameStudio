/**
 * render · 配色与渲染常量（卡通沙盘）
 *
 * 定位：渲染层唯一的视觉参数落点（天空 / 海水 / 草地 / 角色 / 描边颜色）。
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
    /** 树木。 */
    trunkBase: 0x9c6b45,
    trunkShadow: 0x6e472c,
    leafBase: 0x4fb85a,
    leafShadow: 0x2f7d46,
    leafLight: 0x8fe07a,
    /** 岩石。 */
    rockBase: 0x9aa7b4,
    rockShadow: 0x66707f,
    /** 小狐狸主角：橙 / 深橙 / 奶油白。 */
    foxBase: 0xff9f43,
    foxShadow: 0xd96f1f,
    foxAccent: 0xfff4e6,
    foxAccentShadow: 0xe8d4bc,
    eye: 0x2b2d42,
    eyeShadow: 0x1a1c2c,
    /** 目标星星：亮黄 / 暗黄。 */
    starBase: 0xffd93d,
    starShadow: 0xf0a500,
    /** 反壳描边颜色（深蓝，不用纯黑，画面更柔）。 */
    outline: 0x1f2430,
    /** 火花与投影。 */
    spark: 0xffe066,
    blobShadow: 0x1f2a44,
    /** 主光方向（世界空间，卡通三阶明暗按它计算）。 */
    lightDir: { x: 0.45, y: 0.85, z: 0.32 },
} as const;

/** 卡通边缘光 / 高光默认颜色。 */
export const RIM_COLOR = 0xfff3d6;

/** 像素比上限：高分屏再高只烧 GPU，观感提升很小。 */
export const MAX_PIXEL_RATIO = 2;
