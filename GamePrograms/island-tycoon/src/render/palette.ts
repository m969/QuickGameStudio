/**
 * render · 配色与渲染常量
 *
 * 定位：渲染层唯一的视觉参数落点（颜色、阴影、像素比）。换风格只改这里。
 */
import type { BuildingId } from "../kernel/index.ts";

/** 十六进制色值（three 的 Color 与 CSS 都能直接吃）。 */
export const PALETTE = {
    /** 亮色主题：淡蓝天空，与 hud.css 的 --stage 同色系。 */
    background: "#d6e9f2",
    /** 雾用暖米色而不是天空蓝：远处地面渐隐成"薄雾里的土地"，不像露出天空。 */
    fog: "#ddd0ba",
    /** 地块地面：泥土棕，网格线比地面深一档。 */
    ground: 0xa07a52,
    /** 地面下方的土层侧面，比地面深两档。 */
    soil: 0x6b4a2e,
    /** 边距上的点缀岩石：灰褐，比泥土冷一点才跳得出来。 */
    rock: 0x8c8578,
    gridLine: 0x6f5138,
    /** 火花：在泥土色上要比金黄色更亮一点才看得见。 */
    spark: 0xfff1b8,
    /** 放置预览：可放 / 不可放。 */
    previewOk: 0x36b37e,
    previewBad: 0xd94f4f,
    /** 选中建筑的线框。 */
    selection: 0x2f8f92,
    /** 灯光：亮色场景下压低强度，否则纯色会被打成白。 */
    hemiSky: 0xffffff,
    hemiGround: 0x9c7a55,
    sun: 0xfff6e8,
} as const;

/** 每种建筑的纯色 + 自发光（规范默认的"纯色渐变"取向，靠光照而不是贴图）。 */
export const BUILDING_LOOK: Record<BuildingId, { color: number; emissive: number }> = {
    cabin: { color: 0xe6b95c, emissive: 0x2a1f08 },
    shop: { color: 0x6fd0c4, emissive: 0x0a2a26 },
    workshop: { color: 0xb08ce0, emissive: 0x1d1230 },
    park: { color: 0x6cc46c, emissive: 0x0f2a10 },
};

/** 阴影参数：范围要罩住整座岛（含边距），否则边角建筑影子会被截断。 */
export const SHADOW = { mapSize: 1024, extent: 9, far: 60 } as const;

/** 像素比上限：高分屏再高只烧 GPU。 */
export const MAX_PIXEL_RATIO = 2;
