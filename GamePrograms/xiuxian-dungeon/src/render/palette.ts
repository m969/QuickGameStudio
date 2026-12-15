/**
 * render · 配色与渲染常量
 *
 * 定位：渲染层唯一的视觉参数落点。修仙题材走**暗夜 + 金符文 + 青剑气**，
 *       与前两个工程的亮色主题刻意区分：擂台上只有角色是亮的，其余压暗。
 */
export const PALETTE = {
    /** 夜色紫黑：背景与雾同色，远处自然收进黑暗。 */
    background: "#15101f",
    fog: "#15101f",
    /** 擂台地面（暗紫灰）与金色法阵环。 */
    floor: 0x2a2233,
    ring: 0xd9a441,
    /** 队伍配色：0 号是自己（青白），其余陪队友换成紫 / 橙 / 绿。 */
    party: [0x9fe8ec, 0xb794f6, 0xf6b26b, 0x8fd98f],
    playerEmissive: 0x1d4f55,
    blade: 0xdffbff,
    /** Boss（赤红魔胎）。 */
    boss: 0xb3322a,
    bossEmissive: 0x5a0d08,
    /** 地面预警：平时暗红，临近发车变亮橙红。 */
    hazard: 0xd94a3d,
    hazardHot: 0xff7a3d,
    /** 命中火花：金色。 */
    spark: 0xffd166,
    /** 技能特效：斩=月白、御剑=青、爆发=金。 */
    slash: 0xf4f8ff,
    dash: 0x7fe8dc,
    burst: 0xffd166,
    /** 灯光：冷色主光 + 暖色补光。 */
    hemiSky: 0x8a9bd8,
    hemiGround: 0x1a1420,
    keyLight: 0xdfe8ff,
    rimLight: 0xffb066,
} as const;

/** 阴影范围：罩住整个擂台（半径 10）。 */
export const SHADOW = { mapSize: 1024, extent: 11, far: 60 } as const;

/** 像素比上限：高分屏再高只烧 GPU。 */
export const MAX_PIXEL_RATIO = 2;
