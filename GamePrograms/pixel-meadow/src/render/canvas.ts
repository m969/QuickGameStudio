/**
 * render · Canvas2D 像素场景
 *
 * 定位：五层架构里唯一碰渲染 API 的地方（TEMPLATE-SPEC §3）。
 *       所有内容先画到一块低分辨率离屏画布（短边 180 像素），再以最近邻整数倍放大到主画布：
 *       得到清晰的像素格、无抗锯齿，且逻辑坐标始终是整数像素。
 *
 * 输入：
 *   createScene(canvas)                 拿到上下文与像素缓冲区
 *   scene.render(vm)                    每帧按视图数据作画
 *   scene.pickGround(clientX, clientY)  屏幕坐标 → 地面世界点（反投影，复用 present 的 screenToWorld）
 *   scene.resize(width, height)
 *
 * 副作用：持有 2D 上下文、改写主画布位图尺寸与低分辨率缓冲；静态背景缓存按虚拟尺寸复用。
 */
import { pixelVirtualSize, projectionFor, screenToWorld, type ViewModel } from "../present/presenter.ts";
import { PALETTE } from "./palette.ts";
import { PICKUP_SPRITE, PLAYER_SPRITE, drawSprite } from "./sprites.ts";

export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel): void;
    pickGround(clientX: number, clientY: number): { x: number; z: number } | null;
    dispose(): void;
}

/** 创建 2D 像素场景句柄。 */
export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;

    /** 低分辨率离屏画布：所有游戏元素先画到这里。 */
    const low = document.createElement("canvas");
    const lowCtx = low.getContext("2d") as CanvasRenderingContext2D;

    /** 静态背景缓存：只在虚拟分辨率变化时重画一次。 */
    const bgCanvas = document.createElement("canvas");
    const bgCtx = bgCanvas.getContext("2d") as CanvasRenderingContext2D;
    let bgKey = "";

    /** 当前虚拟像素尺寸。 */
    let virtualWidth = 180;
    let virtualHeight = 180;

    function resize(nextWidth: number, nextHeight: number): void {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(nextWidth * dpr);
        canvas.height = Math.round(nextHeight * dpr);

        const virtual = pixelVirtualSize(nextWidth, nextHeight);
        virtualWidth = virtual.width;
        virtualHeight = virtual.height;
        bgKey = "";
    }

    function render(vm: ViewModel): void {
        if (low.width !== vm.width || low.height !== vm.height) {
            low.width = vm.width;
            low.height = vm.height;
            bgKey = "";
        }

        const key = `${vm.width}x${vm.height}`;
        if (bgKey !== key) {
            bgKey = key;
            bgCanvas.width = vm.width;
            bgCanvas.height = vm.height;
            drawBackground(bgCtx, vm);
        }

        lowCtx.imageSmoothingEnabled = false;
        lowCtx.clearRect(0, 0, vm.width, vm.height);
        lowCtx.drawImage(bgCanvas, 0, 0);
        drawPickup(lowCtx, vm);
        drawPlayer(lowCtx, vm);
        drawSparks(lowCtx, vm);

        present(ctx, canvas, low, vm);
    }

    function pickGround(clientX: number, clientY: number): { x: number; z: number } | null {
        const rect = canvas.getBoundingClientRect();
        const scale = presentScale(canvas, virtualWidth, virtualHeight);
        const offsetX = Math.floor((canvas.width - virtualWidth * scale) / 2);
        const offsetY = Math.floor((canvas.height - virtualHeight * scale) / 2);
        const deviceX = (clientX - rect.left) * (canvas.width / rect.width);
        const deviceY = (clientY - rect.top) * (canvas.height / rect.height);
        const virtualX = (deviceX - offsetX) / scale;
        const virtualY = (deviceY - offsetY) / scale;
        return screenToWorld(projectionFor(virtualWidth, virtualHeight), virtualX, virtualY);
    }

    function dispose(): void {
        // Canvas2D 没有需要显式释放的 GPU 资源；接口保留是为了与 3D 模板对齐。
    }

    return { resize, render, pickGround, dispose };
}

/** 把低分辨率画布以整数倍最近邻放大并居中到主画布，四周留黑。 */
function presentScale(canvas: HTMLCanvasElement, width: number, height: number): number {
    const scale = Math.floor(Math.min(canvas.width / width, canvas.height / height));
    return Math.max(1, scale);
}

function present(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    low: HTMLCanvasElement,
    vm: ViewModel
): void {
    const scale = presentScale(canvas, vm.width, vm.height);
    const drawWidth = vm.width * scale;
    const drawHeight = vm.height * scale;
    const offsetX = Math.floor((canvas.width - drawWidth) / 2);
    const offsetY = Math.floor((canvas.height - drawHeight) / 2);

    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = PALETTE.letterbox;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(low, offsetX, offsetY, drawWidth, drawHeight);
}

/** 确定性 2D 哈希：给每个 4×4 区块分配稳定纹理，不使用随机源。 */
function blockHash(x: number, y: number): number {
    let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 静态背景：4×4 像素块拼出草地、圆形土地与石边。 */
function drawBackground(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    const block = 4;
    const cx = vm.width / 2;
    const cy = vm.height / 2;
    const radius = vm.arenaRadius;

    for (let by = 0; by < vm.height; by += block) {
        for (let bx = 0; bx < vm.width; bx += block) {
            const h = blockHash(bx / block, by / block);
            const px = bx + block / 2;
            const py = by + block / 2;
            const dist = Math.hypot(px - cx, py - cy);

            if (dist > radius + 2) {
                // 外圈草地：三档绿色随机斑块 + 少量花点
                ctx.fillStyle = h < 0.5 ? PALETTE.grassA : h < 0.82 ? PALETTE.grassB : PALETTE.grassC;
                ctx.fillRect(bx, by, block, block);
                if (h > 0.94) {
                    ctx.fillStyle = PALETTE.flower;
                    ctx.fillRect(bx + 1, by + 1, 1, 1);
                }
            } else if (dist > radius - 2) {
                // 场地石边
                ctx.fillStyle = h < 0.5 ? PALETTE.stoneDark : PALETTE.stoneLight;
                ctx.fillRect(bx, by, block, block);
            } else {
                // 场地内部土地：三档土色 + 零散碎石
                ctx.fillStyle = h < 0.45 ? PALETTE.pathA : h < 0.82 ? PALETTE.pathB : PALETTE.pathC;
                ctx.fillRect(bx, by, block, block);
                if (h > 0.9) {
                    ctx.fillStyle = PALETTE.pebble;
                    ctx.fillRect(bx + 1, by + 2, 2, 1);
                }
            }
        }
    }
}

/** 目标：像素金币，带上下浮动与脉冲闪点。 */
function drawPickup(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    const bob = Math.round((vm.pickup.pulse - 1) * 10);
    const x = Math.round(vm.pickup.x);
    const y = Math.round(vm.pickup.y) + bob;
    drawSprite(ctx, PICKUP_SPRITE, x, y, false);

    if (vm.pickup.pulse > 1.05) {
        ctx.fillStyle = PALETTE.sparkA;
        ctx.fillRect(x - 5, y + 1, 1, 1);
        ctx.fillRect(x + 4, y - 2, 1, 1);
    }
}

/** 主角：像素小旅人，行走时上下浮动 1 像素，按最后一次水平位移朝向左右翻转。 */
function drawPlayer(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    const x = Math.round(vm.player.x);
    const y = Math.round(vm.player.y);
    const walkStep = vm.player.moving ? Math.floor(vm.time * 12) % 2 : 0;

    // 阴影
    ctx.fillStyle = PALETTE.shadow;
    ctx.fillRect(x - 4, y + 4, 8, 2);

    drawSprite(ctx, PLAYER_SPRITE, x, y - 2 - walkStep, vm.player.facingLeft);
}

/** 火花：1~2 像素的小方块，暖金 / 青绿交替。 */
function drawSparks(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    for (let i = 0; i < vm.sparkCount; i += 1) {
        const spark = vm.sparks[i];
        const size = Math.max(1, Math.round(spark.size));
        ctx.fillStyle = i % 2 === 0 ? PALETTE.sparkA : PALETTE.sparkB;
        ctx.fillRect(Math.round(spark.x), Math.round(spark.y), size, size);
    }
}
