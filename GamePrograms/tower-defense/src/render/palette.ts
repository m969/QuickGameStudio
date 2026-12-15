/**
 * render · 配色与渲染常量
 *
 * 定位：渲染层唯一的视觉参数落点（颜色、网格尺寸、阴影范围、像素比上限）。
 *       数值不写进场景代码里，换风格只改这里。
 *
 * 本款是波次防守：场地 = 12×12 格 + 一条蛇形路径 + 入口传送门 + 终点核心，
 *       实体 = 塔（三种）/ 敌人（四种）/ 曳光 / 火花 / 放置预览 / 射程环。
 */

/** 十六进制色值（three 的 Color 与 CSS 都能直接吃）。 */
export const PALETTE = {
    /** 天空/雾色，也是页面底色。 */
    background: "#0b0e14",
    fog: "#0b0e14",
    /** 场地地面与网格。 */
    ground: 0x171d29,
    gridMajor: 0x2a3547,
    gridMinor: 0x1d2531,
    /** 敌人路径（路带）：比地面稍亮，带一点自发光让"路"在暗场景里可辨。 */
    path: 0x2b3245,
    pathEmissive: 0x10151d,
    /** 出怪传送门（紫）与要守的核心（金）：两端各配一盏点光做呼吸感。 */
    portal: 0x8b5cf6,
    portalEmissive: 0x4c1d95,
    core: 0xffd166,
    coreEmissive: 0xffb703,
    /** 三种塔的主色与自发光。 */
    tower: { arrow: 0x4dd0e1, cannon: 0xffb703, frost: 0x7fd4ff },
    towerEmissive: { arrow: 0x0b3b42, cannon: 0x3b2a06, frost: 0x123a4a },
    /** 四种敌人的主色。 */
    enemy: { walker: 0xe05c5c, runner: 0xffd166, tank: 0x9aa7bd, colossus: 0x8b5cf6 },
    /** 受伤染色（血量低时往深红拉）与冰速染色（被冰塔罩住时往冰蓝拉）。 */
    hurt: 0x3a1212,
    frozen: 0x6fc3ff,
    /** 火花（击杀/漏怪）、曳光、放置预览、射程环。 */
    spark: 0xffd166,
    leak: 0xff3b3b,
    previewOk: 0x35d07c,
    previewBad: 0xff3b3b,
    range: 0x4dd0e1,
    /** 灯光：半球光天空/地面、平行光。 */
    hemiSky: 0x9fc4ff,
    hemiGround: 0x12161f,
    sun: 0xffffff,
} as const;

/** 实体尺寸（世界单位；1 格 = 1 单位）。改这里等于改"手感大小"，不动逻辑。 */
export const SIZE = {
    /** 塔底座边长。 */
    towerBase: 0.72,
    /** 敌人底座边长（走卒为基准，其余按类型缩放）。 */
    enemyBase: 0.46,
    /** 路带宽度。 */
    pathWidth: 0.86,
    /** 传送门半径。 */
    portalRadius: 0.42,
    /** 核心半径。 */
    coreRadius: 0.56,
    /** 火花颗粒半径。 */
    spark: 0.11,
    /** 曳光粗细。 */
    tracer: 0.05,
} as const;

/** 阴影参数。范围要罩住整张 12×12 地图（对角线 ≈ 17），否则边缘影子被截断。 */
export const SHADOW = { mapSize: 1024, extent: 16, far: 90 } as const;

/** 雾：相机到棋盘中心约 39 单位，雾从 36 起才不至于把整座地图糊掉。 */
export const FOG = { near: 36, far: 82 } as const;

/** 像素比上限：高分屏再高只烧 GPU，观感提升很小。 */
export const MAX_PIXEL_RATIO = 2;
