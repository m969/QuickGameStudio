/**
 * render · 配色与渲染常量
 *
 * 定位：渲染层唯一的视觉参数落点（颜色、阴影范围、像素比上限）。
 *       数值不写进场景代码里，换风格只改这里。
 */

/** 十六进制色值（three 的 Color 与 CSS 都能直接吃）。 */
export const PALETTE = {
    /** 天空/雾色，也是页面底色。 */
    background: "#0b0e14",
    fog: "#0b0e14",
    /** 场地地面与极坐标网格。 */
    ground: 0x171d29,
    gridMajor: 0x2a3547,
    gridMinor: 0x1d2531,
    /** 主角（青色）与它的自发光。 */
    player: 0x4dd0e1,
    playerEmissive: 0x0b3b42,
    /** 目标（暖黄）与它的自发光。 */
    pickup: 0xffd166,
    pickupEmissive: 0xffb703,
    /** 火花。 */
    spark: 0xffd166,
    /** 灯光：半球光天空/地面、平行光。 */
    hemiSky: 0x9fc4ff,
    hemiGround: 0x12161f,
    sun: 0xffffff,
} as const;

/** 阴影参数。范围要罩住整个场地，否则边缘物体的影子会被截断。 */
export const SHADOW = { mapSize: 1024, extent: 14, far: 60 } as const;

/** 像素比上限：高分屏再高只烧 GPU，观感提升很小。 */
export const MAX_PIXEL_RATIO = 2;
