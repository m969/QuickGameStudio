/**
 * render · 配色
 *
 * 定位：渲染层唯一的视觉参数落点（颜色）。换风格只改这里，不撒在绘制函数里。
 */
export const PALETTE = {
    /** 页面底色。 */
    background: "#0b0e14",
    /** 网格线与场地圆圈。 */
    grid: "rgba(255, 255, 255, 0.05)",
    arenaLine: "rgba(120, 150, 200, 0.22)",
    arenaRing: "rgba(120, 150, 200, 0.10)",
    /** 主角（青色）与它外圈的淡环。 */
    player: "#4dd0e1",
    playerRing: "rgba(77, 208, 225, 0.35)",
    /** 目标（暖黄）与光晕。 */
    pickup: "#ffd166",
    pickupGlow: "rgba(255, 209, 102, 0.16)",
    /** 火花。 */
    spark: "#ffd166",
} as const;
