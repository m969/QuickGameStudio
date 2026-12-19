/**
 * render · 配色与渲染常量（御剑凌霄 · 仙侠浮空仙台）
 *
 * 定位：渲染层唯一的视觉参数落点（天空 / 仙台地面 / 远景 / 描边 / 灯光）。
 *       角色配色来自 present 的 PLAYER_PALETTES，模型配色来自 Sculta 导出的 GLB 材质。
 */
export const PALETTE = {
    /** 仙侠傍晚天空：顶 / 中 / 地平线暖光。 */
    skyTop: 0x3948c9,
    skyMid: 0x86c8ff,
    skyBottom: 0xffd9b5,
    /** 太阳方向（世界空间，天空圆盘与主光共用）。 */
    sunDir: { x: 0.35, y: 0.55, z: 0.45 },
    /** 仙台地面：两阶青玉色块 / 缝线 / 金色纹饰（优化后略深、对比更清楚）。 */
    groundA: 0x82c2a8,
    groundB: 0x6da893,
    groundLine: 0x2d5f5c,
    groundAccent: 0xffd76a,
    /** 浮空仙台底座与倒锥岩体。 */
    base: 0x8fa0b0,
    baseShadow: 0x5a6a7c,
    rock: 0x6b6f9e,
    /** 远景山峰与云海。 */
    peak: 0x7f93dc,
    peakLight: 0xa8bcf0,
    cloudBase: 0xffffff,
    cloudShadow: 0xcfe0ff,
    /** 粒子 / 光晕默认色。 */
    energy: 0x9ff7ff,
    gold: 0xffd76a,
    violet: 0xc9a7ff,
    /** 反壳描边颜色（深蓝，不用纯黑）。 */
    outline: 0x1a1a33,
    /** 投影贴片。 */
    blobShadow: 0x1b2050,
} as const;

/** 像素比上限：高分屏再高只烧 GPU，观感提升很小。 */
export const MAX_PIXEL_RATIO = 2;
