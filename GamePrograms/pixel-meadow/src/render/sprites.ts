/**
 * render · 像素精灵表
 *
 * 定位：用 ASCII 字符网格定义像素画，渲染层按 1 像素 = 1 个低分辨率像素绘制。
 *       不依赖任何图片资源，改颜色 / 改造型只改这里的字符串与调色板。
 *
 * 约定：'.' 表示透明；其余字符在对应调色板里查颜色。
 */

/** 像素精灵：等宽字符串数组 + 字符 → 颜色表。 */
export interface PixelSprite {
    rows: string[];
    palette: Record<string, string>;
}

/** 主角小旅人：12×12 像素。H 草帽 / s 皮肤 / k 眼睛 / c 披风 / G 腰带 / b 靴子。 */
export const PLAYER_SPRITE: PixelSprite = {
    rows: [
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
    ],
    palette: {
        H: "#e8b84b",
        s: "#f2c9a0",
        k: "#2a1b3d",
        c: "#2f9e6e",
        G: "#ffe066",
        b: "#6b3f2a",
    },
};

/** 目标金币 / 星屑：8×8 像素。y 描边 / Y 主色 / W 高光。 */
export const PICKUP_SPRITE: PixelSprite = {
    rows: [
        "...yy...",
        "..yYYy..",
        ".yYWWYy.",
        ".yYWWYy.",
        ".yYWWYy.",
        "..yYYy..",
        "...yy...",
        "........",
    ],
    palette: {
        y: "#d98c1f",
        Y: "#ffd166",
        W: "#fff3b0",
    },
};

/**
 * 画一个像素精灵：以 (centerX, centerY) 为中心，每字符画 1×1 像素。
 * flipX 为 true 时水平镜像（主角朝左走）。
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
