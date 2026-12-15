/**
 * present · 表现层
 *
 * 定位：把内核快照加工成渲染层能直接画的**屏幕像素**数据——
 *       插值、正交俯投影、脉动/自转这类纯表现动画、HUD 数值、火花坐标。
 *
 * 2D 与 3D 模板的差别就这一层：3D 算出的是相机姿态，2D 算出的是每个物体在画布上的像素坐标。
 * 两者都严格遵守"不引渲染库、不碰 DOM、不用随机源"（TEMPLATE-SPEC §3）。
 */
import { ARENA_RADIUS, PICKUP, PLAYER, ROUND_SECONDS, SPARKS_PER_PICKUP } from "../kernel/index.ts";
import type { GameEvent, Phase, Snapshot } from "../kernel/index.ts";

/** 同时存在的火花上限；渲染层按它预分配，数量不随事件增长。 */
export const MAX_SPARKS = 64;

/** 火花存活时间（秒）。 */
export const SPARK_LIFE = 0.45;

/** 场地外留白比例：1.12 表示场地直径占短边的 1/1.12。 */
const ARENA_PADDING = 1.12;

/** 正交俯投影：世界单位 → 画布像素。 */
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

/** 一颗火花在屏幕上的样子（复用对象，frame 内就地写入）。 */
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
    /** 场地半径（像素），供渲染画边界与网格。 */
    arenaRadius: number;
    player: { x: number; y: number; size: number; heading: number };
    pickup: { x: number; y: number; radius: number; pulse: number };
    sparks: SparkView[];
    sparkCount: number;
    hud: HudData;
}

/**
 * 由画布尺寸算投影参数。
 * 用短边定 scale，保证竖屏时场地横向刚好铺满、上下留白，不会把场地切掉。
 */
export function projectionFor(width: number, height: number): Projection {
    return {
        scale: Math.min(width, height) / (2 * ARENA_RADIUS * ARENA_PADDING),
        centerX: width / 2,
        centerY: height / 2,
    };
}

/** 世界平面坐标 → 画布像素坐标（俯视：x 向右、z 向下）。 */
export function worldToScreen(projection: Projection, x: number, z: number): { x: number; y: number } {
    return {
        x: projection.centerX + x * projection.scale,
        y: projection.centerY + z * projection.scale,
    };
}

/** 画布像素坐标 → 世界平面坐标。render 层做拾取时用它（投影逻辑只在这里实现一次）。 */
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
    /** 表现时钟（秒）：只驱动脉动与自转。 */
    private clock = 0;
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
     * @param opts  width / height：画布 CSS 尺寸，决定投影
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
                // 朝向不做插值：跨 ±π 环绕要额外处理，方块转身的视觉收益很小。
                heading: cur.player.heading,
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
        };
    }
}
