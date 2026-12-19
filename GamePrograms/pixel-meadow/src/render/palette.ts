/**
 * render · 配色
 *
 * 定位：渲染层唯一的视觉参数落点（像素风调色板）。换风格只改这里，不撒在绘制函数里。
 *       地面底色与 16×16 CC0 像素素材（`docs/ASSETS.md`）保持同一组暖土 / 草绿 / 石灰色阶。
 */
export const PALETTE = {
    /** 画布底色与上下留黑。 */
    background: "#101820",
    letterbox: "#080d12",
    /** 草地：主色 / 深浅斑块 / 花朵点缀。 */
    grassA: "#3b7f45",
    grassB: "#4c9954",
    grassC: "#2e6938",
    flower: "#ffe066",
    /** 场地外圈石边：深 / 浅。 */
    stoneDark: "#4a575b",
    stoneLight: "#8b9a9c",
    /** 场地内部土地：三档土色 + 碎石（比初版更暖、更亮，衬托像素角色的深描边）。 */
    pathA: "#8b6b4b",
    pathB: "#9b7b57",
    pathC: "#765b41",
    pebble: "#c6aa86",
    /** 石墩掩体回退色（素材未就绪时的程序化占位）。 */
    obstacleBody: "#5d6870",
    obstacleTop: "#8e9ba1",
    /** 角色阴影。 */
    shadow: "rgba(8, 13, 18, 0.42)",
    /** 粒子：暖金 / 青绿 / 白。 */
    sparkA: "#fff3b0",
    sparkB: "#9bf6ff",
    white: "#ffffff",
    /** 血条：底 / 高 / 低。 */
    hpBack: "#1a1418",
    hpHigh: "#7ec850",
    hpLow: "#ff6b6b",
    /** 护体 / 负面状态。 */
    guard: "#9bf6ff",
    burn: "#ff8a3d",
    rooted: "#7ec850",
    slowed: "#6fd6ff",
    /** 自身指示箭头。 */
    selfMarker: "#ffffff",
} as const;
