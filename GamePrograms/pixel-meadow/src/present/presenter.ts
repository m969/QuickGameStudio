/**
 * present · 表现层（低分辨率像素坐标）
 *
 * 定位：把内核快照加工成渲染层能直接画的**低分辨率像素坐标**数据——
 *       插值、正交俯投影、脉动/自转这类纯表现动画、HUD 数值、火花坐标与角色朝向。
 *
 * 像素化约定：虚拟画布短边固定 180 像素，长边按视口宽高比推导并限制在 180~420；
 *       渲染层把这块低分辨率画布用最近邻放大到屏幕，所有绘制都落在整数像素上。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引渲染库、不碰 DOM、不用随机源。
 */
import { ARENA_RADIUS, PICKUP, PLAYER, ROUND_SECONDS, SPARKS_PER_PICKUP } from "../kernel/index.ts";
import type { GameEvent, Phase, Snapshot } from "../kernel/index.ts";

/** 同时存在的火花上限；渲染层按它预分配，数量不随事件增长。 */
export const MAX_SPARKS = 64;

/** 火花存活时间（秒）。 */
export const SPARK_LIFE = 0.45;

/** 虚拟画布短边像素数（固定值，保证竞技场在任意屏幕上都占满短边）。 */
export const PIXEL_SHORT_EDGE = 180;

/** 虚拟画布长边上限：再宽就退化成细长条，取 420（约 21:9）。 */
const PIXEL_LONG_EDGE_MAX = 420;

/** 场地外留白比例：1.12 表示场地直径占短边的 1/1.12。 */
const ARENA_PADDING = 1.12;

/** 正交俯投影：世界单位 → 虚拟像素。 */
export interface Projection {
    scale: number;
    centerX: number;
    centerY: number;
}

/** HUD 数字。render 只写进 DOM，不做取整之类的计算。 */
export interface HudData {
    score: number;
    seconds: number;
    timeLeft: number;
    ratio: number;
}

/** 一颗火花在虚拟像素坐标里的样子（复用对象，frame 内就地写入）。 */
export interface SparkView {
    x: number;
    y: number;
    size: number;
    life: number;
}

/** 交给渲染层的完整视图数据。sparks 是预分配数组，只有前 sparkCount 项有效。 */
export interface ViewModel {
    phase: Phase;
    width: number;
    height: number;
    /** 场地半径（虚拟像素），供渲染画边界与底色。 */
    arenaRadius: number;
    player: { x: number; y: number; size: number; heading: number; moving: boolean; facingLeft: boolean };
    pickup: { x: number; y: number; radius: number; pulse: number };
    sparks: SparkView[];
    sparkCount: number;
    hud: HudData;
    /** 表现时钟（秒）：驱动像素角色的待机 / 行走帧。 */
    time: number;
}

/**
 * 由视口 CSS 尺寸算虚拟画布尺寸。
 * 横屏：高度固定 180，宽度按比例算；竖屏：宽度固定 180，高度按比例算；长边上限 420。
 */
export function pixelVirtualSize(cssWidth: number, cssHeight: number): { width: number; height: number } {
    if (cssWidth >= cssHeight) {
        const height = PIXEL_SHORT_EDGE;
        const width = Math.min(PIXEL_LONG_EDGE_MAX, Math.max(PIXEL_SHORT_EDGE, Math.round((PIXEL_SHORT_EDGE * cssWidth) / cssHeight)));
        return { width, height };
    }
    const width = PIXEL_SHORT_EDGE;
    const height = Math.min(PIXEL_LONG_EDGE_MAX, Math.max(PIXEL_SHORT_EDGE, Math.round((PIXEL_SHORT_EDGE * cssHeight) / cssWidth)));
    return { width, height };
}

/**
 * 由虚拟画布尺寸算投影参数。
 * 用短边定 scale，保证竖屏时场地横向刚好铺满、上下留白，不会把场地切掉。
 */
export function projectionFor(width: number, height: number): Projection {
    return {
        scale: Math.min(width, height) / (2 * ARENA_RADIUS * ARENA_PADDING),
        centerX: width / 2,
        centerY: height / 2,
    };
}

/** 世界平面坐标 → 虚拟画布像素坐标（俯视：x 向右、z 向下）。 */
export function worldToScreen(projection: Projection, x: number, z: number): { x: number; y: number } {
    return {
        x: projection.centerX + x * projection.scale,
        y: projection.centerY + z * projection.scale,
    };
}

/** 虚拟画布像素坐标 → 世界平面坐标。render 层做拾取时用它（投影逻辑只在这里实现一次）。 */
export function screenToWorld(projection: Projection, screenX: number, screenY: number): { x: number; z: number } {
    return {
        x: (screenX - projection.centerX) / projection.scale,
        z: (screenY - projection.centerY) / projection.scale,
    };
}

function lerp(from: number, to: number, t: number): number {
    return from + (to - from) * t;
}

export class Presenter {
    /** 表现时钟（秒）：只驱动脉动、自转与像素动画帧。 */
    private clock = 0;
    /** 上次水平朝向：dx 为 0 时保持原朝向，避免纵向移动时角色左右抖动。 */
    private facingLeft = false;
    /** 火花的世界坐标与寿命；渲染用坐标在 frame 里投影。 */
    private sparks: Array<{ x: number; z: number; life: number }> = [];
    /** 预分配的火花视图，frame 里就地写入，保持每帧零分配。 */
    private sparkViews: SparkView[] = Array.from({ length: MAX_SPARKS }, () => ({ x: 0, y: 0, size: 0, life: 0 }));

    /** 消费内核事件：只有 pickup 需要表现（炸火花）。 */
    consume(events: GameEvent[]): void {
        for (const event of events) {
            if (event.type !== "pickup") continue;

            for (let i = 0; i < SPARKS_PER_PICKUP; i += 1) {
                if (this.sparks.length >= MAX_SPARKS) this.sparks.shift();
                // 方向按序号均分，不用随机源也能得到一圈均匀的火花。
                this.sparks.push({ x: event.x, z: event.z, life: SPARK_LIFE });
            }
        }
    }

    /** 推进表现动画：火花寿命衰减 + 时钟。 */
    update(dt: number): void {
        this.clock += dt;

        for (let i = this.sparks.length - 1; i >= 0; i -= 1) {
            const spark = this.sparks[i];
            spark.life -= dt;
            if (spark.life <= 0) {
                this.sparks[i] = this.sparks[this.sparks.length - 1];
                this.sparks.pop();
            }
        }
    }

    /**
     * 生成视图数据。
     * @param cur   最新快照
     * @param prev  上一快照
     * @param alpha 当前帧在 prev→cur 之间的位置（0..1）
     * @param opts  width / height：虚拟画布尺寸（由 pixelVirtualSize 得出）
     */
    frame(cur: Snapshot, prev: Snapshot, alpha: number, opts: { width: number; height: number }): ViewModel {
        const projection = projectionFor(opts.width, opts.height);

        const playerWorld = {
            x: lerp(prev.player.x, cur.player.x, alpha),
            z: lerp(prev.player.z, cur.player.z, alpha),
        };
        const pickupWorld = {
            x: lerp(prev.pickup.x, cur.pickup.x, alpha),
            z: lerp(prev.pickup.z, cur.pickup.z, alpha),
        };

        const dx = cur.player.x - prev.player.x;
        const dz = cur.player.z - prev.player.z;
        const moving = Math.hypot(dx, dz) > 0.002;
        if (dx < -0.001) this.facingLeft = true;
        else if (dx > 0.001) this.facingLeft = false;

        const player = worldToScreen(projection, playerWorld.x, playerWorld.z);
        const pickup = worldToScreen(projection, pickupWorld.x, pickupWorld.z);

        let sparkCount = 0;
        for (const spark of this.sparks) {
            const point = worldToScreen(projection, spark.x, spark.z);
            const view = this.sparkViews[sparkCount];
            view.x = point.x;
            view.y = point.y;
            view.size = (0.12 + (spark.life / SPARK_LIFE) * 0.16) * projection.scale;
            view.life = spark.life;
            sparkCount += 1;
        }

        return {
            phase: cur.phase,
            width: opts.width,
            height: opts.height,
            arenaRadius: ARENA_RADIUS * projection.scale,
            player: {
                x: player.x,
                y: player.y,
                size: PLAYER.size * projection.scale,
                heading: cur.player.heading,
                moving,
                facingLeft: this.facingLeft,
            },
            pickup: {
                x: pickup.x,
                y: pickup.y,
                radius: PICKUP.radius * projection.scale,
                pulse: 1 + Math.sin(this.clock * 4) * 0.15,
            },
            sparks: this.sparkViews,
            sparkCount,
            hud: {
                score: cur.score,
                seconds: Math.ceil(cur.timeLeft),
                timeLeft: cur.timeLeft,
                ratio: cur.timeLeft / ROUND_SECONDS,
            },
            time: this.clock,
        };
    }
}
