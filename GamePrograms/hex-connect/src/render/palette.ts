/**
 * render · 配色
 *
 * 定位：渲染层唯一的视觉参数落点（Canvas 颜色、六边形配色、棋子配色）。
 * 风格与 QuickGameStudio 其它工作台一致：深墨蓝底 + 青色/金色双色强调。
 */
export const PALETTE = {
    /** 画布背景渐变。 */
    backgroundTop: "#0b111a",
    backgroundBottom: "#070b12",
    glowCool: "rgba(77, 208, 225, 0.07)",
    glowWarm: "rgba(240, 195, 107, 0.06)",

    /** 棋盘格。 */
    tileFill: "#142031",
    tileFillAlt: "#162435",
    tileStroke: "rgba(140, 180, 220, 0.16)",
    tileHover: "rgba(77, 208, 225, 0.16)",
    tileStrokeHover: "rgba(77, 208, 225, 0.72)",
    tileDisabled: "rgba(10, 16, 26, 0.4)",

    /** 双方代表色：黑方（上下）青色，白方（左右）暖金。 */
    blackEdge: "#4dd0e1",
    whiteEdge: "#f0c36b",
    blackGlow: "rgba(77, 208, 225, 0.55)",
    whiteGlow: "rgba(240, 195, 107, 0.55)",

    /** 黑棋（曜石 + 青色边光）。 */
    blackStoneLight: "#385a6d",
    blackStoneMid: "#152835",
    blackStoneDark: "#070d14",
    blackStoneRim: "#4dd0e1",

    /** 白棋（象牙 + 暖金边光）。 */
    whiteStoneLight: "#fffaf0",
    whiteStoneMid: "#f1ddba",
    whiteStoneDark: "#c6a467",
    whiteStoneRim: "#f5d38a",

    /** 最后一手标记与胜利高亮。 */
    lastMove: "#ffd166",
    lastMoveDark: "#3a2a08",
    winInner: "rgba(255, 255, 255, 0.75)",
    shadow: "rgba(0, 0, 0, 0.55)",
} as const;
