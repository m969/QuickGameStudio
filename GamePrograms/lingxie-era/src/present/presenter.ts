/**
 * present · 表现层
 *
 * 定位：把内核快照加工成渲染层能直接用的视图数据（ViewModel）——
 *       实体插值、45° 相机姿态、HUD 数值、目标/潮汐信息、技能与灵械视图，
 *       以及消费事件生成的火花 / 光环 / 消息条。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three、不碰 DOM、不使用真正意义上的随机源。
 *       火花方向用"事件坐标 + 序号"算出来，确定且无需 rng。
 */
import {
    HUB,
    INTERACT_RANGE,
    MODULE_COSTS,
    MODULE_SLOTS,
    MODULES,
    REALMS,
    distance2D,
    expRatio,
    getMonsterDef,
    getNodeDef,
    playerMaxHp,
    realmFor,
    resolveSkill,
    type GameEvent,
    type Snapshot,
} from "../kernel/index.ts";
import { cameraHeightFor, cameraPose, type CameraPose } from "./camera.ts";

/** 同时存在的火花上限；超出时丢掉最旧的（固定容量池，不随事件无限增长）。渲染层容量与它对齐。 */
export const MAX_SPARKS = 256;

/** 火花存活时间（秒）。 */
export const SPARK_LIFE = 0.5;

/** 光环特效上限。 */
export const MAX_RINGS = 24;

/** 飘字特效上限。 */
export const MAX_FLOATS = 48;

/** 火花色调：渲染层按它选颜色。 */
export type SparkTone = "cyan" | "purple" | "green" | "gold" | "red";

/** 一颗火花。由事件生成，只影响表现。 */
export interface Spark {
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    /** 剩余寿命（秒），到 0 即回收。 */
    life: number;
    tone: SparkTone;
}

/** 一条世界空间飘字（伤害 / 受击 / 治疗 / 增益），由 HUD 投影到屏幕。 */
export interface FloatText {
    id: number;
    x: number;
    y: number;
    z: number;
    text: string;
    tone: "damage" | "hurt" | "heal" | "gain";
    life: number;
    maxLife: number;
}

/** 一圈扩散光环。 */
export interface RingFx {
    x: number;
    y: number;
    z: number;
    /** 当前半径（每帧由 update 按寿命推进）。 */
    radius: number;
    startRadius: number;
    endRadius: number;
    life: number;
    maxLife: number;
    kind: string;
}

/** HUD 技能槽视图。 */
export interface SkillView {
    index: 0 | 1 | 2;
    key: string;
    name: string;
    description: string;
    cooldownMax: number;
    cooldown: number;
    ready: boolean;
}

/** HUD 灵械模块卡片视图。 */
export interface ModuleView {
    id: string;
    name: string;
    description: string;
    slot: string;
    equipped: boolean;
    owned: boolean;
    /** 解锁所需灵械核心（已拥有为 0）。 */
    cost: number;
}

/** 玩家视图（含自己与远端玩家）。 */
export interface PlayerView {
    id: string;
    name: string;
    x: number;
    y: number;
    z: number;
    heading: number;
    isSelf: boolean;
    realmName: string;
    /** 远端玩家名字牌上的血量条比例。 */
    hpRatio: number;
    shieldRatio: number;
}

/** 怪物视图。 */
export interface MonsterView {
    id: number;
    typeId: string;
    name: string;
    x: number;
    y: number;
    z: number;
    heading: number;
    hp: number;
    maxHp: number;
    hpRatio: number;
    alive: boolean;
    scale: number;
    elite: boolean;
    isBoss: boolean;
    radius: number;
    /** 头顶血条的抬高高度（世界单位，已按怪物模型比例估算）。 */
    headY: number;
}

/** 灵机节点视图。 */
export interface NodeView {
    id: string;
    kind: "spirit" | "rich";
    name: string;
    x: number;
    z: number;
    active: boolean;
}

/** 追踪投射物视图。 */
export interface ProjectileView {
    id: number;
    kind: "sword" | "swarm";
    x: number;
    y: number;
    z: number;
    heading: number;
}

/** 当前锁定目标。 */
export interface TargetView {
    id: number;
    name: string;
    hp: number;
    maxHp: number;
    ratio: number;
    elite: boolean;
    isBoss: boolean;
    distance: number;
}

/** 潮汐事件视图。 */
export interface TideView {
    phase: "calm" | "tide";
    seconds: number;
    label: string;
    contribution: number;
}

/** HUD 消息条。 */
export interface MessageView {
    id: number;
    text: string;
    tone: "info" | "good" | "warn" | "gold";
}

/** 自己（本地玩家）的完整状态视图。 */
export interface SelfView {
    id: string;
    name: string;
    x: number;
    z: number;
    heading: number;
    realmLevel: number;
    realmName: string;
    nextRealmName: string | null;
    hp: number;
    maxHp: number;
    shield: number;
    shieldRatio: number;
    exp: number;
    expToNext: number | null;
    expProgress: number;
    /** 灵械核心余额。 */
    cores: number;
    skills: SkillView[];
    modules: ModuleView[];
    equippedCount: number;
    moduleSlots: number;
    targetId: number | null;
}

/** HUD 需要的聚合数据。 */
export interface HudData {
    tide: TideView;
    target: TargetView | null;
    boss: { name: string; hp: number; maxHp: number; ratio: number } | null;
    bossDefeated: boolean;
    gatherHint: string | null;
    messages: MessageView[];
    online: number;
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    time: number;
    self: SelfView | null;
    players: PlayerView[];
    monsters: MonsterView[];
    nodes: NodeView[];
    projectiles: ProjectileView[];
    camera: CameraPose;
    hud: HudData;
    sparks: Spark[];
    rings: RingFx[];
    floats: FloatText[];
}

/** 线性插值。 */
function lerp(from: number, to: number, t: number): number {
    return from + (to - from) * t;
}

/** 各类怪物头顶血条的抬高高度（对应 scene.ts 的程序化模型比例，避免血条插进模型里）。 */
function monsterHeadY(typeId: string): number {
    if (typeId === "boss") return 6.2;
    if (typeId === "golem") return 2.45;
    if (typeId === "wraith") return 2.85;
    return 1.65;
}

/** 各类光环的起始 / 结束半径与寿命（秒）。 */
const RING_SPECS: Record<string, { start: number; end: number; life: number }> = {
    heal: { start: 0.8, end: 4.6, life: 0.7 },
    levelup: { start: 0.8, end: 6.5, life: 0.9 },
    tide: { start: 3.5, end: 16, life: 1.4 },
    boss: { start: 2, end: 7.5, life: 0.9 },
    bossDown: { start: 2, end: 12, life: 1.2 },
    death: { start: 0.8, end: 5, life: 0.8 },
    gather: { start: 0.4, end: 2.2, life: 0.5 },
};

export class Presenter {
    private sparks: Spark[] = [];
    private rings: RingFx[] = [];
    private floats: FloatText[] = [];
    private nextFloatId = 1;
    private messages: Array<MessageView & { life: number }> = [];
    private nextMessageId = 1;

    /**
     * 消费内核事件：生成火花 / 光环 / 消息条。
     * 带 playerId 的个人日志只对本人显示；全服日志对所有人显示。
     */
    consume(events: GameEvent[], selfId: string): void {
        for (const event of events) {
            if (event.type === "hit") {
                this.consumeHit(event.x, event.z, event.kind);
            } else if (event.type === "ring") {
                this.addRing(event.kind, event.x, event.z);
            } else if (event.type === "float") {
                if (this.floats.length >= MAX_FLOATS) this.floats.shift();
                this.floats.push({
                    id: this.nextFloatId,
                    x: event.x,
                    y: 2.0,
                    z: event.z,
                    text: event.text,
                    tone: event.tone,
                    life: 1.0,
                    maxLife: 1.0,
                });
                this.nextFloatId += 1;
            } else if (event.type === "log") {
                if (event.playerId !== undefined && event.playerId !== selfId) continue;
                this.messages.push({
                    id: this.nextMessageId,
                    text: event.text,
                    tone: event.tone,
                    life: 5.5,
                });
                this.nextMessageId += 1;
                while (this.messages.length > 6) this.messages.shift();
            }
        }
    }

    /** 推进表现动画：火花寿命 / 光环扩散 / 消息过期。由 client 每帧调用。 */
    update(dt: number): void {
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

        for (let i = this.rings.length - 1; i >= 0; i -= 1) {
            const ring = this.rings[i];
            ring.life -= dt;
            if (ring.life <= 0) {
                this.rings[i] = this.rings[this.rings.length - 1];
                this.rings.pop();
                continue;
            }
            const progress = 1 - ring.life / ring.maxLife;
            ring.radius = ring.startRadius + (ring.endRadius - ring.startRadius) * progress;
        }

        for (let i = this.floats.length - 1; i >= 0; i -= 1) {
            const float = this.floats[i];
            float.life -= dt;
            if (float.life <= 0) {
                this.floats.splice(i, 1);
                continue;
            }
            float.y += 1.25 * dt;
        }

        for (let i = this.messages.length - 1; i >= 0; i -= 1) {
            this.messages[i].life -= dt;
            if (this.messages[i].life <= 0) this.messages.splice(i, 1);
        }
    }

    /**
     * 生成视图数据。
     * @param cur    最新快照
     * @param prev   上一快照
     * @param alpha  当前帧在 prev→cur 之间的位置（0..1）
     * @param opts   aspect：画布宽高比；selfId：本地玩家 id
     */
    frame(cur: Snapshot, prev: Snapshot, alpha: number, opts: { aspect: number; selfId: string }): ViewModel {
        const selfId = opts.selfId;
        const prevPlayers = new Map(prev.players.map((player) => [player.id, player]));
        const prevMonsters = new Map(prev.monsters.map((monster) => [monster.id, monster]));
        const prevProjectiles = new Map(prev.projectiles.map((projectile) => [projectile.id, projectile]));
        const curSelf = cur.players.find((player) => player.id === selfId) ?? null;

        const selfX = curSelf ? lerp(prevPlayers.get(selfId)?.x ?? curSelf.x, curSelf.x, alpha) : HUB.x;
        const selfZ = curSelf ? lerp(prevPlayers.get(selfId)?.z ?? curSelf.z, curSelf.z, alpha) : HUB.z;

        const players: PlayerView[] = cur.players.map((player) => {
            const before = prevPlayers.get(player.id);
            const maxHp = playerMaxHp(player);
            return {
                id: player.id,
                name: player.name,
                x: lerp(before?.x ?? player.x, player.x, alpha),
                y: 0,
                z: lerp(before?.z ?? player.z, player.z, alpha),
                heading: player.heading,
                isSelf: player.id === selfId,
                realmName: realmFor(player.realm).name,
                hpRatio: maxHp > 0 ? Math.min(Math.max(player.hp / maxHp, 0), 1) : 0,
                shieldRatio: maxHp > 0 ? Math.min(Math.max(player.shield / maxHp, 0), 1) : 0,
            };
        });

        const monsters: MonsterView[] = cur.monsters.map((monster) => {
            const def = getMonsterDef(monster.typeId);
            const before = prevMonsters.get(monster.id);
            const hp = Math.max(0, monster.hp);
            const maxHp = Math.max(1, monster.maxHp);
            return {
                id: monster.id,
                typeId: monster.typeId,
                name: def.name,
                x: lerp(before?.x ?? monster.x, monster.x, alpha),
                y: 0,
                z: lerp(before?.z ?? monster.z, monster.z, alpha),
                heading: monster.heading,
                hp,
                maxHp,
                hpRatio: Math.min(Math.max(hp / maxHp, 0), 1),
                alive: monster.alive,
                scale: def.scale,
                elite: def.elite,
                isBoss: monster.typeId === "boss",
                radius: def.radius,
                headY: monsterHeadY(monster.typeId),
            };
        });

        const nodes: NodeView[] = cur.nodes.map((node) => {
            const def = getNodeDef(node.id);
            return {
                id: node.id,
                kind: node.kind,
                name: def.name,
                x: node.x,
                z: node.z,
                active: node.active,
            };
        });

        const projectiles: ProjectileView[] = cur.projectiles.map((projectile) => {
            const before = prevProjectiles.get(projectile.id);
            return {
                id: projectile.id,
                kind: projectile.kind,
                x: lerp(before?.x ?? projectile.x, projectile.x, alpha),
                y: 1.15,
                z: lerp(before?.z ?? projectile.z, projectile.z, alpha),
                heading: projectile.heading,
            };
        });

        const self = curSelf ? this.buildSelf(curSelf, selfX, selfZ) : null;

        const target: TargetView | null = (() => {
            if (!curSelf || curSelf.targetId === null) return null;
            const monster = cur.monsters.find((entry) => entry.id === curSelf.targetId && entry.alive);
            if (!monster) return null;
            const def = getMonsterDef(monster.typeId);
            const maxHp = Math.max(1, monster.maxHp);
            return {
                id: monster.id,
                name: def.name,
                hp: Math.max(0, monster.hp),
                maxHp,
                ratio: Math.min(Math.max(monster.hp / maxHp, 0), 1),
                elite: def.elite,
                isBoss: monster.typeId === "boss",
                distance: distance2D(selfX, selfZ, monster.x, monster.z),
            };
        })();

        const bossMonster = cur.monsters.find((monster) => monster.typeId === "boss" && monster.alive) ?? null;
        const boss = bossMonster
            ? {
                  name: getMonsterDef("boss").name,
                  hp: Math.max(0, bossMonster.hp),
                  maxHp: Math.max(1, bossMonster.maxHp),
                  ratio: Math.min(Math.max(bossMonster.hp / Math.max(1, bossMonster.maxHp), 0), 1),
              }
            : null;
        const bossDefeated = cur.tide.phase === "tide" && !cur.bossAlive;

        const gatherHint = this.findGatherHint(curSelf, cur.nodes);

        const seconds = Math.max(0, Math.ceil(cur.tide.timeLeft));
        const tideLabel =
            cur.tide.phase === "tide"
                ? `灵脉潮汐进行中 · 剩余 ${seconds} 秒`
                : `灵脉潮汐 ${seconds} 秒后开启`;
        const contribution = cur.tide.contributions[selfId] ?? 0;

        const height = cameraHeightFor(opts.aspect);
        const camera = cameraPose({ x: selfX, y: 0.7, z: selfZ }, height);

        return {
            time: cur.time,
            self,
            players,
            monsters,
            nodes,
            projectiles,
            camera,
            hud: {
                tide: {
                    phase: cur.tide.phase,
                    seconds,
                    label: tideLabel,
                    contribution,
                },
                target,
                boss,
                bossDefeated,
                gatherHint,
                messages: this.messages,
                online: cur.online,
            },
            sparks: this.sparks,
            rings: this.rings,
            floats: this.floats,
        };
    }

    /** 构造本地玩家视图：境界、经验、技能冷却与灵械装配都在这里换算。 */
    private buildSelf(
        player: Snapshot["players"][number],
        x: number,
        z: number
    ): SelfView {
        const def = realmFor(player.realm);
        const maxHp = playerMaxHp(player);
        const nextRealm = REALMS[player.realm + 1] ?? null;
        const skills: SkillView[] = [0, 1, 2].map((index) => {
            const slot = index as 0 | 1 | 2;
            const spec = resolveSkill(player, slot);
            const cooldown = player.cooldowns[slot];
            return {
                index: slot,
                key: spec.key,
                name: spec.name,
                description: spec.description,
                cooldownMax: spec.cooldown,
                cooldown,
                ready: cooldown <= 0,
            };
        });
        const modules: ModuleView[] = MODULES.map((module) => ({
            id: module.id,
            name: module.name,
            description: module.description,
            slot: module.slot,
            equipped: player.equipped.includes(module.id),
            owned: player.ownedModules.includes(module.id),
            cost: MODULE_COSTS[module.id] ?? 0,
        }));

        return {
            id: player.id,
            name: player.name,
            x,
            z,
            heading: player.heading,
            realmLevel: player.realm,
            realmName: def.name,
            nextRealmName: nextRealm ? nextRealm.name : null,
            hp: player.hp,
            maxHp,
            shield: player.shield,
            shieldRatio: maxHp > 0 ? Math.min(Math.max(player.shield / maxHp, 0), 1) : 0,
            exp: player.exp,
            expToNext: def.expToNext,
            expProgress: expRatio(player),
            cores: Math.max(0, Math.floor(player.cores)),
            skills,
            modules,
            equippedCount: player.equipped.length,
            moduleSlots: MODULE_SLOTS,
            targetId: player.targetId,
        };
    }

    /** 最近激活灵机节点在采集距离内时给出提示文案。 */
    private findGatherHint(
        player: Snapshot["players"][number] | null,
        nodes: Snapshot["nodes"]
    ): string | null {
        if (!player) return null;
        let bestLabel: string | null = null;
        let bestDistance = INTERACT_RANGE;
        for (const node of nodes) {
            if (!node.active) continue;
            const def = getNodeDef(node.id);
            const distance = distance2D(player.x, player.z, node.x, node.z) - def.radius;
            if (distance <= bestDistance) {
                bestDistance = distance;
                bestLabel = `按 E 采集${def.name}`;
            }
        }
        return bestLabel;
    }

    /** 生成一次命中 / 采集 / 受击火花。 */
    private consumeHit(
        x: number,
        z: number,
        kind: "sword" | "swarm" | "rail" | "thunder" | "chain" | "monster" | "gather" | "boss"
    ): void {
        const config: Record<typeof kind, { tone: SparkTone; count: number }> = {
            sword: { tone: "cyan", count: 6 },
            swarm: { tone: "cyan", count: 6 },
            rail: { tone: "cyan", count: 12 },
            thunder: { tone: "purple", count: 9 },
            chain: { tone: "purple", count: 9 },
            monster: { tone: "red", count: 6 },
            gather: { tone: "green", count: 10 },
            boss: { tone: "gold", count: 12 },
        };
        const { tone, count } = config[kind];
        this.burst(x, z, tone, count);
    }

    /** 在指定位置炸开一圈火花；方向按序号均分，因此不需要 rng 也确定可复现。 */
    private burst(x: number, z: number, tone: SparkTone, count: number): void {
        for (let i = 0; i < count; i += 1) {
            if (this.sparks.length >= MAX_SPARKS) this.sparks.shift();
            const angle = (i / count) * Math.PI * 2;
            const speed = 2.2 + (i % 3) * 0.7;
            this.sparks.push({
                x,
                y: 0.8,
                z,
                vx: Math.cos(angle) * speed,
                vy: 2.4 + (i % 2) * 0.9,
                vz: Math.sin(angle) * speed,
                life: SPARK_LIFE,
                tone,
            });
        }
    }

    /** 加一圈扩散光环；类型决定尺寸与寿命，未知类型使用 gather 参数兜底。 */
    private addRing(kind: string, x: number, z: number): void {
        const spec = RING_SPECS[kind] ?? RING_SPECS.gather;
        if (this.rings.length >= MAX_RINGS) this.rings.shift();
        this.rings.push({
            x,
            y: 0.08,
            z,
            radius: spec.start,
            startRadius: spec.start,
            endRadius: spec.end,
            life: spec.life,
            maxLife: spec.life,
            kind,
        });
    }
}

/** 火花实例半径（世界单位），供渲染层建几何体用（表现参数，写在这里而不是 render 底层）。 */
export const SPARK_SIZE = 0.14;
