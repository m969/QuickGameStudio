/**
 * render · 配色
 *
 * 定位：渲染层唯一的视觉参数落点（像素风调色板）。换风格只改这里，不撒在绘制函数里。
 */
export const PALETTE = {
    /** 画布底色与上下留黑。 */
    background: "#101820",
    letterbox: "#080d12",
    /** 草地：主色 / 深浅斑块 / 花朵点缀。 */
    grassA: "#2f6b3a",
    grassB: "#3b8047",
    grassC: "#285c32",
    flower: "#ffe066",
    /** 场地外圈石边：深 / 浅。 */
    stoneDark: "#4a555c",
    stoneLight: "#7b8a8f",
    /** 场地内部土地：三档色阶 + 碎石。 */
    pathA: "#6b4f3a",
    pathB: "#7a5c44",
    pathC: "#5c4332",
    pebble: "#a68a6d",
    /** 角色阴影。 */
    shadow: "rgba(8, 13, 18, 0.45)",
    /** 粒子：暖金 / 青绿交替。 */
    sparkA: "#fff3b0",
    sparkB: "#9bf6ff",
} as const;
