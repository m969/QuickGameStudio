/**
 * present · 表现层
 *
 * 定位：把内核快照加工成渲染层能直接用的视图数据（ViewModel）——
 *       敌人位置插值、塔选中态、开火曳光、击杀火花、漏怪警示、
 *       波次提示文案、放置预览、HUD 数值、相机姿态。
 *
 * 本款是波次防守：HUD 关心的是**金币 / 生命 / 波次进度 / 准备倒计时**。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three、不碰 DOM、不使用真正意义的随机源。
 * 火花方向用"事件坐标 + 序号"算出来，确定且无需 rng。
 */
import {
    MAX_SHOTS,
    SPARKS_PER_KILL,
    isPathCell,
    type EnemyId,
    type TowerId,
    type EnemySnap,
    type Snapshot,
    type GameEvent,
} from "../kernel/index.ts";
import {
    cameraHeightFor,
    cameraPose,
    cameraTargetFor,
    MAP_CENTER,
    type CameraPose,
} from "./camera.ts";

/** 同时存在的火花上限；超出时丢掉最旧的（固定容量池，不随事件无限增长）。 */
export const MAX_SPARKS = 64;

/** 火花存活时间（秒）。渲染层用它把剩余寿命换算成缩放。 */
export const SPARK_LIFE = 0.45;

/** 曳光存活时间（秒）：塔到敌人的连线一闪即逝，只表示"打了一下"。 */
export const SHOT_LIFE = 0.18;

/** 提示存活时间（秒）。 */
const TOAST_LIFE = 1.8;

/** 同时显示的提示上限：超出丢最旧的，避免提示刷屏。 */
const MAX_TOASTS = 3;

/** 一颗火花。tint 是语义色键（敌人类型 id / "leak"），渲染层按它选颜色。 */
export interface Spark {
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    /** 剩余寿命（秒），到 0 即回收。 */
    life: number;
    /** 语义色键：EnemyId | "leak"。 */
    tint: string;
}

/** 一道曳光：塔中心 → 命中点的连线（屏幕内是一闪而过的细条）。 */
export interface ShotView {
    x1: number;
    z1: number;
    x2: number;
    z2: number;
    /** 剩余寿命（秒）；渲染层按它收缩粗细与亮度。 */
    life: number;
    towerId: TowerId;
}

/** 一条提示文案（波次来袭 / 波次清空 / 拒绝原因）。 */
export interface ToastView {
    text: string;
    /** 剩余寿命（秒）。 */
    life: number;
}

/** 一座塔在视图里的样子。 */
export interface TowerView {
    id: number;
    type: TowerId;
    /** 塔所在的格坐标（渲染层用 cellCenter 摆位置）。 */
    x: number;
    z: number;
    /** 当前等级 1..3。 */
    level: number;
    /** 累计投入（建造 + 已付升级）：拆除退款按它算，HUD 直接显示。 */
    invested: number;
    /** 是否被选中（点击后高亮，出现升级/拆除条与射程环）。 */
    selected: boolean;
}

/** 一只敌人在视图里的样子（坐标已插值，朝向取当前快照）。 */
export interface EnemyView {
    id: number;
    type: EnemyId;
    x: number;
    z: number;
    /** 行进方向（弧度）；不做插值，跨拐点会瞬移，视觉上可接受。 */
    heading: number;
    /** hp / maxHp，0..1。 */
    hpRatio: number;
    /** 是否正被冰塔减速（渲染层染成冰蓝）。 */
    slowed: boolean;
}

/** 放置预览：指针所在格 + 是否可放。 */
export interface PreviewView {
    x: number;
    z: number;
    /** 路径格 / 已占格时为 false（渲染层染红）。 */
    valid: boolean;
}

/** 顶部 HUD 的数字与进度。 */
export interface HudData {
    gold: number;
    lives: number;
    /** 当前波次（1 基显示值）。 */
    wave: number;
    totalWaves: number;
    /** 准备倒计时取整秒数；wave 期为 0。 */
    prepSeconds: number;
    phase: Snapshot["phase"];
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    phase: Snapshot["phase"];
    towers: TowerView[];
    enemies: EnemyView[];
    shots: ShotView[];
    sparks: Spark[];
    toasts: ToastView[];
    camera: CameraPose;
    hud: HudData;
    /** 放置预览（选了塔类型且指针按在画布上时才有）。 */
    preview: PreviewView | null;
    /** 当前选中的塔类型（建造栏卡片高亮用）；null = 没选。 */
    placing: TowerId | null;
    /** 当前选中的塔 id（升级/拆除条用）；null = 没选。 */
    selectedId: number | null;
}

/** 线性插值。 */
function lerp(from: number, to: number, t: number): number {
    return from + (to - from) * t;
}

/** 世界坐标 → 格坐标（client 拾取后取整用；floor 保证格 (x,z) 占 [x,x+1)）。 */
export function worldToCell(x: number, z: number): { x: number; z: number } {
    return { x: Math.floor(x), z: Math.floor(z) };
}

export class Presenter {
    /** 表现时钟（秒）：只驱动火花、曳光、提示，与对局时间无关。 */
    private clock = 0;
    private sparks: Spark[] = [];
    private shots: ShotView[] = [];
    private toasts: ToastView[] = [];

    /**
     * 消费内核事件：
     *   shot → 曳光；kill → 火花（按敌人类型染色）；leak → 红色警示火花；
     *   waveStart / waveCleared / rejected → 提示文案；其余静默。
     */
    consume(events: GameEvent[]): void {
        for (const event of events) {
            switch (event.type) {
                case "shot":
                    this.addShot(event.x, event.z, event.tx, event.tz, event.towerId);
                    break;
                case "kill":
                    this.burst(event.x, event.z, event.enemy);
                    break;
                case "leak":
                    this.burst(event.x, event.z, "leak");
                    break;
                case "waveStart":
                    this.toast(`第 ${event.wave} 波来袭！`);
                    break;
                case "waveCleared":
                    this.toast(`波次清空 +${event.bonus} 金币`);
                    break;
                case "rejected":
                    this.toast(rejectText(event.reason));
                    break;
                default:
                    // built / upgraded / sold / end / restart：HUD 直接读状态，不需要特效。
                    break;
            }
        }
    }

    /** 推进表现动画（火花 / 曳光 / 提示的寿命）。由 client 每帧调用。 */
    update(dt: number): void {
        this.clock += dt;

        // 原地写回，避免每帧新建数组；到期的用交换删除，顺序不重要。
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

        for (let i = this.shots.length - 1; i >= 0; i -= 1) {
            const shot = this.shots[i];
            shot.life -= dt;
            if (shot.life <= 0) {
                this.shots[i] = this.shots[this.shots.length - 1];
                this.shots.pop();
            }
        }

        for (let i = this.toasts.length - 1; i >= 0; i -= 1) {
            const toast = this.toasts[i];
            toast.life -= dt;
            if (toast.life <= 0) {
                this.toasts[i] = this.toasts[this.toasts.length - 1];
                this.toasts.pop();
            }
        }
    }

    /**
     * 生成视图数据。
     * @param cur   最新快照
     * @param prev  上一快照
     * @param alpha 当前帧在 prev→cur 之间的位置（0..1），由 client 的固定步长累加器给出
     * @param opts  aspect：画布宽高比；placing：选中的塔类型；hover：指针所在格；selectedId：选中的塔
     */
    frame(
        cur: Snapshot,
        prev: Snapshot,
        alpha: number,
        opts: {
            aspect: number;
            placing: TowerId | null;
            hover: { x: number; z: number } | null;
            selectedId: number | null;
        }
    ): ViewModel {
        const towers: TowerView[] = cur.towers.map((tower) => ({
            id: tower.id,
            type: tower.type,
            x: tower.x,
            z: tower.z,
            level: tower.level,
            invested: tower.invested,
            selected: tower.id === opts.selectedId,
        }));

        const enemies: EnemyView[] = cur.enemies.map((enemy: EnemySnap) => {
            const before = findEnemy(prev.enemies, enemy.id);
            return {
                id: enemy.id,
                type: enemy.type,
                x: lerp(before ? before.x : enemy.x, enemy.x, alpha),
                z: lerp(before ? before.z : enemy.z, enemy.z, alpha),
                heading: enemy.heading,
                hpRatio: enemy.hpRatio,
                slowed: enemy.slowed,
            };
        });

        const preview = buildPreview(cur, opts.placing, opts.hover);

        const height = cameraHeightFor(opts.aspect);
        const camera = cameraPose(cameraTargetFor(MAP_CENTER, opts.aspect), height);

        return {
            phase: cur.phase,
            towers,
            enemies,
            shots: this.shots,
            sparks: this.sparks,
            toasts: this.toasts,
            camera,
            hud: {
                gold: cur.gold,
                lives: cur.lives,
                wave: cur.waveIndex + 1,
                totalWaves: cur.totalWaves,
                prepSeconds: Math.ceil(cur.prepLeft),
                phase: cur.phase,
            },
            preview,
            placing: opts.placing,
            selectedId: opts.selectedId,
        };
    }

    /** 加一道曳光；池满时丢最旧的（一帧多塔齐射不会爆）。 */
    private addShot(x1: number, z1: number, x2: number, z2: number, towerId: TowerId): void {
        if (this.shots.length >= MAX_SHOTS) this.shots.shift();
        this.shots.push({ x1, z1, x2, z2, life: SHOT_LIFE, towerId });
    }

    /** 在指定位置炸开一圈火花；方向按序号均分，因此不需要 rng 也确定可复现。 */
    private burst(x: number, z: number, tint: string): void {
        for (let i = 0; i < SPARKS_PER_KILL; i += 1) {
            if (this.sparks.length >= MAX_SPARKS) this.sparks.shift();

            const angle = (i / SPARKS_PER_KILL) * Math.PI * 2;
            const speed = 2.2 + (i % 3) * 0.6;
            this.sparks.push({
                x,
                y: 0.5,
                z,
                vx: Math.cos(angle) * speed,
                vy: 2.4 + (i % 2) * 0.8,
                vz: Math.sin(angle) * speed,
                life: SPARK_LIFE,
                tint,
            });
        }
    }

    /** 加一条提示；超过上限丢最旧的。 */
    private toast(text: string): void {
        if (this.toasts.length >= MAX_TOASTS) this.toasts.shift();
        this.toasts.push({ text, life: TOAST_LIFE });
    }
}

/** 在快照数组里按 id 找敌人；找不到返回 undefined（新出的怪没有上一帧位置）。 */
function findEnemy(list: EnemySnap[], id: number): EnemySnap | undefined {
    return list.find((enemy) => enemy.id === id);
}

/**
 * 放置预览：只有选了塔类型且指针按在画布上时才需要。
 * 可放 = 在界内 且 非路径格 且 没被塔占用（金币不足不标红——点了才给提示）。
 */
function buildPreview(
    cur: Snapshot,
    placing: TowerId | null,
    hover: { x: number; z: number } | null
): PreviewView | null {
    if (placing === null || hover === null) return null;

    const inBounds = hover.x >= 0 && hover.z >= 0;
    const occupied = cur.towers.some((tower) => tower.x === hover.x && tower.z === hover.z);
    return {
        x: hover.x,
        z: hover.z,
        valid: inBounds && !isPathCell(hover.x, hover.z) && !occupied,
    };
}

/** 拒绝原因 → 提示文案。 */
function rejectText(reason: "gold" | "path" | "occupied" | "bounds" | "unknown" | "maxLevel"): string {
    switch (reason) {
        case "gold":
            return "金币不足";
        case "path":
            return "路径上不能建塔";
        case "occupied":
            return "这格已经占了";
        case "bounds":
            return "超出地图范围";
        case "maxLevel":
            return "已满级";
        case "unknown":
            return "未知的塔";
    }
}
