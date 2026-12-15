/**
 * present · 表现层
 *
 * 定位：把战斗快照加工成渲染层能直接用的 ViewModel——
 *       相机姿态、玩家/Boss 视图、地面预警、命中火花、伤害飘字、HUD 数值。
 *
 * 分工：
 *   位置与朝向来自内核（插值到当前帧）；火花与飘字是纯表现，由事件驱动。
 *   伤害数字先算成屏幕坐标（projectToScreen），渲染层只管写 DOM。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three、不碰 DOM、不使用真正意义的随机源。
 */
import { SKILLS, SPARKS_PER_HIT, type GameEvent, type Snapshot } from "../kernel/index.ts";
import {
    CAMERA_HEIGHT,
    DESIGN_HEIGHT,
    DESIGN_WIDTH,
    cameraPose,
    cameraTargetFor,
    type CameraPose,
} from "./camera.ts";
import { projectToScreen } from "./project.ts";

/** 同时存在的火花上限。 */
export const MAX_SPARKS = 64;

/** 火花存活时间（秒）。 */
export const SPARK_LIFE = 0.35;

/** 同屏飘字上限（伤害数字）。 */
const MAX_FLOATS = 24;

/** 飘字寿命（秒）。 */
const FLOAT_LIFE = 0.9;

/** 提示文案寿命（秒）。 */
const TOAST_LIFE = 2;

/** 一颗命中火花。 */
export interface Spark {
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    life: number;
}

/** 一个伤害飘字：世界坐标用于跟随相机，屏幕坐标每帧算好给 DOM 用。 */
export interface FloatView {
    worldX: number;
    worldZ: number;
    x: number;
    y: number;
    text: string;
    crit: boolean;
    /** 0..1，1 = 刚出现。 */
    life: number;
    /** 打在自己身上还是 Boss 身上（决定颜色）。 */
    target: "boss" | "player";
}

/** 一次技能特效（短命的视觉，渲染层按 kind 选几何）。 */
export interface EffectView {
    kind: "slash" | "dash" | "burst";
    x: number;
    z: number;
    angle: number;
    /** 0..1，1 = 刚出现。 */
    life: number;
}

/** 地面预警条（冲撞预告）。 */
export interface HazardView {
    x: number;
    z: number;
    angle: number;
    length: number;
    halfWidth: number;
    /** 剩余比例 1 → 0：渲染层据此让预警"充满"，满格即发车。 */
    progress: number;
}

/** 技能盘的一项。 */
export interface SkillView {
    name: string;
    /** 剩余冷却（秒）。 */
    cd: number;
    /** 冷却进度 0..1（1 = 就绪）。 */
    ratio: number;
    kind: string;
}

/** 顶部与底部 HUD 的数字。 */
export interface HudData {
    bossHp: number;
    bossMaxHp: number;
    bossRatio: number;
    playerHp: number;
    playerMaxHp: number;
    playerRatio: number;
    timeLeft: number;
    realm: string;
    alive: boolean;
    skills: SkillView[];
    phase: Snapshot["phase"];
    /** Boss 当前动作，给 HUD 显示"冲撞预警"之类。 */
    bossAction: string;
}

/** 一位参战者在视图里的样子。 */
export interface PlayerView {
    id: string;
    x: number;
    z: number;
    facing: number;
    alive: boolean;
    /** 无敌闪烁用。 */
    invuln: number;
    /** 是不是本机玩家（决定颜色与相机跟随）。 */
    isSelf: boolean;
    hp: number;
    maxHp: number;
    name: string;
    realm: string;
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    camera: CameraPose;
    width: number;
    height: number;
    players: PlayerView[];
    /** 本机玩家 id（可能在 players 里找不到：断线瞬间）。 */
    selfId: string;
    boss: {
        x: number;
        z: number;
        facing: number;
        action: string;
        /** 动作剩余比例，渲染层做前摇发光。 */
        actionRatio: number;
    };
    hazards: HazardView[];
    effects: EffectView[];
    effectCount: number;
    /** Boss 受击闪白强度 0..1（渲染层把它加到自发光上）。 */
    bossFlash: number;
    sparks: Spark[];
    floats: FloatView[];
    floatCount: number;
    hud: HudData;
    toast: { text: string; life: number } | null;
}

/** frame 的输入。 */
export interface FrameOptions {
    aspect: number;
    /** 本地玩家的朝向（比快照更跟手，用于挥剑方向）。 */
    facing: number;
    /** 本机玩家 id：相机跟它，渲染用它区分自己与队友。 */
    selfId: string;
}

function lerp(from: number, to: number, t: number): number {
    return from + (to - from) * t;
}

export class Presenter {
    private clock = 0;
    private sparks: Spark[] = [];
    private readonly floatPool: FloatView[] = Array.from({ length: MAX_FLOATS }, () => ({
        worldX: 0,
        worldZ: 0,
        x: 0,
        y: 0,
        text: "",
        crit: false,
        life: 0,
        target: "boss",
    }));
    private toast: { text: string; life: number } | null = null;

    /** 技能特效池：最多 3 条，够"斩 + 御剑 + 爆发"同时在场。 */
    private readonly effectPool: EffectView[] = Array.from({ length: 3 }, () => ({
        kind: "slash" as const,
        x: 0,
        z: 0,
        angle: 0,
        life: 0,
    }));
    /** Boss 受击闪白剩余强度。 */
    private bossFlash = 0;

    /** 消费内核事件：命中炸火花 + 飘字，技能 / Boss 前摇给提示。 */
    consume(events: GameEvent[]): void {
        for (const event of events) {
            if (event.type === "hit") {
                this.burst(event.x, event.z);
                this.pushFloat(event.x, event.z, String(event.amount), event.crit, event.target);
                if (event.target === "boss") this.bossFlash = 1;
            } else if (event.type === "cast") {
                // 技能名 → 特效形态：斩=剑气、御剑=残影、爆发=冲击环。
                const kind = event.skill === "dash" ? "dash" : event.skill === "burst" ? "burst" : "slash";
                this.pushEffect(kind, event.x, event.z, event.angle);
            } else if (event.type === "bossWarmup") {
                this.showToast("Boss 冲撞预警！", 1.2);
            } else if (event.type === "playerDown") {
                this.showToast("道友陨落", TOAST_LIFE);
            } else if (event.type === "victory") {
                this.showToast("斩妖成功", TOAST_LIFE);
            } else if (event.type === "defeat") {
                this.showToast("力竭不敌", TOAST_LIFE);
            }
        }
    }

    /** 推进表现动画：火花、飘字、提示倒计时。 */
    update(dt: number): void {
        this.clock += dt;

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
            spark.vy -= 14 * dt;
        }

        for (const float of this.floatPool) {
            if (float.life > 0) float.life = Math.max(0, float.life - dt / FLOAT_LIFE);
        }

        for (const effect of this.effectPool) {
            if (effect.life > 0) effect.life = Math.max(0, effect.life - dt / 0.3);
        }
        this.bossFlash = Math.max(0, this.bossFlash - dt / 0.18);

        if (this.toast) {
            this.toast.life -= dt;
            if (this.toast.life <= 0) this.toast = null;
        }
    }

    /**
     * 生成视图数据。
     * @param cur   最新快照
     * @param prev  上一快照（位置插值）
     * @param alpha 当前帧在 prev→cur 之间的位置
     * @param opts  朝向与舞台宽高比
     */
    frame(cur: Snapshot, prev: Snapshot, alpha: number, opts: FrameOptions): ViewModel {
        // 每位玩家按 id 配对上一帧做插值；新加入的人没有 prev 就原地不动。
        const players: PlayerView[] = cur.players.map((player) => {
            const before = prev.players.find((p) => p.id === player.id) ?? player;
            return {
                id: player.id,
                x: lerp(before.x, player.x, alpha),
                z: lerp(before.z, player.z, alpha),
                facing: player.id === opts.selfId && player.alive ? opts.facing : player.facing,
                alive: player.alive,
                invuln: player.invuln,
                isSelf: player.id === opts.selfId,
                hp: Math.ceil(player.hp),
                maxHp: player.maxHp,
                name: player.name,
                realm: player.realm.name,
            };
        });

        // 相机跟本机；本机还没进快照时用第一个玩家兜底。
        const me = players.find((p) => p.isSelf) ?? players[0];
        const self = cur.players.find((p) => p.id === opts.selfId) ?? cur.players[0];

        const playerX = me?.x ?? 0;
        const playerZ = me?.z ?? 0;
        const bossX = lerp(prev.boss.x, cur.boss.x, alpha);
        const bossZ = lerp(prev.boss.z, cur.boss.z, alpha);

        // 相机跟随玩家；朝向取本地值（比快照跟手），没有就用快照的。
        const camera = cameraPose(cameraTargetFor(playerX, playerZ), CAMERA_HEIGHT);

        const floatCount = this.fillFloats(camera);

        return {
            camera,
            width: DESIGN_WIDTH,
            height: DESIGN_HEIGHT,
            players,
            selfId: opts.selfId,
            boss: {
                x: bossX,
                z: bossZ,
                facing: cur.boss.facing,
                action: cur.boss.action,
                actionRatio: cur.boss.actionRatio,
            },
            hazards: cur.hazards.map((hazard) => ({
                x: hazard.x,
                z: hazard.z,
                angle: hazard.angle,
                length: hazard.length,
                halfWidth: hazard.halfWidth,
                // warmup 从总时长走到 0 ⇒ progress 从 0 走到 1，满格即发车。
                progress: 1 - hazard.warmup / (hazard.warmupTotal || 1),
            })),
            effects: this.effectPool,
            effectCount: this.effectPool.filter((effect) => effect.life > 0).length,
            bossFlash: this.bossFlash,
            sparks: this.sparks,
            floats: this.floatPool,
            floatCount,
            hud: {
                bossHp: Math.max(0, Math.ceil(cur.boss.hp)),
                bossMaxHp: cur.boss.maxHp,
                bossRatio: cur.boss.maxHp > 0 ? Math.max(0, cur.boss.hp / cur.boss.maxHp) : 0,
                playerHp: Math.max(0, Math.ceil(self?.hp ?? 0)),
                playerMaxHp: self?.maxHp ?? 0,
                playerRatio: self && self.maxHp > 0 ? Math.max(0, self.hp / self.maxHp) : 0,
                timeLeft: Math.ceil(cur.timeLeft),
                realm: self?.realm.name ?? "—",
                alive: self?.alive ?? false,
                skills: (self?.cds ?? []).map((cd, index) => {
                    const def = SKILLS[index];
                    return {
                        name: def?.name ?? `技能${index + 1}`,
                        cd: Math.max(0, cd),
                        ratio: def ? Math.max(0, 1 - cd / def.cd) : 1,
                        kind: def?.kind ?? "line",
                    };
                }),
                phase: cur.phase,
                bossAction: describeAction(cur.boss.action),
            },
            toast: this.toast,
        };
    }

    /** 把飘字池写成屏幕坐标（伤害数字贴在命中点上浮）。 */
    private fillFloats(camera: CameraPose): number {
        let count = 0;

        for (const float of this.floatPool) {
            if (float.life <= 0 || count >= MAX_FLOATS) continue;
            const point = projectToScreen(
                { x: float.worldX, y: 0.9 + (1 - float.life) * 1.2, z: float.worldZ },
                camera,
                DESIGN_WIDTH,
                DESIGN_HEIGHT
            );
            if (!point) continue;

            float.x = point.x;
            float.y = point.y;
            count += 1;
        }

        return count;
    }

    /** 铺一条技能特效：池满就覆盖最短命的那条。 */
    private pushEffect(kind: EffectView["kind"], x: number, z: number, angle: number): void {
        let slot = this.effectPool.find((effect) => effect.life <= 0);
        if (!slot) slot = this.effectPool.reduce((oldest, effect) => (effect.life < oldest.life ? effect : oldest));
        slot.kind = kind;
        slot.x = x;
        slot.z = z;
        slot.angle = angle;
        slot.life = 1;
    }

    /** 命中火花：以命中点为中心向外炸一圈。 */
    private burst(x: number, z: number): void {
        for (let i = 0; i < SPARKS_PER_HIT; i += 1) {
            if (this.sparks.length >= MAX_SPARKS) this.sparks.shift();
            const angle = (i / SPARKS_PER_HIT) * Math.PI * 2;
            const speed = 2.4 + (i % 2) * 0.8;
            this.sparks.push({
                x,
                y: 0.7,
                z,
                vx: Math.cos(angle) * speed,
                vy: 3 + (i % 2) * 0.8,
                vz: Math.sin(angle) * speed,
                life: SPARK_LIFE,
            });
        }
    }

    /** 伤害飘字：池满就覆盖最旧的一条。 */
    private pushFloat(x: number, z: number, text: string, crit: boolean, target: "boss" | "player"): void {
        let slot = this.floatPool.find((float) => float.life <= 0);
        if (!slot) {
            slot = this.floatPool.reduce((oldest, float) => (float.life < oldest.life ? float : oldest));
        }
        slot.worldX = x;
        slot.worldZ = z;
        slot.x = 0;
        slot.y = 0;
        slot.text = crit ? `${text}!` : text;
        slot.crit = crit;
        slot.life = 1;
        slot.target = target;
    }

    private showToast(text: string, life: number): void {
        this.toast = { text, life };
    }
}

/** Boss 动作 → HUD 文案。 */
function describeAction(action: string): string {
    if (action === "warmup") return "冲撞预警";
    if (action === "dash") return "冲撞中";
    if (action === "recover") return "硬直";
    return "游走";
}

/** 火花半径（世界单位）。 */
export const SPARK_SIZE = 0.12;

/** 供 client 判断"点到了哪一格"时用的世界→格换算（战斗里主要给调试用）。 */
export function worldToCell(x: number, z: number): { x: number; z: number } {
    return { x: Math.floor(x), z: Math.floor(z) };
}
