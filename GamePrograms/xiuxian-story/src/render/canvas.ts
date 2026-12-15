/**
 * render · 背景画面
 *
 * 定位：只画"气氛"——云海、山影、夜雾。不用图片资源，纯 Canvas2D 程序化绘制，
 *       所以这本短篇没有任何美术依赖就能跑起来；以后换成立绘/背景图只改这个文件。
 *
 * 输入：createScene(canvas) → { resize, render(vm) }
 * 副作用：持有 2D 上下文并每帧重绘（很便宜，只有几十个图形）。
 */
import type { ViewModel } from "../present/presenter.ts";

export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel): void;
}

/**
 * 章节 → 背景图（public/art/，Krita + KritaPilot 画的 1600×900 夜景）。
 * 没配图（或图还没加载完）就回退到下面的程序化山影，所以删掉图游戏也能跑。
 */
const BACKDROPS: Record<string, string> = {
    ch1: "art/yunhai-shanmen.png",
    ch2: "art/gujing-yese.png",
    ch3: "art/gujing-yese.png",
};

const backdropImages = new Map<string, HTMLImageElement>();

/** 取章节背景图；未加载好返回 null（调用方回退）。 */
function backdropFor(chapterId: string): HTMLImageElement | null {
    const file = BACKDROPS[chapterId];
    if (!file) return null;

    let image = backdropImages.get(file);
    if (!image) {
        image = new Image();
        image.src = `${import.meta.env.BASE_URL}${file}`;
        backdropImages.set(file, image);
    }
    return image.complete && image.naturalWidth > 0 ? image : null;
}

/** 等比铺满（cover）：不拉变形，多出来的裁掉。 */
function drawCover(g: CanvasRenderingContext2D, image: HTMLImageElement, width: number, height: number): void {
    const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
    const drawWidth = image.naturalWidth * scale;
    const drawHeight = image.naturalHeight * scale;
    g.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
}

export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("当前环境不支持 Canvas 2D");

    let width = 0;
    let height = 0;

    function resize(nextWidth: number, nextHeight: number): void {
        width = nextWidth;
        height = nextHeight;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.max(1, Math.round(width * dpr));
        canvas.height = Math.max(1, Math.round(height * dpr));
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
        ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function render(vm: ViewModel): void {
        const g = ctx!;

        // 有章节背景图就画图（Krita 画的夜景），没有就走下面的程序化绘制。
        const backdrop = backdropFor(vm.chapterId);
        if (backdrop) {
            drawCover(g, backdrop, width, height);
            return;
        }

        // 夜空：上深下浅的墨蓝。
        const sky = g.createLinearGradient(0, 0, 0, height);
        sky.addColorStop(0, "#070b12");
        sky.addColorStop(0.55, "#0e1622");
        sky.addColorStop(1, "#16202e");
        g.fillStyle = sky;
        g.fillRect(0, 0, width, height);

        // 远山：两层剪影，随章节（vm.chapterTitle）换一点位置，算是"换场景"的最低成本做法。
        const shift = (vm.nodeId.charCodeAt(vm.nodeId.length - 1) || 0) % 7;
        drawRidge(g, height * 0.62, 90 + shift * 4, "#0d1622");
        drawRidge(g, height * 0.72, 60 + shift * 3, "#0a111b");

        // 云海：几条缓慢横移的雾带。
        for (let i = 0; i < 4; i += 1) {
            const y = height * (0.5 + i * 0.07);
            const drift = (vm.history.length * 6 + i * 37) % (width + 400);
            g.fillStyle = `rgba(150, 180, 220, ${0.03 + i * 0.008})`;
            g.beginPath();
            g.ellipse(drift - 200, y, 380, 26 + i * 6, 0, 0, Math.PI * 2);
            g.fill();
        }

        // 井口/月光：结局时亮一点。
        const glow = vm.ending ? 0.22 : 0.1;
        const moon = g.createRadialGradient(width / 2, height * 0.3, 0, width / 2, height * 0.3, height * 0.42);
        moon.addColorStop(0, `rgba(190, 215, 255, ${glow})`);
        moon.addColorStop(1, "rgba(190, 215, 255, 0)");
        g.fillStyle = moon;
        g.fillRect(0, 0, width, height);
    }

    return { resize, render };
}

/** 一道山脊剪影：用正弦叠加出起伏，纯确定性（不随机）。 */
function drawRidge(g: CanvasRenderingContext2D, baseY: number, amplitude: number, color: string): void {
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(0, baseY);
    for (let x = 0; x <= 1440; x += 12) {
        const t = x / 1440;
        const y = baseY - Math.sin(t * 5.3) * amplitude - Math.sin(t * 11.7 + 1.3) * amplitude * 0.35;
        g.lineTo(x, y);
    }
    g.lineTo(1440, baseY + 400);
    g.lineTo(0, baseY + 400);
    g.closePath();
    g.fill();
}
