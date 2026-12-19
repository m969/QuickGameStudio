/**
 * present · 表现层
 *
 * 定位：把内核快照加工成 Canvas2D 可直接绘制的**屏幕像素**数据：
 *   六边形棋盘布局（轴向坐标 → 像素）、悬停 / 落子动画生命、胜利路径、HUD 基础数据。
 * 禁令（TEMPLATE-SPEC §3）：不引渲染库、不碰 DOM、不使用随机源；本层是纯函数 + 表现时钟。
 */
import type { GameEvent, Phase, PlayerColor, Snapshot } from "../kernel/index.ts";

/** 六边形棋盘布局参数（pointy-top 六边形，axial 坐标 → 像素中心）。 */
export interface HexLayout {
    size: number;
    /** 单个六边形外接圆半径（像素）。 */
    radius: number;
    /** 格子 (row=0, col=0) 的中心像素坐标。 */
    originX: number;
    originY: number;
}

/** 棋盘视图（快照的展示副本）。 */
export interface BoardView {
    size: number;
    swapEnabled: boolean;
    cells: number[];
    turn: PlayerColor;
    phase: Phase;
    winner: 0 | PlayerColor;
    winPath: number[];
    moveCount: number;
    lastMove: number | null;
    swapAvailable: boolean;
    swapped: boolean;
}

/** 一次性动画：落子弹出 / 交换闪光。 */
export interface BoardAnimation {
    id: number;
    kind: "place" | "swap";
    /** place 时为落子格子；swap 为 -1（由渲染层围绕最后一手闪环）。 */
    index: number;
    color: 0 | PlayerColor;
    life: number;
    maxLife: number;
}

/** HUD 需要的基础对局数据。 */
export interface HudData {
    turn: PlayerColor;
    phase: Phase;
    winner: 0 | PlayerColor;
    moveCount: number;
    swapAvailable: boolean;
    swapped: boolean;
    size: number;
    swapEnabled: boolean;
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    width: number;
    height: number;
    layout: HexLayout;
    board: BoardView;
    /** 鼠标悬停的可落子空点；null 表示不显示落子预览。 */
    hoverCell: number | null;
    /** 表现时钟（秒），用于呼吸光效。 */
    time: number;
    animations: BoardAnimation[];
    hud: HudData;
}

/** 同时存在的动画上限。 */
export const MAX_ANIMATIONS = 32;

const SQRT3 = Math.sqrt(3);

/**
 * 计算棋盘布局：pointy-top 六边形，x = radius*√3*(col + row/2)，y = radius*1.5*row。
 * 棋盘整体（含六边形外沿）等比居中放入画布，四周留 padding。
 */
export function layoutFor(size: number, width: number, height: number): HexLayout {
    const padding = Math.max(16, Math.min(width, height) * 0.04);
    const availableW = Math.max(80, width - padding * 2);
    const availableH = Math.max(80, height - padding * 2);
    const boardWidthFactor = SQRT3 * (1.5 * size - 0.5);
    const boardHeightFactor = 1.5 * size + 0.5;
    const radius = Math.min(availableW / boardWidthFactor, availableH / boardHeightFactor);
    const totalW = boardWidthFactor * radius;
    const totalH = boardHeightFactor * radius;
    const left = (width - totalW) / 2;
    const top = (height - totalH) / 2;
    return {
        size,
        radius,
        originX: left + (SQRT3 * radius) / 2,
        originY: top + radius,
    };
}

/** 格子索引 → 六边形中心像素坐标。 */
export function cellCenter(layout: HexLayout, index: number): { x: number; y: number } {
    const row = Math.floor(index / layout.size);
    const col = index % layout.size;
    return {
        x: layout.originX + SQRT3 * layout.radius * (col + row / 2),
        y: layout.originY + layout.radius * 1.5 * row,
    };
}

/**
 * 画布像素坐标 → 最近的格子索引；不在任何六边形内返回 null。
 * 直接遍历格子中心找最近点，棋盘最多 169 格，指针拾取足够快且没有坐标舍入边界 bug。
 */
export function screenToCell(layout: HexLayout, x: number, y: number): number | null {
    const total = layout.size * layout.size;
    const threshold = layout.radius * 0.96;
    const thresholdSq = threshold * threshold;
    let best: number | null = null;
    let bestDist = Infinity;
    for (let index = 0; index < total; index += 1) {
        const center = cellCenter(layout, index);
        const dx = x - center.x;
        const dy = y - center.y;
        const dist = dx * dx + dy * dy;
        if (dist <= thresholdSq && dist < bestDist) {
            best = index;
            bestDist = dist;
        }
    }
    return best;
}

export class Presenter {
    private clock = 0;
    private animations: BoardAnimation[] = [];
    private nextAnimationId = 1;

    /** 新开一局 / 切换模式时清空动画。 */
    reset(): void {
        this.clock = 0;
        this.animations = [];
        this.nextAnimationId = 1;
    }

    /** 消费内核事件：落子 / 交换生成一次性动画，重开清空。 */
    consume(events: GameEvent[]): void {
        for (const event of events) {
            if (event.type === "place") {
                this.pushAnimation("place", event.index, event.color, 0.42);
            } else if (event.type === "swap") {
                this.pushAnimation("swap", -1, 0, 0.62);
            } else if (event.type === "restart") {
                this.animations = [];
            }
        }
    }

    private pushAnimation(kind: BoardAnimation["kind"], index: number, color: 0 | PlayerColor, life: number): void {
        if (this.animations.length >= MAX_ANIMATIONS) this.animations.shift();
        this.animations.push({
            id: this.nextAnimationId,
            kind,
            index,
            color,
            life,
            maxLife: life,
        });
        this.nextAnimationId += 1;
    }

    /** 推进表现时钟与动画寿命。由 client 每帧调用。 */
    update(dt: number): void {
        this.clock += dt;
        for (let i = this.animations.length - 1; i >= 0; i -= 1) {
            this.animations[i].life -= dt;
            if (this.animations[i].life <= 0) this.animations.splice(i, 1);
        }
    }

    /**
     * 生成视图数据。
     * @param cur  最新快照（key=prev 同值；回合制不做插值）
     * @param _prev 上一快照（保留模板签名）
     * @param _alpha 插值系数（保留模板签名）
     * @param opts width / height / hoverCell
     */
    frame(cur: Snapshot, _prev: Snapshot, _alpha: number, opts: { width: number; height: number; hoverCell?: number | null }): ViewModel {
        const layout = layoutFor(cur.size, opts.width, opts.height);
        const board: BoardView = {
            size: cur.size,
            swapEnabled: cur.swapEnabled,
            cells: cur.cells,
            turn: cur.turn,
            phase: cur.phase,
            winner: cur.winner,
            winPath: cur.winPath,
            moveCount: cur.moveCount,
            lastMove: cur.lastMove,
            swapAvailable: cur.swapAvailable,
            swapped: cur.swapped,
        };
        return {
            width: opts.width,
            height: opts.height,
            layout,
            board,
            hoverCell: opts.hoverCell ?? null,
            time: this.clock,
            animations: this.animations,
            hud: {
                turn: cur.turn,
                phase: cur.phase,
                winner: cur.winner,
                moveCount: cur.moveCount,
                swapAvailable: cur.swapAvailable,
                swapped: cur.swapped,
                size: cur.size,
                swapEnabled: cur.swapEnabled,
            },
        };
    }
}
