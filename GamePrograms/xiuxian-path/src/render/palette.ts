/**
 * render · 配色
 *
 * 定位：渲染层唯一的颜色表。改画风只动这里，不碰绘制逻辑。
 *       颜色值用 CSS 字符串，2D canvas 直接吃。
 */
export const PALETTE = {
    /** 场景底色：夜色山野。 */
    sky0: "#0a0d14",
    sky1: "#121a26",
    ground: "#141c26",
    grid: "rgba(120, 150, 190, 0.10)",
    gridStrong: "rgba(140, 175, 220, 0.22)",
    boundary: "rgba(214, 178, 96, 0.55)",

    playerFill: "#6fa8ff",
    playerRim: "#cfe2ff",
    playerMeditate: "#7ce0c0",
    playerSwing: "rgba(207, 226, 255, 0.55)",

    ghostFill: "#8b6fa8",
    ghostRim: "#c9b3e0",
    demonFill: "#b5545c",
    demonRim: "#f0a0a6",

    dropFill: "#d8b45c",
    dropRim: "#ffe6a8",

    hpBack: "rgba(0, 0, 0, 0.55)",
    hpEnemy: "#e06a72",
    hpPlayer: "#59c08a",

    crit: "#ffd166",
    damage: "#eaf1ff",
    hurt: "#ff8080",
    item: "#9ee493",
    note: "#ffd166",
} as const;
