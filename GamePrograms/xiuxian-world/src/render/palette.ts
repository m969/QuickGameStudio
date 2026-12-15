/**
 * render · 配色与渲染常量
 *
 * 定位：渲染层唯一的视觉参数落点（颜色、阴影范围、像素比上限）。
 *       数值不写进场景代码里，换风格只改这里。
 */

/** 十六进制色值（three 的 Color 与 CSS 都能直接吃）。 */
export const PALETTE = {
    /** 天空/雾色与页面底色（夜色青石谷）。 */
    background: "#0d1411",
    fog: "#0d1411",
    /** 地面、网格与营地石台。 */
    ground: 0x1a2a22,
    gridMajor: 0x2c4338,
    gridMinor: 0x213229,
    camp: 0x3a3f44,
    border: 0x2c3442,
    /** 主角（青色）与其它玩家（轮换色）。 */
    self: 0x4dd0e1,
    otherPlayers: [0xb388ff, 0xffb86b, 0xff8a80, 0x80cbc4, 0xf48fb1, 0x9fa8da],
    /** 灯光：半球光天空/地面、平行光。 */
    hemiSky: 0xa8c8ff,
    hemiGround: 0x18231c,
    sun: 0xfff1d6,
    /** 地形装饰：树干/树冠/岩石。 */
    trunk: 0x5a4030,
    foliage: 0x2f6b45,
    foliageTop: 0x3f8a57,
    rock: 0x66707c,
    /** 目标选中环。 */
    targetRing: 0xff6b6b,
    /** 掉落物默认暖色（实际颜色按物品定义覆盖）。 */
    drop: 0xffd166,
} as const;

/** 阴影参数。范围要罩住一屏可见区域，否则远处物体的影子会被截断。 */
export const SHADOW = { mapSize: 2048, extent: 55, far: 140 } as const;

/** 像素比上限：高分屏再高只烧 GPU，观感提升很小。 */
export const MAX_PIXEL_RATIO = 2;
