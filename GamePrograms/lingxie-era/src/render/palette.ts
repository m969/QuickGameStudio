/**
 * render · 配色与渲染常量
 *
 * 定位：渲染层唯一的视觉参数落点（颜色、阴影范围、像素比上限、特效颜色映射）。
 *       数值不写进场景代码里，换风格只改这里。
 * 视觉方向：墨青仙山 + 青铜机关 + 青蓝灵能光带（古风机关 × 灵能科技）。
 */
import type { SparkTone } from "../present/presenter.ts";

export const PALETTE = {
    background: "#0a0f17",
    fog: "#0a0f17",
    ground: 0x131b26,
    gridMajor: 0x2b3b4f,
    gridMinor: 0x1c2836,
    border: 0x1b2634,
    path: 0x1c3340,
    hubPlatform: 0x252d3a,
    hubPillar: 0x6e6046,
    hubGold: 0xd8b45c,
    hubGlow: 0x4dd0e1,
    riftGround: 0x101520,
    riftRing: 0x8b6ee8,
    riftCrystal: 0x5d4ba8,
    beacon: 0xb794f6,
    player: 0x4dd0e1,
    playerEmissive: 0x0b3b42,
    skin: 0xe8d6bd,
    remoteColors: [0xf0a35e, 0xb794f6, 0x3ecf8e, 0xff8fa3, 0xffd166],
    monsterNeutral: 0x5a6478,
    monsterGolem: 0x8c7450,
    monsterWraith: 0x7d63d8,
    monsterEyeRed: 0xef6f7b,
    monsterEyeCyan: 0x7fe7ff,
    monsterCoreGold: 0xffd166,
    bossBody: 0x3a3f52,
    bossCore: 0xffa94d,
    spiritNode: 0x4dd0e1,
    richNode: 0xd8b45c,
    sword: 0x9af0f7,
    swarm: 0xffd166,
    targetRing: 0xffd166,
    hemiSky: 0x9fc4ff,
    hemiGround: 0x10161f,
    sun: 0xffffff,
} as const;

/** 火花色调 → 十六进制颜色（CSS 字符串可被 three.Color 直接吃）。 */
export const SPARK_COLORS: Record<SparkTone, string> = {
    cyan: "#4dd0e1",
    purple: "#b794f6",
    green: "#3ecf8e",
    gold: "#ffd166",
    red: "#ef6f7b",
};

/** 光环类型 → 颜色。 */
export const RING_COLORS: Record<string, string> = {
    heal: "#3ecf8e",
    levelup: "#ffd166",
    tide: "#b794f6",
    boss: "#ffa94d",
    bossDown: "#ffd166",
    death: "#ef6f7b",
    gather: "#4dd0e1",
};

/** 阴影参数。范围罩住整张地图，避免边缘物体影子被截断。 */
export const SHADOW = { mapSize: 2048, extent: 36, far: 130 } as const;

/** 像素比上限：高分屏再高只烧 GPU，观感提升很小。 */
export const MAX_PIXEL_RATIO = 2;

/** 投射物实例池容量（对象池，不随事件无限增长）。 */
export const MAX_PROJECTILES = 64;
