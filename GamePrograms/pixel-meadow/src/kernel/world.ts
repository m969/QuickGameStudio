/**
 * kernel · 世界数据与构造
 *
 * 定位：定义 World 的形状、创建世界、以及"往世界里放东西"的纯数据操作。
 *       World 的全部字段都能 JSON 往返（TEMPLATE-SPEC §4），因此不含函数、不含循环引用。
 *
 * 不在这里做的事：推进时间（rules.step）、渲染、输入采集。
 */
import {
    ARENA_RADIUS,
    DEFAULT_ROOT_ID,
    GRASS,
    MAX_PLAYERS,
    PLAYER,
    ROUND_SECONDS,
    SPAWN_POINTS,
    isRootId,
    type Point2,
    type RootId,
} from "./config.ts";
import { makeRng, rngRange, type Rng } from "./rng.ts";

/** 地面平面上的二维点（y 由表现层决定，内核不关心）。 */
export interface Vec2 {
    x: number;
    z: number;
}

/** 对局阶段。 */
export type Phase = "playing" | "over";

/** 飞行物类型：灵矢（普攻直线弹）与炎符（命中爆炸火球）。 */
export type ProjectileKind = "bolt" | "fireball";

/** 地面区域类型：冰霜减速区、藤蔓减速区、延迟落雷预警区。 */
export type ZoneKind = "ice" | "wood" | "thunder";

/** 单个玩家的输入状态，由 applyIntent 覆盖写入。 */
export interface PlayerInput {
    steerX: number;
    steerZ: number;
    /** 瞄准世界点：普攻朝向、落点技能目标点都由它推导。 */
    aimX: number;
    aimZ: number;
    fire: boolean;
    skill: boolean;
    dash: boolean;
    ultimate: boolean;
}

/** 玩家状态（含本帧输入与全部冷却 / 状态计时）。 */
export interface PlayerState {
    id: string;
    name: string;
    isBot: boolean;
    colorIndex: number;
    rootId: RootId;
    x: number;
    z: number;
    /** 朝向弧度：atan2(方向 x, 方向 z)，只用于表现与无瞄准点时的回退。 */
    heading: number;
    hp: number;
    alive: boolean;
    respawnIn: number;
    spawnGuard: number;
    kills: number;
    deaths: number;
    /** 灵能槽 0..ENERGY.max，拾取灵草增加，释放奥义清空。 */
    energy: number;
    primaryCooldown: number;
    skillCooldown: number;
    dashCooldown: number;
    /** 定身剩余时间（不能移动与位移，仍可施法）。 */
    rootTime: number;
    /** 减速剩余时间与最强减速比例（0..1）。 */
    slowTime: number;
    slowFactor: number;
    /** 灼烧剩余时间、下次跳伤倒计时与伤害归属。 */
    burnTime: number;
    burnTick: number;
    burnOwnerId: string;
    /** 冲刺状态：剩余时间与方向。 */
    dashTime: number;
    dashX: number;
    dashZ: number;
    input: PlayerInput;
}

/** 飞行物状态：只存平面坐标与速度，高度属于表现。 */
export interface ProjectileState {
    id: number;
    ownerId: string;
    kind: ProjectileKind;
    x: number;
    z: number;
    vx: number;
    vz: number;
    life: number;
    radius: number;
}

/** 地面区域状态：冰 / 木区域周期刷新减速，落雷区域寿命归零时结算伤害。 */
export interface ZoneState {
    id: number;
    ownerId: string;
    kind: ZoneKind;
    x: number;
    z: number;
    radius: number;
    life: number;
    maxLife: number;
    tick: number;
}

/** 灵草（回血 + 充能）状态。 */
export interface GrassState {
    id: number;
    x: number;
    z: number;
}

/** 内核产出的一次性事件，由 present 消费成特效与提示。 */
export type GameEvent =
    | { type: "join"; playerId: string; name: string }
    | { type: "leave"; playerId: string; name: string }
    | { type: "shoot"; ownerId: string; x: number; z: number }
    | { type: "cast"; ownerId: string; rootId: RootId; x: number; z: number; radius: number }
    | { type: "explode"; ownerId: string; kind: "fireball" | "thunder" | "ultimate"; rootId: RootId | null; x: number; z: number; radius: number }
    | { type: "hit"; ownerId: string; targetId: string; x: number; z: number; damage: number; rootId: RootId | null }
    | { type: "pickup"; x: number; z: number; playerId: string; energy: number; heal: number }
    | { type: "kill"; killerId: string; killerName: string; victimId: string; victimName: string; x: number; z: number }
    | { type: "respawn"; playerId: string; x: number; z: number }
    | { type: "end"; winnerId: string | null; winnerName: string; score: number }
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
    phase: Phase;
    winnerId: string | null;
    winnerName: string;
    players: PlayerState[];
    projectiles: ProjectileState[];
    zones: ZoneState[];
    pickups: GrassState[];
    /** 待消费事件；drainEvents 之后清空。 */
    events: GameEvent[];
    /** 已推进的步数，用于复现对拍。 */
    ticks: number;
    nextProjectileId: number;
    nextZoneId: number;
    nextPickupId: number;
    /** 距离下一次尝试生成灵草的倒计时（秒）。 */
    grassTimer: number;
}

/** 按 id 查玩家；找不到返回 null。 */
export function findPlayer(world: World, playerId: string): PlayerState | null {
    for (const player of world.players) {
        if (player.id === playerId) return player;
    }
    return null;
}

/** 创建一个空世界（还没有玩家）。 */
export function createWorld(opts: { seed: number }): World {
    const seed = opts.seed >>> 0;
    return {
        seed,
        rng: makeRng(seed),
        time: 0,
        timeLeft: ROUND_SECONDS,
        phase: "playing",
        winnerId: null,
        winnerName: "",
        players: [],
        projectiles: [],
        zones: [],
        pickups: [],
        events: [],
        ticks: 0,
        nextProjectileId: 1,
        nextZoneId: 1,
        nextPickupId: 1,
        grassTimer: GRASS.firstDelay,
    };
}

/** 创建默认输入状态：瞄准点默认朝角色前方 4 单位，避免开局方向为零。 */
function idleInput(x: number, z: number, heading: number): PlayerInput {
    return {
        steerX: 0,
        steerZ: 0,
        aimX: x + Math.sin(heading) * 4,
        aimZ: z + Math.cos(heading) * 4,
        fire: false,
        skill: false,
        dash: false,
        ultimate: false,
    };
}

/** 把玩家放到指定出生点并重置可重生状态；preserveStats 为 false 时同时清空击败 / 阵亡。 */
export function placeAtSpawn(player: PlayerState, point: Point2, preserveStats: boolean): void {
    player.x = point.x;
    player.z = point.z;
    player.heading = Math.atan2(-point.x, -point.z);
    player.hp = PLAYER.maxHp;
    player.alive = true;
    player.respawnIn = 0;
    player.spawnGuard = PLAYER.spawnGuard;
    player.energy = 0;
    player.primaryCooldown = 0;
    player.skillCooldown = 0;
    player.dashCooldown = 0;
    player.rootTime = 0;
    player.slowTime = 0;
    player.slowFactor = 0;
    player.burnTime = 0;
    player.burnTick = 0;
    player.burnOwnerId = "";
    player.dashTime = 0;
    player.dashX = 0;
    player.dashZ = 0;
    player.input = idleInput(player.x, player.z, player.heading);
    if (!preserveStats) {
        player.kills = 0;
        player.deaths = 0;
    }
}

/**
 * 挑选当前对玩家最"安全"的出生点：取离所有存活其他玩家最近距离最大的点。
 * 没有其他存活玩家时选第一个点。固定遍历顺序，不消耗 rng。
 */
export function chooseSpawnPoint(world: World, excludeId?: string): Point2 {
    let best = SPAWN_POINTS[0];
    let bestScore = -1;
    for (const point of SPAWN_POINTS) {
        let nearest = Number.POSITIVE_INFINITY;
        for (const other of world.players) {
            if (other.id === excludeId || !other.alive) continue;
            const distance = Math.hypot(other.x - point.x, other.z - point.z);
            if (distance < nearest) nearest = distance;
        }
        const score = nearest === Number.POSITIVE_INFINITY ? Number.MAX_SAFE_INTEGER : nearest;
        if (score > bestScore) {
            bestScore = score;
            best = point;
        }
    }
    return best;
}

/** 分配最小的未占用配色索引；满员或找不到时返回玩家数取模。 */
function allocateColorIndex(world: World): number {
    const used = new Set(world.players.map((player) => player.colorIndex));
    for (let i = 0; i < MAX_PLAYERS; i += 1) {
        if (!used.has(i)) return i;
    }
    return world.players.length % MAX_PLAYERS;
}

/**
 * 往世界里加入一名玩家。
 * 房间满员或 id 重复时返回 null；成功后推送 join 事件。
 */
export function addPlayer(
    world: World,
    opts: { id: string; name: string; isBot?: boolean; rootId?: RootId }
): PlayerState | null {
    if (world.players.length >= MAX_PLAYERS) return null;
    if (findPlayer(world, opts.id)) return null;

    const rootId = isRootId(opts.rootId) ? opts.rootId : DEFAULT_ROOT_ID;
    const colorIndex = allocateColorIndex(world);
    const point = chooseSpawnPoint(world);
    const player: PlayerState = {
        id: opts.id,
        name: opts.name,
        isBot: opts.isBot === true,
        colorIndex,
        rootId,
        x: point.x,
        z: point.z,
        heading: Math.atan2(-point.x, -point.z),
        hp: PLAYER.maxHp,
        alive: true,
        respawnIn: 0,
        spawnGuard: PLAYER.spawnGuard,
        kills: 0,
        deaths: 0,
        energy: 0,
        primaryCooldown: 0,
        skillCooldown: 0,
        dashCooldown: 0,
        rootTime: 0,
        slowTime: 0,
        slowFactor: 0,
        burnTime: 0,
        burnTick: 0,
        burnOwnerId: "",
        dashTime: 0,
        dashX: 0,
        dashZ: 0,
        input: idleInput(point.x, point.z, Math.atan2(-point.x, -point.z)),
    };
    world.players.push(player);
    world.events.push({ type: "join", playerId: player.id, name: player.name });
    return player;
}

/** 移除玩家，同时清掉属于他的飞行物与地面区域，并推送 leave 事件。 */
export function removePlayer(world: World, playerId: string): boolean {
    const index = world.players.findIndex((player) => player.id === playerId);
    if (index < 0) return false;
    const [player] = world.players.splice(index, 1);
    world.projectiles = world.projectiles.filter((projectile) => projectile.ownerId !== playerId);
    world.zones = world.zones.filter((zone) => zone.ownerId !== playerId);
    world.events.push({ type: "leave", playerId, name: player.name });
    return true;
}

/** 把坐标夹进当前圆形场地（按给定半径扣掉边缘）。 */
export function clampToArena(x: number, z: number, radius: number): Vec2 {
    const limit = ARENA_RADIUS - radius;
    const distance = Math.hypot(x, z);
    if (distance <= limit || distance === 0) return { x, z };
    const scale = limit / distance;
    return { x: x * scale, z: z * scale };
}

/**
 * 在随机候选点长出一株灵草。
 * 优先选当前没有灵草的候选点；所有点都占用时仍随机落在其中一点。
 * 每次调用消耗一次 world.rng，保持同种子 + 同意图流的可复现。
 */
export function spawnGrass(world: World): GrassState {
    const spots = GRASS.spots;
    const start = Math.floor(rngRange(world.rng, 0, spots.length));
    let chosen = spots[start % spots.length];
    for (let i = 0; i < spots.length; i += 1) {
        const spot = spots[(start + i) % spots.length];
        const occupied = world.pickups.some((pickup) => pickup.x === spot.x && pickup.z === spot.z);
        if (!occupied) {
            chosen = spot;
            break;
        }
    }
    const pickup: GrassState = { id: world.nextPickupId, x: chosen.x, z: chosen.z };
    world.nextPickupId += 1;
    world.pickups.push(pickup);
    return pickup;
}

/**
 * 把世界重置回开局状态：保留玩家席位、身份、配色与灵根，清空分数 / 弹体 / 区域 / 灵草并重新分散出生。
 * 不消耗 rng，不推送 restart 事件（由 applyIntent 负责推送，保持 resetWorld 本身纯净）。
 */
export function resetWorld(world: World): void {
    world.time = 0;
    world.timeLeft = ROUND_SECONDS;
    world.phase = "playing";
    world.winnerId = null;
    world.winnerName = "";
    world.projectiles = [];
    world.zones = [];
    world.pickups = [];
    world.nextProjectileId = 1;
    world.nextZoneId = 1;
    world.nextPickupId = 1;
    world.grassTimer = GRASS.firstDelay;
    world.ticks = 0;

    const count = world.players.length;
    world.players.forEach((player, index) => {
        const point = SPAWN_POINTS[Math.floor((index * SPAWN_POINTS.length) / Math.max(1, count)) % SPAWN_POINTS.length];
        placeAtSpawn(player, point, false);
    });
}
