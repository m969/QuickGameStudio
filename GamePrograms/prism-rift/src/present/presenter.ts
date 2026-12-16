/**
 * present · 表现层
 *
 * 定位：把内核快照加工成渲染层能直接用的视图数据（ViewModel）——
 *       插值、漂浮/自转这类纯表现动画、相机姿态、HUD 数值、火花位置，
 *       以及驱动自定义 Shader 的表现时钟与脉冲强度（time / pulse）。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three、不碰 DOM、不使用真正意义上的随机源。
 *       火花方向用"事件坐标 + 序号"算出来，确定且无需 rng。
 */
import { PICKUP, PLAYER, ROUND_SECONDS, SPARKS_PER_PICKUP } from "../kernel/index.ts";
import type { GameEvent, Snapshot } from "../kernel/index.ts";
import { cameraHeightFor, cameraPose, type CameraPose } from "./camera.ts";

/** 同时存在的火花上限；超出时丢掉最旧的（固定容量池，不随事件无限增长）。渲染层的实例化容量与它对齐。 */
export const MAX_SPARKS = 64;

/** 火花存活时间（秒）。渲染层用它把剩余寿命换算成缩放。 */
export const SPARK_LIFE = 0.45;

/** 一次拾取后脉冲衰减速度（每秒）。脉冲驱动 Shader 亮度与后处理色散。 */
const PULSE_DECAY = 2.6;

/** 一颗火花。由 pickup 事件生成，只影响表现。 */
export interface Spark {
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    /** 剩余寿命（秒），到 0 即回收。 */
    life: number;
}

/** HUD 要显示的数字。render 层只负责写进 DOM，不做取整之类的计算。 */
export interface HudData {
    score: number;
    seconds: number;
    timeLeft: number;
    /** 剩余时间占比 0..1，用于进度条宽度。 */
    ratio: number;
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    phase: "playing" | "over";
    player: { x: number; y: number; z: number; heading: number };
    pickup: { x: number; y: number; z: number; spin: number };
    camera: CameraPose;
    hud: HudData;
    sparks: Spark[];
    /** 表现时钟（秒）：驱动自定义 Shader 的 uTime，与对局时间无关。 */
    time: number;
    /** 拾取脉冲 0..1：拾取时置 1 并衰减，驱动 Shader 亮度与后处理色散。 */
    pulse: number;
}

/** 线性插值。 */
function lerp(from: number, to: number, t: number): number {
    return from + (to - from) * t;
}

export class Presenter {
    /** 表现时钟（秒）：只驱动漂浮、自转、火花，与对局时间无关。 */
    private clock = 0;
    /** 拾取脉冲：0..1，随时间衰减。 */
    private pulse = 0;
    private sparks: Spark[] = [];

    /**
     * 消费内核事件。
     * pickup 会产生火花并触发脉冲；end / restart 由 HUD 直接读 phase，不需要额外表现。
     */
    consume(events: GameEvent[]): void {
        for (const event of events) {
            if (event.type === "pickup") {
                this.burst(event.x, event.z);
                this.pulse = 1;
            }
        }
    }

    /** 推进表现动画（火花寿命、脉冲衰减、表现时钟）。由 client 每帧调用。 */
    update(dt: number): void {
        this.clock += dt;
        this.pulse = Math.max(0, this.pulse - dt * PULSE_DECAY);

        // 原地写回，避免每帧新建数组；到期的火花用交换删除，顺序不重要。
        for (let i = this.sparks.length - 1; i >= 0; i -= 1) {
            const spark = this.sparks[i];
            spark.life -= dt;
            if (spark.life <= 0) {
                this.sparks[i] = this.sparks[this.sparks.length - 1];
                this.sparks.pop();
                continue;
            }
            spark.x += spark.vx * dt;
            spark.y += spark.vy * dt;
            spark.z += spark.vz * dt;
            spark.vy -= 9 * dt;
        }
    }

    /**
     * 生成视图数据。
     * @param cur   最新快照
     * @param prev  上一快照
     * @param alpha 当前帧在 prev→cur 之间的位置（0..1），由 client 的固定步长累加器给出
     * @param opts  aspect：画布宽高比，用来算相机高度（竖屏与横屏差异只在这里体现）
     */
    frame(cur: Snapshot, prev: Snapshot, alpha: number, opts: { aspect: number }): ViewModel {
        const player = {
            x: lerp(prev.player.x, cur.player.x, alpha),
            y: PLAYER.size / 2,
            z: lerp(prev.player.z, cur.player.z, alpha),
            // 朝向不做插值：跨 ±π 环绕需要额外处理，而方块转身的视觉收益很小。
            heading: cur.player.heading,
        };

        const pickup = {
            x: lerp(prev.pickup.x, cur.pickup.x, alpha),
            // 漂浮与自转是纯表现，不进内核（内核只有一个平面坐标）。
            y: 0.95 + Math.sin(this.clock * 3) * 0.18,
            z: lerp(prev.pickup.z, cur.pickup.z, alpha),
            spin: this.clock * 1.6,
        };

        const height = cameraHeightFor(opts.aspect);
        const camera = cameraPose({ x: player.x, y: player.y + 0.6, z: player.z }, height);

        const seconds = Math.ceil(cur.timeLeft);

        return {
            phase: cur.phase,
            player,
            pickup,
            camera,
            hud: {
                score: cur.score,
                seconds,
                timeLeft: cur.timeLeft,
                ratio: cur.timeLeft / ROUND_SECONDS,
            },
            sparks: this.sparks,
            time: this.clock,
            pulse: this.pulse,
        };
    }

    /** 在指定位置炸开一圈火花；方向按序号均分，因此不需要 rng 也确定可复现。 */
    private burst(x: number, z: number): void {
        for (let i = 0; i < SPARKS_PER_PICKUP; i += 1) {
            if (this.sparks.length >= MAX_SPARKS) this.sparks.shift();

            const angle = (i / SPARKS_PER_PICKUP) * Math.PI * 2;
            const speed = 2.2 + (i % 3) * 0.6;
            this.sparks.push({
                x,
                y: 0.9,
                z,
                vx: Math.cos(angle) * speed,
                vy: 2.4 + (i % 2) * 0.8,
                vz: Math.sin(angle) * speed,
                life: SPARK_LIFE,
            });
        }
    }
}

/** 火花半径，供渲染层建几何体用（表现参数，写在这里而不是 render）。 */
export const SPARK_SIZE = 0.12;

/** 目标球在视图里的半径（世界单位）。 */
export const PICKUP_VISUAL_RADIUS = PICKUP.radius;
