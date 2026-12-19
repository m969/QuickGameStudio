/**
 * kernel · 世界数据与构造
 *
 * 定位：定义 World 的形状、创建世界、增删玩家、重开对局等纯数据操作。
 *       World 的全部字段都能 JSON 往返（TEMPLATE-SPEC §4）：不含函数、不含循环引用。
 *
 * 不在这里做的事：推进时间（rules.step）、渲染、输入采集。
 */
import {
    ARENA_RADIUS,
    COLOR_COUNT,
    MAX_PLAYERS,
    PLAYER,
    ROUND_SECONDS,
    SPAWN_POINTS,
} from "./config.ts";
import { makeRng, rngNext, type Rng } from "./rng.ts";

/** 地面平面上的二维点。 */
export interface Vec2 {
    x: number;
    z: number;
}

/** 一名玩家的输入状态（客户端意图写入、内核 step 消费；机器人由 AI 写入）。 */
export interface InputState {
    /** 世界空间移动方向，长度 0..1（已由客户端按镜头方向换算好）。 */
    moveX: number;
    moveZ: number;
    /** 是否按住开火。 */
    fire: boolean;
    /** 是否按住开镜（降低移速与视野）。 */
    ads: boolean;
    /** 本步是否请求冲刺（消费后清零）。 */
    dash: boolean;
}

/** 玩家状态（含真人、机器人、在线玩家）。 */
export interface PlayerState {
    id: string;
    name: string;
    isBot: boolean;
    /** 配色索引 0..7，服务器/本地创建时分配，用于渲染层区分阵营颜色。 */
    colorIndex: number;
    x: number;
    z: number;
    /** 水平朝向（弧度，0 朝 +Z）。 */
    yaw: number;
    /** 俯仰（弧度，正数抬头）。 */
    pitch: number;
    hp: number;
    alive: boolean;
    /** 剩余重生等待（秒）。 */
    respawnIn: number;
    /** 重生保护剩余（秒）。 */
    spawnGuard: number;
    fireCooldown: number;
    dashCooldown: number;
    dashTime: number;
    dashX: number;
    dashZ: number;
    kills: number;
    deaths: number;
    input: InputState;
}

/** 能量弹状态。 */
export interface BulletState {
    id: number;
    ownerId: string;
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    /** 剩余寿命（秒）。 */
    life: number;
}

/** 对局阶段。 */
export type Phase = "playing" | "over";

/** 内核产出的一次性事件，由 present 消费成特效 / 飘字，由 server 广播。 */
export type GameEvent =
    | { type: "join"; playerId: string; name: string }
    | { type: "leave"; playerId: string; name: string }
    | { type: "dash"; playerId: string; x: number; z: number }
    | { type: "shot"; ownerId: string; x: number; y: number; z: number; vx: number; vy: number; vz: number }
    | { type: "hit"; ownerId: string; targetId: string; x: number; y: number; z: number; damage: number }
    | { type: "kill"; killerId: string; killerName: string; victimId: string; victimName: string; x: number; z: number }
    | { type: "impact"; x: number; y: number; z: number; kind: "obstacle" | "wall" }
    | { type: "respawn"; playerId: string; x: number; z: number }
    | { type: "end"; winnerId: string | null; winnerName: string }
    | { type: "restart" };

/** 完整世界状态。可变，但只能由 rules 里的函数修改。 */
export interface World {
    /** 房间/对局种子，重开不变。 */
    seed: number;
    /** 唯一随机源。 */
    rng: Rng;
    /** 累计对局时间（秒）。 */
    time: number;
    /** 剩余时间（秒），归零即结束。 */
    timeLeft: number;
    /** 对局阶段。 */
    phase: Phase;
    /** 胜者 id（平局为 null）。 */
    winnerId: string | null;
    /** 胜者昵称（平局为空串）。 */
    winnerName: string;
    players: PlayerState[];
    bullets: BulletState[];
    /** 下一颗子弹的自增 id。 */
    nextBulletId: number;
    /** 待消费事件；drainEvents 之后清空。 */
    events: GameEvent[];
    /** 已推进的步数，用于复现对拍。 */
    ticks: number;
}

/** 创建一个空世界；玩家通过 addPlayer 加入。 */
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
        bullets: [],
        nextBulletId: 1,
        events: [],
        ticks: 0,
    };
}

/**
 * 选一个出生点：对每个候选点计算"到最近存活玩家的距离"，
 * 取最大者；并列时用 rng 决定起点，保证结果可复现。
 */
export function chooseSpawn(world: World): Vec2 {
    const count = SPAWN_POINTS.length;
    const start = Math.floor(rngNext(world.rng) * count);
    let best = SPAWN_POINTS[start];
    let bestScore = -1;

    for (let offset = 0; offset < count; offset += 1) {
        const point = SPAWN_POINTS[(start + offset) % count];
        let nearest = Number.POSITIVE_INFINITY;
        for (const other of world.players) {
            if (!other.alive) continue;
            const distance = Math.hypot(other.x - point.x, other.z - point.z);
            if (distance < nearest) nearest = distance;
        }
        if (nearest > bestScore) {
            bestScore = nearest;
            best = point;
        }
    }
    return { x: best.x, z: best.z };
}

/** 给新玩家分配一个最小的空闲配色索引。 */
function allocateColor(world: World): number {
    const used = new Set(world.players.map((player) => player.colorIndex));
    for (let i = 0; i < COLOR_COUNT; i += 1) {
        if (!used.has(i)) return i;
    }
    return world.players.length % COLOR_COUNT;
}

/** 把一名玩家重置为满血存活状态并放到指定出生点。 */
function placeAtSpawn(player: PlayerState, point: Vec2): void {
    player.x = point.x;
    player.z = point.z;
    player.hp = PLAYER.maxHp;
    player.alive = true;
    player.respawnIn = 0;
    player.spawnGuard = PLAYER.spawnGuard;
    player.dashTime = 0;
    player.dashX = 0;
    player.dashZ = 0;
    player.dashCooldown = 0;
    player.fireCooldown = 0;
    // 面向场地中心，开局不至于背对人群
    player.yaw = Math.atan2(-point.x, -point.z);
    player.pitch = 0;
    player.input = { moveX: 0, moveZ: 0, fire: false, ads: false, dash: false };
}

/**
 * 加入一名玩家。已存在同 id 时直接返回既有玩家（重连场景）。
 * 新玩家出生点由 chooseSpawn 决定（消耗 world.rng）。
 */
export function addPlayer(world: World, opts: { id: string; name: string; isBot?: boolean }): PlayerState | null {
    const existing = world.players.find((player) => player.id === opts.id);
    if (existing) return existing;
    if (world.players.length >= MAX_PLAYERS) return null;

    const spawn = chooseSpawn(world);
    const player: PlayerState = {
        id: opts.id,
        name: opts.name,
        isBot: opts.isBot === true,
        colorIndex: allocateColor(world),
        x: spawn.x,
        z: spawn.z,
        yaw: 0,
        pitch: 0,
        hp: PLAYER.maxHp,
        alive: true,
        respawnIn: 0,
        spawnGuard: PLAYER.spawnGuard,
        fireCooldown: 0,
        dashCooldown: 0,
        dashTime: 0,
        dashX: 0,
        dashZ: 0,
        kills: 0,
        deaths: 0,
        input: { moveX: 0, moveZ: 0, fire: false, ads: false, dash: false },
    };
    placeAtSpawn(player, spawn);
    world.players.push(player);
    world.events.push({ type: "join", playerId: player.id, name: player.name });
    return player;
}

/** 移除玩家（SSE 断开时由 server 调用），同时清掉他还在飞的子弹。 */
export function removePlayer(world: World, playerId: string): boolean {
    const index = world.players.findIndex((player) => player.id === playerId);
    if (index < 0) return false;
    const [player] = world.players.splice(index, 1);
    world.bullets = world.bullets.filter((bullet) => bullet.ownerId !== playerId);
    world.events.push({ type: "leave", playerId: player.id, name: player.name });
    return true;
}

/** 重置回开局状态：保留玩家席位与配色，清空分数、子弹与位置。 */
export function resetRound(world: World): void {
    world.time = 0;
    world.timeLeft = ROUND_SECONDS;
    world.phase = "playing";
    world.winnerId = null;
    world.winnerName = "";
    world.bullets = [];
    world.nextBulletId = 1;
    world.ticks = 0;

    world.players.forEach((player, index) => {
        const point = SPAWN_POINTS[player.colorIndex % SPAWN_POINTS.length] ?? SPAWN_POINTS[index % SPAWN_POINTS.length];
        player.kills = 0;
        player.deaths = 0;
        placeAtSpawn(player, point);
    });
    world.events.push({ type: "restart" });
}

/** 把坐标夹进圆形场地（扣除角色半径）。 */
export function clampToArena(x: number, z: number, radius: number): Vec2 {
    const limit = ARENA_RADIUS - radius;
    const distance = Math.hypot(x, z);
    if (distance <= limit || distance === 0) return { x, z };
    const scale = limit / distance;
    return { x: x * scale, z: z * scale };
}
