/**
 * render · 像素精灵表
 *
 * 定位：用 ASCII 字符网格定义像素画，渲染层按 1 像素 = 1 个低分辨率像素绘制。
 *       不依赖任何图片资源，改颜色 / 改造型只改这里的字符串与调色板。
 *
 * 约定：'.' 表示透明；其余字符在对应调色板里查颜色。
 */
import { ROOTS, type RootId } from "../kernel/index.ts";

/** 像素精灵：等宽字符串数组 + 字符 → 颜色表。 */
export interface PixelSprite {
    rows: string[];
    palette: Record<string, string>;
}

/** 小修士基础造型：12×12 像素。H 灵根帽 / s 皮肤 / k 眼睛 / c 法袍 / G 腰带 / b 靴子。 */
const PLAYER_ROWS = [
    "....HHHH....",
    "...HHHHHH...",
    "..HHssssHH..",
    "..HssssssH..",
    "..HskssksH..",
    "..HssssssH..",
    "...cccccc...",
    "..cccccccc..",
    "..ccGGGGcc..",
    "..cccccccc..",
    "...cc..cc...",
    "...bb..bb...",
];

/** 按法袍配色与灵根缓存的修士精灵，避免每帧重建调色板对象。 */
const playerSpriteCache = new Map<string, PixelSprite>();

/**
 * 取一名小修士的像素精灵：
 * 帽子主色随灵根（一眼区分术法系别），法袍主色随玩家配色（区分同局修士）。
 */
export function playerSprite(color: string, rootId: RootId): PixelSprite {
    const key = `${color}:${rootId}`;
    const cached = playerSpriteCache.get(key);
    if (cached) return cached;
    const sprite: PixelSprite = {
        rows: PLAYER_ROWS,
        palette: {
            H: ROOTS[rootId].color,
            s: "#f2c9a0",
            k: "#2a1b3d",
            c: color,
            G: ROOTS[rootId].accent,
            b: "#5a3524",
        },
    };
    playerSpriteCache.set(key, sprite);
    return sprite;
}

/** 灵草：8×8 像素。g 深叶 / G 浅叶 / Y 花苞 / W 高光。 */
export const GRASS_SPRITE: PixelSprite = {
    rows: [
        "...gg...",
        "..gGGg..",
        ".gGgGgG.",
        ".gGYYGg.",
        ".gGYWYg.",
        "..gYYg..",
        "...GG...",
        "...gg...",
    ],
    palette: {
        g: "#2f7d3b",
        G: "#7ec850",
        Y: "#ffe066",
        W: "#fff3b0",
    },
};

/**
 * 画一个像素精灵：以 (centerX, centerY) 为中心，每字符画 1×1 像素。
 * flipX 为 true 时水平镜像（角色朝左走）。
 */
export function drawSprite(
    ctx: CanvasRenderingContext2D,
    sprite: PixelSprite,
    centerX: number,
    centerY: number,
    flipX: boolean
): void {
    const height = sprite.rows.length;
    const width = sprite.rows[0].length;

    ctx.save();
    ctx.translate(Math.round(centerX), Math.round(centerY));
    if (flipX) ctx.scale(-1, 1);

    const startX = -Math.floor(width / 2);
    const startY = -Math.floor(height / 2);
    for (let row = 0; row < height; row += 1) {
        const line = sprite.rows[row];
        for (let col = 0; col < width; col += 1) {
            const ch = line[col];
            if (ch === ".") continue;
            ctx.fillStyle = sprite.palette[ch];
            ctx.fillRect(startX + col, startY + row, 1, 1);
        }
    }
    ctx.restore();
}
