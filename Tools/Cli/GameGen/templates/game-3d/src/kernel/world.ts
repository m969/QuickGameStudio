/**
 * kernel · 世界数据与构造
 *
 * 定位：定义 World 的形状、创建世界、以及"往世界里放东西"的纯数据操作。
 *       World 的全部字段都能 JSON 往返（TEMPLATE-SPEC §4），因此不含函数、不含循环引用。
 *
 * 不在这里做的事：推进时间（rules.step）、渲染、输入采集。
 */
import { ARENA_RADIUS, PICKUP, PLAYER, ROUND_SECONDS } from "./config.ts";
import { makeRng, rngRange, type Rng } from "./rng.ts";

/** 地面平面上的二维点（y 由表现层决定，内核不关心）。 */
export interface Vec2 {
    x: number;
    z: number;
}

/** 主角状态。heading 是朝向弧度，只用于表现，不参与判定。 */
export interface PlayerState {
    x: number;
    z: number;
    heading: number;
}

/** 目标状态。只存平面坐标，漂浮高度属于表现。 */
export interface PickupState {
    x: number;
    z: number;
}

/**
 * 本帧的输入意图（由 client 每帧通过 applyIntent 覆盖写入）。
 * 两者同时存在时 aim 优先——指针是"更明确的目标"。
 */
export interface InputState {
    steerX: number;
    steerZ: number;
    aim: Vec2 | null;
}

/** 对局阶段。 */
export type Phase = "playing" | "over";

/** 内核产出的一次性事件，由 present 消费成特效。 */
export type GameEvent =
    | { type: "pickup"; x: number; z: number }
    | { type: "end"; score: number }
    | { type: "restart" };

/** 完整世界状态。可变，但只能由 rules 里的函数修改。 */
export interface World {
    /** 生成种子，重开不变。 */
    seed: number;
    /** 唯一随机源。 */
    rng: Rng;
    /** 累计对局时间（秒）。 */
    time: number;
    /** 剩余时间（秒），归零即结束。 */
    timeLeft: number;
    score: number;
    phase: Phase;
    player: PlayerState;
    pickup: PickupState;
    input: InputState;
    /** 待消费事件；drainEvents 之后清空。 */
    events: GameEvent[];
    /** 已推进的步数，用于复现对拍。 */
    ticks: number;
}

/**
 * 创建一个新世界。
 * 玩家从场地中心出发，第一颗目标由 rng 决定位置，因此同 seed 的第一帧完全一致。
 */
export function createWorld(opts: { seed: number }): World {
    const seed = opts.seed >>> 0;
    const world: World = {
        seed,
        rng: makeRng(seed),
        time: 0,
        timeLeft: ROUND_SECONDS,
        score: 0,
        phase: "playing",
        player: { x: 0, z: 0, heading: 0 },
        pickup: { x: 0, z: 0 },
        input: { steerX: 0, steerZ: 0, aim: null },
        events: [],
        ticks: 0,
    };
    spawnPickup(world);
    return world;
}

/**
 * 在玩家周围的环带里随机放一颗目标。
 *
 * 为什么以玩家为中心而不是整场随机：竖屏视野窄，目标一旦跑到场地对面就看不到，
 * 玩法会退化成"盲走"。环带 [minRadius, maxRadius] 保证它总在相机视野内。
 */
export function spawnPickup(world: World): void {
    const angle = rngRange(world.rng, 0, Math.PI * 2);
    const distance = rngRange(world.rng, PICKUP.minRadius, PICKUP.maxRadius);

    let x = world.player.x + Math.cos(angle) * distance;
    let z = world.player.z + Math.sin(angle) * distance;

    // 环带可能越出场地边界，按半径等比收回到场内。
    const limit = ARENA_RADIUS - PICKUP.radius - 0.5;
    const radius = Math.hypot(x, z);
    if (radius > limit) {
        x = (x / radius) * limit;
        z = (z / radius) * limit;
    }

    world.pickup = { x, z };
}

/** 把主角夹进圆形场地（扣掉半个身位，方块不会探出边缘）。 */
export function clampPlayer(world: World): void {
    const limit = ARENA_RADIUS - PLAYER.size / 2;
    const radius = Math.hypot(world.player.x, world.player.z);
    if (radius <= limit) return;

    const scale = limit / radius;
    world.player.x *= scale;
    world.player.z *= scale;
}

/** 把世界重置回开局状态，但保留 seed 与 rng 的当前位置（保证后续随机仍可复现）。 */
export function resetWorld(world: World): void {
    world.time = 0;
    world.timeLeft = ROUND_SECONDS;
    world.score = 0;
    world.phase = "playing";
    world.player = { x: 0, z: 0, heading: 0 };
    world.input = { steerX: 0, steerZ: 0, aim: null };
    world.ticks = 0;
    spawnPickup(world);
}
