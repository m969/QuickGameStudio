/**
 * render · 配色与渲染常量
 *
 * 定位：渲染层唯一的视觉参数落点（颜色、阴影、像素比）。换风格只改这里。
 */
import type { BuildingId } from "../kernel/index.ts";

/** 十六进制色值（three 的 Color 与 CSS 都能直接吃）。 */
export const PALETTE = {
    /** 火星天空：淡橙棕，与 hud.css 的 --stage 同色系。 */
    background: "#e8b98d",
    /** 雾用同色系的淡橙：远处沙地渐隐进尘雾里，不露出硬边。 */
    fog: "#e3ae7f",
    /** 地表：铁锈红。 */
    ground: 0xa8452a,
    /** 地表下方的岩层侧面，比地面深两档。 */
    soil: 0x4f2314,
    /** 散落的火星岩：偏红的深褐，和地表同色系但更暗。 */
    rock: 0x7a4a38,
    gridLine: 0x7d3018,
    /** 火花：在泥土色上要比金黄色更亮一点才看得见。 */
    spark: 0xfff1b8,
    /** 放置预览：可放 / 不可放。 */
    previewOk: 0x36b37e,
    previewBad: 0xd94f4f,
    /** 选中建筑的线框。 */
    selection: 0x2f8f92,
    /** 灯光：亮色场景下压低强度，否则纯色会被打成白。 */
    hemiSky: 0xffd9b0,
    hemiGround: 0x8a3f28,
    sun: 0xfff0dd,
} as const;

/** 每种建筑的纯色 + 自发光（规范默认的"纯色渐变"取向，靠光照而不是贴图）。 */
export const BUILDING_LOOK: Record<BuildingId, { color: number; emissive: number }> = {
    habitat: { color: 0xe8e4dc, emissive: 0x2a2620 },
    depot: { color: 0xd9953f, emissive: 0x2a1a08 },
    refinery: { color: 0x8f8a9c, emissive: 0x18161f },
    greenhouse: { color: 0x79d0b0, emissive: 0x0d3028 },
};

/** 阴影参数：范围要罩住整片基地，否则边缘设施的影子会被截断。 */
export const SHADOW = { mapSize: 1024, extent: 9, far: 60 } as const;

/** 像素比上限：高分屏再高只烧 GPU。 */
export const MAX_PIXEL_RATIO = 2;
