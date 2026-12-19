/**
 * render · Canvas2D 场景
 *
 * 定位：五层架构里唯一碰渲染 API 的地方（TEMPLATE-SPEC §3）。
 *       负责背景、棋盘六边形格、双方边带、棋子、悬停落子预览、最后一手、胜利连通高亮、落子/交换动画。
 * 投影与拾取几何都在 present/presenter.ts 里（layoutFor / cellCenter / screenToCell），
 *       这里只调用，不另写一套坐标换算。
 *
 * 输入：createScene(canvas) / scene.render(vm) / scene.pickCell(clientX, clientY) / scene.resize(w,h)
 * 副作用：持有 2D 上下文与画布位图。
 */
import { cellCenter, screenToCell, type HexLayout, type ViewModel } from "../present/presenter.ts";
import { PALETTE } from "./palette.ts";

export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel): void;
    /** 屏幕坐标 → 六边形格子索引；空白处返回 null。 */
    pickCell(clientX: number, clientY: number): number | null;
    dispose(): void;
}

/** 创建 2D 场景句柄。 */
export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
    let lastLayout: HexLayout | null = null;

    function resize(nextWidth: number, nextHeight: number): void {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(nextWidth * dpr);
        canvas.height = Math.round(nextHeight * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function render(vm: ViewModel): void {
        lastLayout = vm.layout;
        drawBackground(ctx, vm);
        drawSideBands(ctx, vm);
        drawTiles(ctx, vm);
        drawHoverGhost(ctx, vm);
        drawStones(ctx, vm);
        drawWinPath(ctx, vm);
        drawLastMove(ctx, vm);
        drawAnimations(ctx, vm);
    }

    function pickCell(clientX: number, clientY: number): number | null {
        if (!lastLayout) return null;
        const rect = canvas.getBoundingClientRect();
        return screenToCell(lastLayout, clientX - rect.left, clientY - rect.top);
    }

    function dispose(): void {
        // Canvas2D 没有显式 GPU 资源需要释放。
    }

    return { resize, render, pickCell, dispose };
}

/** 棋盘（所有格子中心）的几何中心像素坐标。 */
function boardCenter(layout: HexLayout): { x: number; y: number } {
    const n = layout.size;
    return {
        x: layout.originX + Math.sqrt(3) * layout.radius * (0.75 * (n - 1)),
        y: layout.originY + layout.radius * 1.5 * ((n - 1) / 2),
    };
}

/** 画背景渐变与柔和光晕。 */
function drawBackground(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    const gradient = ctx.createLinearGradient(0, 0, 0, vm.height);
    gradient.addColorStop(0, PALETTE.backgroundTop);
    gradient.addColorStop(1, PALETTE.backgroundBottom);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, vm.width, vm.height);

    const center = boardCenter(vm.layout);
    const radius = Math.max(vm.width, vm.height) * 0.62;
    const cool = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, radius);
    cool.addColorStop(0, PALETTE.glowCool);
    cool.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = cool;
    ctx.fillRect(0, 0, vm.width, vm.height);

    const warm = ctx.createRadialGradient(center.x + vm.width * 0.18, center.y + vm.height * 0.2, 0, center.x, center.y, radius * 0.72);
    warm.addColorStop(0, PALETTE.glowWarm);
    warm.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = warm;
    ctx.fillRect(0, 0, vm.width, vm.height);
}

/** 给一个六边形描路径（pointy-top：顶点朝上）。 */
function traceHexagon(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number): void {
    ctx.beginPath();
    for (let i = 0; i < 6; i += 1) {
        const angle = -Math.PI / 2 + (i * Math.PI) / 3;
        const px = x + Math.cos(angle) * radius;
        const py = y + Math.sin(angle) * radius;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
    }
    ctx.closePath();
}

/** 取棋盘某一条边上的格子中心点（top/bottom 是黑方目标边，left/right 是白方目标边）。 */
function boundaryPoints(layout: HexLayout, side: "top" | "bottom" | "left" | "right"): Array<{ x: number; y: number }> {
    const n = layout.size;
    const points: Array<{ x: number; y: number }> = [];
    for (let step = 0; step < n; step += 1) {
        const index =
            side === "top" ? step : side === "bottom" ? (n - 1) * n + step : side === "left" ? step * n : step * n + (n - 1);
        points.push(cellCenter(layout, index));
    }
    return points;
}

/** 画四条目标边带：上/下青色（黑方），左/右金色（白方）。 */
function drawSideBands(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    const layout = vm.layout;
    const center = boardCenter(layout);
    const radius = layout.radius;
    const lineWidth = Math.max(2.5, Math.min(5.5, radius * 0.11));

    const drawSide = (side: "top" | "bottom" | "left" | "right", color: string, glow: string): void => {
        const points = boundaryPoints(layout, side);
        const first = points[0];
        const last = points[points.length - 1];
        const dx = last.x - first.x;
        const dy = last.y - first.y;
        const length = Math.hypot(dx, dy) || 1;
        const dirX = dx / length;
        const dirY = dy / length;
        let nx = -dirY;
        let ny = dirX;
        const midX = (first.x + last.x) / 2;
        const midY = (first.y + last.y) / 2;
        // 法线朝远离棋盘中心的一侧。
        if (nx * (midX - center.x) + ny * (midY - center.y) < 0) {
            nx = -nx;
            ny = -ny;
        }
        const offset = radius + lineWidth * 0.5 + 4;
        const extension = radius * 0.42;
        const x1 = first.x + nx * offset - dirX * extension;
        const y1 = first.y + ny * offset - dirY * extension;
        const x2 = last.x + nx * offset + dirX * extension;
        const y2 = last.y + ny * offset + dirY * extension;

        ctx.save();
        ctx.lineCap = "round";
        ctx.shadowColor = glow;
        ctx.shadowBlur = Math.max(8, radius * 0.28);
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.9;
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.restore();
    };

    drawSide("top", PALETTE.blackEdge, PALETTE.blackGlow);
    drawSide("bottom", PALETTE.blackEdge, PALETTE.blackGlow);
    drawSide("left", PALETTE.whiteEdge, PALETTE.whiteGlow);
    drawSide("right", PALETTE.whiteEdge, PALETTE.whiteGlow);
}

/** 画所有六边形格子底块，并高亮悬停空点。 */
function drawTiles(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    const layout = vm.layout;
    const n = layout.size;
    const total = n * n;
    const radius = layout.radius * 0.93;
    const canHover = vm.board.phase === "playing" && vm.hoverCell !== null;
    const baseStroke = Math.max(1, layout.radius * 0.028);
    const hoverStroke = Math.max(1.5, layout.radius * 0.06);

    for (let index = 0; index < total; index += 1) {
        const center = cellCenter(layout, index);
        const row = Math.floor(index / n);
        const col = index % n;
        traceHexagon(ctx, center.x, center.y, radius);
        ctx.fillStyle = (row + col) % 2 === 0 ? PALETTE.tileFill : PALETTE.tileFillAlt;
        ctx.fill();

        const hovered = canHover && vm.hoverCell === index && vm.board.cells[index] === 0;
        ctx.strokeStyle = hovered ? PALETTE.tileStrokeHover : PALETTE.tileStroke;
        ctx.lineWidth = hovered ? hoverStroke : baseStroke;
        ctx.stroke();
        if (hovered) {
            ctx.fillStyle = PALETTE.tileHover;
            ctx.fill();
        }
    }
}

/** 画悬停时的半透明落子预览。 */
function drawHoverGhost(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    if (vm.board.phase !== "playing" || vm.hoverCell === null) return;
    if (vm.board.cells[vm.hoverCell] !== 0) return;
    const center = cellCenter(vm.layout, vm.hoverCell);
    ctx.save();
    ctx.globalAlpha = 0.42;
    drawStoneBody(ctx, center.x, center.y, vm.layout.radius * 0.7, vm.board.turn, false);
    ctx.restore();
}

/** 画全部已落棋子（带阴影与高光）。 */
function drawStones(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    const layout = vm.layout;
    const radius = layout.radius * 0.7;
    const cells = vm.board.cells;
    for (let index = 0; index < cells.length; index += 1) {
        const color = cells[index];
        if (color !== 1 && color !== 2) continue;
        const center = cellCenter(layout, index);
        drawStoneBody(ctx, center.x, center.y, radius, color, true);
    }
}

/** 单颗棋子的球面渐变 + 边光 + 高光。 */
function drawStoneBody(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: number, shadow: boolean): void {
    ctx.save();
    if (shadow) {
        ctx.shadowColor = PALETTE.shadow;
        ctx.shadowBlur = radius * 0.45;
        ctx.shadowOffsetY = radius * 0.16;
    }

    const gradient = ctx.createRadialGradient(
        x - radius * 0.34,
        y - radius * 0.4,
        radius * 0.08,
        x,
        y,
        radius * 1.04
    );
    if (color === 1) {
        gradient.addColorStop(0, PALETTE.blackStoneLight);
        gradient.addColorStop(0.45, PALETTE.blackStoneMid);
        gradient.addColorStop(1, PALETTE.blackStoneDark);
    } else {
        gradient.addColorStop(0, PALETTE.whiteStoneLight);
        gradient.addColorStop(0.55, PALETTE.whiteStoneMid);
        gradient.addColorStop(1, PALETTE.whiteStoneDark);
    }
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();

    // 阴影只作用于球体本身
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    // 边光
    ctx.strokeStyle = color === 1 ? PALETTE.blackStoneRim : PALETTE.whiteStoneRim;
    ctx.lineWidth = Math.max(1.2, radius * 0.085);
    ctx.globalAlpha *= 0.82;
    ctx.beginPath();
    ctx.arc(x, y, radius * 0.97, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha /= 0.82;

    // 左上内高光弧
    ctx.strokeStyle = color === 1 ? "rgba(154, 240, 247, 0.28)" : "rgba(255, 255, 255, 0.68)";
    ctx.lineWidth = Math.max(1, radius * 0.045);
    ctx.beginPath();
    ctx.arc(x, y, radius * 0.72, Math.PI * 1.06, Math.PI * 1.74);
    ctx.stroke();

    // 高光点
    ctx.fillStyle = color === 1 ? "rgba(200, 240, 250, 0.32)" : "rgba(255, 255, 255, 0.78)";
    ctx.beginPath();
    ctx.ellipse(x - radius * 0.32, y - radius * 0.36, radius * 0.22, radius * 0.13, -0.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
}

/** 胜利时沿获胜路径画一条带呼吸光效的发光连线。 */
function drawWinPath(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    const { phase, winPath, winner } = vm.board;
    if (phase !== "over" || winPath.length < 2 || (winner !== 1 && winner !== 2)) return;
    const layout = vm.layout;
    const color = winner === 1 ? PALETTE.blackEdge : PALETTE.whiteEdge;
    const pulse = 0.78 + Math.sin(vm.time * 4.2) * 0.16;
    const points = winPath.map((index) => cellCenter(layout, index));

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.shadowColor = color;
    ctx.shadowBlur = Math.max(12, layout.radius * 0.55);
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.86 * pulse;
    ctx.lineWidth = layout.radius * 0.26;
    tracePolyline(ctx, points);
    ctx.stroke();

    ctx.shadowBlur = 0;
    ctx.strokeStyle = PALETTE.winInner;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = Math.max(1.5, layout.radius * 0.075);
    tracePolyline(ctx, points);
    ctx.stroke();
    ctx.restore();
}

function tracePolyline(ctx: CanvasRenderingContext2D, points: Array<{ x: number; y: number }>): void {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i].x, points[i].y);
}

/** 在最后一手落子处画一个小标记。 */
function drawLastMove(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    const lastMove = vm.board.lastMove;
    if (lastMove === null) return;
    const center = cellCenter(vm.layout, lastMove);
    const radius = Math.max(2.4, vm.layout.radius * 0.15);
    ctx.save();
    ctx.fillStyle = PALETTE.lastMove;
    ctx.strokeStyle = PALETTE.lastMoveDark;
    ctx.lineWidth = Math.max(1, radius * 0.25);
    ctx.beginPath();
    ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
}

/** 落子弹出环 / 交换闪环。 */
function drawAnimations(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    const layout = vm.layout;
    const radius = layout.radius;

    for (const animation of vm.animations) {
        const progress = Math.min(1, Math.max(0, 1 - animation.life / animation.maxLife));
        const alpha = Math.max(0, 1 - progress);

        if (animation.kind === "place" && animation.index >= 0) {
            const center = cellCenter(layout, animation.index);
            const color = animation.color === 2 ? PALETTE.whiteEdge : PALETTE.blackEdge;
            const glow = animation.color === 2 ? PALETTE.whiteGlow : PALETTE.blackGlow;
            ctx.save();
            ctx.globalAlpha = alpha * 0.85;
            ctx.strokeStyle = color;
            ctx.shadowColor = glow;
            ctx.shadowBlur = 14;
            ctx.lineWidth = Math.max(1.2, radius * 0.11 * alpha + 1);
            ctx.beginPath();
            ctx.arc(center.x, center.y, radius * (0.55 + progress * 0.95), 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
            continue;
        }

        if (animation.kind === "swap" && vm.board.lastMove !== null) {
            const center = cellCenter(layout, vm.board.lastMove);
            const ringRadius = radius * (0.7 + progress * 1.7);
            ctx.save();
            ctx.lineCap = "round";
            ctx.lineWidth = Math.max(1.5, radius * 0.08 * alpha + 1);
            ctx.globalAlpha = alpha * 0.85;
            ctx.strokeStyle = PALETTE.blackEdge;
            ctx.beginPath();
            ctx.arc(center.x, center.y, ringRadius, 0, Math.PI * 2);
            ctx.stroke();
            ctx.strokeStyle = PALETTE.whiteEdge;
            ctx.globalAlpha = alpha * 0.6;
            ctx.beginPath();
            ctx.arc(center.x, center.y, ringRadius + radius * 0.18, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
        }
    }
}
