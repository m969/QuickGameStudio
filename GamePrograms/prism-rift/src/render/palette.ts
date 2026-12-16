/**
 * render · 配色与渲染常量
 *
 * 定位：渲染层唯一的视觉参数落点（颜色、像素比上限）。
 *       Shader 里的主色也从这里取，改风格只改本文件。
 */
export const PALETTE = {
    /** 场景背景（深空紫黑）。 */
    background: "#05060f",
    /** 场地 Shader 的基色 / 副色 / 高光色。 */
    arenaBase: 0x120b2e,
    arenaGlow: 0x1b3b6f,
    arenaRim: 0x6ee7ff,
    /** 主角棱镜：双色虹彩。 */
    playerA: 0x22d3ee,
    playerB: 0xa78bfa,
    /** 目标碎片：金 + 品红。 */
    pickupA: 0xffe066,
    pickupB: 0xff7ad9,
    /** 火花颜色。 */
    spark: 0x9bf6ff,
} as const;

/** 像素比上限：高分屏再高只烧 GPU，观感提升很小。 */
export const MAX_PIXEL_RATIO = 2;
