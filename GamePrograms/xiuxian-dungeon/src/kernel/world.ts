/**
 * kernel · 世界数据与构造
 *
 * 定位：定义战斗世界的形状、创建世界，以及"往世界里放东西"的纯数据操作。
 *       World 的全部字段都能 JSON 往返（TEMPLATE-SPEC §4），联机时快照直接发它。
 *
 * 本款是**圆形擂台上的 Boss 战**：玩家走位躲预警、自动普攻、三个主动技能；
 * Boss 有前摇 → 冲刺 → 硬直的状态机。第一版只有一个 Boss 技能（冲撞）。
 *
 * 不在这里做的事：推进时间与判定（rules.step）、渲染、输入采集。
 */
import {
    ARENA_RADIUS,
    BOSS,
    BOSS_STATS,
    PLAYER,
    REALMS,
    ROUND_SECONDS,
    SKILLS,
    type RealmDef,
} from "./config.ts";
import { makeRng, type Rng } from "./rng.ts";

/** 平面坐标。 */
export interface Vec2 {
    x: number;
    z: number;
}

/** 战斗阶段：waiting 用于联机房间等待，单机直接进 fighting。 */
export type Phase = "waiting" | "fighting" | "victory" | "defeat";

/** 一位参战修士。 */
export interface PlayerState {
    id: string;
    name: string;
    realm: RealmDef;
    x: number;
    z: number;
    /** 朝向弧度（atan2(x, z) 的口径，与 three 的 rotation.y 对齐）。 */
    facing: number;
    hp: number;
    maxHp: number;
    alive: boolean;
    /** 当前移动意图（由 client 每帧写入，归一化后使用）。 */
    moveX: number;
    moveZ: number;
    /** 三个技能的剩余冷却（秒）。 */
    cds: number[];
    /** 普攻剩余冷却（秒）。 */
    autoCd: number;
    /** 无敌剩余时间（冲刺时短暂无敌）。 */
    invuln: number;
}

/** Boss 的行为阶段。 */
export type BossAction =
    | { kind: "idle"; timer: number }
    | { kind: "warmup"; skill: string; timer: number; angle: number }
    | { kind: "dash"; skill: string; timer: number; angle: number; travelled: number; hitPlayers: string[] }
    | { kind: "recover"; timer: number };

/** Boss 状态。 */
export interface BossState {
    x: number;
    z: number;
    facing: number;
    hp: number;
    maxHp: number;
    action: BossAction;
    /** 各技能剩余冷却。 */
    cds: Record<string, number>;
}

/** 地面预警：前摇期间亮起，结束时判定。 */
export interface HazardState {
    id: number;
    kind: "charge";
    x: number;
    z: number;
    angle: number;
    length: number;
    halfWidth: number;
    /** 前摇剩余（秒）。到了就转为"生效瞬间"。 */
    warmup: number;
    warmupTotal: number;
    /** 本次预警是否已经结算过伤害（避免同一条打两次）。 */
    resolved: boolean;
}

/** 内核产出的一次性事件，由 present 消费成特效或飘字。 */
export type GameEvent =
    | { type: "hit"; x: number; z: number; amount: number; crit: boolean; target: "boss" | "player" }
    | { type: "cast"; playerId: string; skill: string; x: number; z: number; angle: number }
    | { type: "bossWarmup"; skill: string; x: number; z: number; angle: number }
    | { type: "bossDash"; x: number; z: number }
    | { type: "playerDown"; playerId: string }
    | { type: "victory" }
    | { type: "defeat" }
    | { type: "restart" };

/** 完整战斗世界。可变，但只能由 rules 里的函数修改。 */
export interface World {
    seed: number;
    rng: Rng;
    phase: Phase;
    time: number;
    timeLeft: number;
    players: PlayerState[];
    boss: BossState;
    hazards: HazardState[];
    nextHazardId: number;
    events: GameEvent[];
    ticks: number;
}

/** 用境界定义造一位玩家。 */
export function createPlayer(id: string, name: string, realmIndex = 0): PlayerState {
    const realm = REALMS[Math.min(realmIndex, REALMS.length - 1)];
    return {
        id,
        name,
        realm,
        x: 0,
        z: 3.2,
        facing: Math.PI,
        hp: realm.hp,
        maxHp: realm.hp,
        alive: true,
        moveX: 0,
        moveZ: 0,
        cds: SKILLS.map(() => 0),
        autoCd: 0,
        invuln: 0,
    };
}

/**
 * 创建一局战斗。
 * 玩家站在南侧、Boss 站在北侧，中间留出躲第一轮冲撞的距离。
 */
export function createWorld(opts: { seed: number; realmIndex?: number; playerName?: string }): World {
    const seed = opts.seed >>> 0;
    const player = createPlayer("p1", opts.playerName ?? "道友", opts.realmIndex ?? 0);

    return {
        seed,
        rng: makeRng(seed),
        phase: "fighting",
        time: 0,
        timeLeft: ROUND_SECONDS,
        players: [player],
        boss: {
            x: 0,
            z: -3.2,
            facing: 0,
            hp: BOSS_STATS.hp,
            maxHp: BOSS_STATS.hp,
            action: { kind: "idle", timer: 1.6 },
            cds: { charge: 3 },
        },
        hazards: [],
        nextHazardId: 1,
        events: [],
        ticks: 0,
    };
}

/** 重置一局，保留 seed 与 rng 状态。 */
export function resetWorld(world: World, realmIndex = 0): void {
    const fresh = createWorld({ seed: world.seed, realmIndex, playerName: world.players[0]?.name });
    world.phase = fresh.phase;
    world.time = 0;
    world.timeLeft = ROUND_SECONDS;
    world.players = fresh.players;
    world.boss = fresh.boss;
    world.hazards = [];
    world.nextHazardId = 1;
    world.ticks = 0;
}

/**
 * 往世界里加一位玩家（联机用）。
 * 出生点按人数均匀分布在擂台南侧半圆，避免开局叠在一起。
 */
export function addPlayer(world: World, id: string, name: string, realmIndex = 0): PlayerState {
    const player = createPlayer(id, name, realmIndex);
    const index = world.players.length;
    const angle = Math.PI + (index / 4) * Math.PI;
    player.x = Math.sin(angle) * 3.4;
    player.z = Math.cos(angle) * 3.4;
    world.players.push(player);
    return player;
}

/** 移出玩家（断线）。全员离开时 phase 保持原样，由房间层决定销毁。 */
export function removePlayer(world: World, id: string): void {
    world.players = world.players.filter((player) => player.id !== id);
}

/** 把坐标夹进圆形擂台。 */
export function clampToArena(x: number, z: number, radius: number): Vec2 {
    const limit = ARENA_RADIUS - radius;
    const distance = Math.hypot(x, z);
    if (distance <= limit || distance === 0) return { x, z };
    const scale = limit / distance;
    return { x: x * scale, z: z * scale };
}

/** 两点距离。 */
export function distance(ax: number, az: number, bx: number, bz: number): number {
    return Math.hypot(ax - bx, az - bz);
}

/**
 * 扇形/直线命中判定：目标点是否落在以 (x,z) 为原点的扇区内。
 * @param angle 朝向（atan2(x, z) 口径）
 * @param reach 长度
 * @param halfWidth 半宽（点到中线的垂直距离上限）
 * @param halfAngle 半角（弧度），直线技能给小值即可
 */
export function inCone(
    x: number,
    z: number,
    angle: number,
    reach: number,
    halfWidth: number,
    halfAngle: number,
    tx: number,
    tz: number,
    targetRadius: number
): boolean {
    const dx = tx - x;
    const dz = tz - z;
    const forward = dx * Math.sin(angle) + dz * Math.cos(angle);
    if (forward < -targetRadius || forward > reach + targetRadius) return false;

    const lateral = Math.abs(dx * Math.cos(angle) - dz * Math.sin(angle));
    if (lateral > halfWidth + targetRadius) return false;

    // 再按角度收一次，让"斩"看起来确实是扇形而不是一个长方形。
    if (forward > 0.001) {
        const spread = Math.atan2(lateral, forward);
        if (spread > halfAngle) return false;
    }
    return true;
}

/** 玩家当前是否还能被伤害（死亡或无敌时不能）。 */
export function canBeHit(player: PlayerState): boolean {
    return player.alive && player.invuln <= 0;
}

/** Boss 是否处于可被打的阶段（前摇与硬直都能打，冲刺也能打——只是玩家自己危险）。 */
export function bossVulnerable(): boolean {
    return true;
}

/** 擂台外圈装饰半径，供渲染层用。 */
export const ARENA = { radius: ARENA_RADIUS, playerRadius: PLAYER.radius, bossRadius: BOSS.radius };
