/**
 * render · 配色与渲染常量
 *
 * 定位：渲染层唯一的视觉参数落点（天空 / 地面 / 掩体 / 子弹 / 描边）。
 *       玩家角色配色来自 present 的 PLAYER_PALETTES，避免两处维护。
 */
export const PALETTE = {
    /** 卡通天空：顶 / 中 / 地平线暖光。 */
    skyTop: 0x2b4fd8,
    skyMid: 0x82c9ff,
    skyBottom: 0xffe2b8,
    /** 太阳方向（世界空间，天空圆盘与主光共用）。 */
    sunDir: { x: 0.35, y: 0.75, z: 0.45 },
    /** 竞技场地面：两阶色块 / 缝线 / 高亮边。 */
    groundA: 0x4f74d8,
    groundB: 0x4666c4,
    groundLine: 0x2c3b8f,
    groundAccent: 0xffd166,
    /** 平台底座与暗面。 */
    base: 0x8fa8ff,
    baseShadow: 0x5164b8,
    /** 掩体：低箱（暖黄）与立柱（冰蓝白）。 */
    crateBase: 0xffc857,
    crateShadow: 0xc78a26,
    crateBand: 0xff8a5c,
    pillarBase: 0xdbe6ff,
    pillarShadow: 0x8fa2d8,
    /** 中心能量塔：青玉外壳 + 发光核心。 */
    pylonBase: 0x7fe6ef,
    pylonShadow: 0x3f9eb5,
    pylonCore: 0xaef9ff,
    pylonRing: 0xffe08a,
    /** 角色公共件：深色金属 / 暖色装饰 / 护盾环。 */
    darkMetalBase: 0x4f5aa3,
    darkMetalShadow: 0x2b336b,
    accentBase: 0xffe6a8,
    accentShadow: 0xcfa94a,
    visor: 0x14203f,
    visorShine: 0x9ff7ff,
    guardRing: 0x8ff0ff,
    /** 反壳描边颜色（深蓝，不用纯黑）。 */
    outline: 0x1a1a33,
    /** 投影贴片。 */
    blobShadow: 0x1b2050,
    /** 子弹光晕与火花默认色。 */
    energy: 0x9ff7ff,
} as const;

/** 卡通边缘光默认颜色。 */
export const RIM_COLOR = 0xfff3d6;

/** 像素比上限：高分屏再高只烧 GPU，观感提升很小。 */
export const MAX_PIXEL_RATIO = 2;
