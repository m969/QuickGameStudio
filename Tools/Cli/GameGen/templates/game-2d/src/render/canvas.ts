/**
 * render · Canvas2D 场景
 *
 * 定位：五层架构里唯一碰渲染 API 的地方（TEMPLATE-SPEC §3）。
 *       2D 模板用 Canvas2D，3D 模板用 three——同一层，两套实现。
 *
 * 输入：
 *   createScene(canvas)                 拿到上下文并做 DPR 适配
 *   scene.render(vm)                    每帧按视图数据作画
 *   scene.pickGround(clientX, clientY)  屏幕坐标 → 地面世界点（反投影，复用 present 的 screenToWorld）
 *   scene.resize(width, height)
 *
 * 副作用：持有 2D 上下文、改写画布位图尺寸。
 */
import { projectionFor, screenToWorld, type ViewModel } from "../present/presenter.ts";
import { PALETTE } from "./palette.ts";

export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel): void;
    pickGround(clientX: number, clientY: number): { x: number; z: number } | null;
    dispose(): void;
}

/** 创建 2D 场景句柄。 */
export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;

    /** CSS 像素尺寸，pickGround 反投影要用。 */
    let width = 0;
    let height = 0;

    function resize(nextWidth: number, nextHeight: number): void {
        width = nextWidth;
        height = nextHeight;

        // 位图按 DPR 放大，再把坐标系缩放回 CSS 像素，绘制代码不用关心高分屏。
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(nextWidth * dpr);
        canvas.height = Math.round(nextHeight * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function render(vm: ViewModel): void {
        drawBackground(ctx, vm);
        drawArena(ctx, vm);
        drawPickup(ctx, vm);
        drawPlayer(ctx, vm);
        drawSparks(ctx, vm);
    }

    function pickGround(clientX: number, clientY: number): { x: number; z: number } | null {
        const rect = canvas.getBoundingClientRect();
        return screenToWorld(projectionFor(width, height), clientX - rect.left, clientY - rect.top);
    }

    function dispose(): void {
        // Canvas2D 没有需要显式释放的 GPU 资源；接口保留是为了与 3D 模板对齐。
    }

    return { resize, render, pickGround, dispose };
}

/** 底色 + 方形网格：与场地圆圈一起给出尺度感。 */
function drawBackground(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    ctx.fillStyle = PALETTE.background;
    ctx.fillRect(0, 0, vm.width, vm.height);

    const projection = projectionFor(vm.width, vm.height);
    const step = projection.scale;

    ctx.strokeStyle = PALETTE.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    // +0.5 让 1px 线落在像素中心，避免发虚。
    for (let x = projection.centerX % step; x < vm.width; x += step) {
        ctx.moveTo(Math.round(x) + 0.5, 0);
        ctx.lineTo(Math.round(x) + 0.5, vm.height);
    }
    for (let y = projection.centerY % step; y < vm.height; y += step) {
        ctx.moveTo(0, Math.round(y) + 0.5);
        ctx.lineTo(vm.width, Math.round(y) + 0.5);
    }
    ctx.stroke();
}

/** 场地边界与内圈同心圆。 */
function drawArena(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    const projection = projectionFor(vm.width, vm.height);

    ctx.strokeStyle = PALETTE.arenaLine;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(projection.centerX, projection.centerY, vm.arenaRadius, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = PALETTE.arenaRing;
    ctx.lineWidth = 1;
    for (let ring = 1; ring <= 3; ring += 1) {
        ctx.beginPath();
        ctx.arc(projection.centerX, projection.centerY, (vm.arenaRadius * ring) / 4, 0, Math.PI * 2);
        ctx.stroke();
    }
}

/** 目标：脉动光晕 + 缓慢自转的方块。 */
function drawPickup(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    const radius = vm.pickup.radius;

    ctx.save();
    ctx.translate(vm.pickup.x, vm.pickup.y);

    ctx.fillStyle = PALETTE.pickupGlow;
    ctx.beginPath();
    ctx.arc(0, 0, radius * 2.1 * vm.pickup.pulse, 0, Math.PI * 2);
    ctx.fill();

    ctx.rotate((vm.pickup.pulse - 1) * 2);
    ctx.fillStyle = PALETTE.pickup;
    ctx.fillRect(-radius, -radius, radius * 2, radius * 2);

    ctx.restore();
}

/** 主角：旋转方块（朝向来自内核 heading）+ 外圈。 */
function drawPlayer(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    const half = vm.player.size / 2;

    ctx.save();
    ctx.translate(vm.player.x, vm.player.y);
    ctx.rotate(-vm.player.heading);

    ctx.strokeStyle = PALETTE.playerRing;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, 0, half * 1.5, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = PALETTE.player;
    ctx.beginPath();
    ctx.roundRect(-half, -half, half * 2, half * 2, half * 0.35);
    ctx.fill();

    ctx.restore();
}

/** 火花：尺寸随剩余寿命缩小，代替透明度渐隐（少一次状态切换）。 */
function drawSparks(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    ctx.fillStyle = PALETTE.spark;
    for (let i = 0; i < vm.sparkCount; i += 1) {
        const spark = vm.sparks[i];
        ctx.beginPath();
        ctx.arc(spark.x, spark.y, spark.size, 0, Math.PI * 2);
        ctx.fill();
    }
}
