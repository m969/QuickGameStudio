/**
 * kernel · 世界数据与构造
 *
 * 定位：定义 World / PlayerState / ChestState / DropState 的形状与创建世界。
 *       World 的全部字段都能 JSON 往返（TEMPLATE-SPEC §4），不含函数、不含循环引用。
 *
 * 局内结构：players[0] 是本地/网络控制的真人玩家，其余是 AI 剑修（也按玩家规则行动、可被攻击）。
 */
import {
    ARENA_RADIUS,
    BOT_COUNT,
    BOT_NAMES,
    BOT_SPAWN_RADIUS,
    CHEST_COUNT,
    CHEST_RING_RADIUS,
    DEFAULT_WEAPON_ID,
    PLAYER_MAX_HP,
    ROUND_SECONDS,
    START_SHIELD,
} from "./config.ts";
import { makeRng, type Rng } from "./rng.ts";

/** 地面平面上的二维点（x 向右、z 向下）。 */
export interface Vec2 {
    x: number;
    z: number;
}

/** 真人玩家的输入状态（由 applyIntent 覆盖写入）。 */
export interface InputState {
    steerX: number;
    steerZ: number;
    /** 长按蓄势时指针落在地面的瞄准点；为 null 时按当前朝向出招。 */
    aim: Vec2 | null;
}

/** 玩家状态（真人与 AI 剑修共用同一套规则字段）。 */
export interface PlayerState {
    id: string;
    name: string;
    isBot: boolean;
    x: number;
    z: number;
    heading: number;
    hp: number;
    maxHp: number;
    /** 护盾层数：每次格挡消耗 1 层，挡下整次一剑斩。 */
    shield: number;
    weaponId: string;
    /** 是否正在蓄势（长按鼠标 / 攻击按钮）。 */
    charging: boolean;
    /** 已蓄势秒数 0..CHARGE_MAX。 */
    charge: number;
    attackCooldown: number;
    alive: boolean;
    respawnIn: number;
    /** 开局 / 重生短暂保护时间（秒），期间伤害记为格挡，便于玩家看清局势。 */
    guard: number;
    kills: number;
    deaths: number;
    /** AI 行为计时器（倒计时到 0 重新决策）。 */
    botTimer: number;
    /** AI 本次蓄势目标秒数。 */
    botChargeGoal: number;
    /** AI 游走目标点。 */
    botWanderX: number;
    botWanderZ: number;
}

/** 场景宝箱：被一剑斩命中即碎，掉落武器 / 道具，一段时间后重生。 */
export interface ChestState {
    id: number;
    x: number;
    z: number;
    alive: boolean;
    respawnIn: number;
}

/** 地面掉落物：玩家走近自动拾取。 */
export interface DropState {
    id: number;
    x: number;
    z: number;
    itemId: string;
    kind: "weapon" | "item";
}

/** 对局阶段。 */
export type Phase = "playing" | "over";

/** 内核产出的一次性事件，由 present 消费成飘字 / 剑气弧 / 日志。 */
export type GameEvent =
    | {
          type: "slash";
          playerId: string;
          x: number;
          z: number;
          dir: number;
          range: number;
          halfAngle: number;
          chargeRatio: number;
          isHuman: boolean;
      }
    | { type: "hit"; attackerId: string; targetId: string; damage: number; x: number; z: number }
    | { type: "shieldBlock"; attackerId: string; targetId: string; x: number; z: number }
    | { type: "kill"; killerId: string; victimId: string; x: number; z: number }
    | { type: "chestBreak"; chestId: number; x: number; z: number; itemId: string; kind: "weapon" | "item" }
    | { type: "pickup"; playerId: string; itemId: string; kind: "weapon" | "item"; x: number; z: number }
    | { type: "respawn"; playerId: string; x: number; z: number }
    | { type: "restart" };

/** 完整世界状态。可变，但只能由 rules 里的函数修改。 */
export interface World {
    seed: number;
    rng: Rng;
    time: number;
    timeLeft: number;
    phase: Phase;
    humanId: string;
    players: PlayerState[];
    chests: ChestState[];
    drops: DropState[];
    input: InputState;
    events: GameEvent[];
    ticks: number;
    nextEntityId: number;
}

/** 构造一个玩家默认状态。 */
function createPlayerState(opts: { id: string; name: string; isBot: boolean; x: number; z: number; heading: number }): PlayerState {
    return {
        id: opts.id,
        name: opts.name,
        isBot: opts.isBot,
        x: opts.x,
        z: opts.z,
        heading: opts.heading,
        hp: PLAYER_MAX_HP,
        maxHp: PLAYER_MAX_HP,
        shield: START_SHIELD,
        weaponId: DEFAULT_WEAPON_ID,
        charging: false,
        charge: 0,
        attackCooldown: 0,
        alive: true,
        respawnIn: 0,
        guard: 1.5,
        kills: 0,
        deaths: 0,
        botTimer: 0,
        botChargeGoal: 0.6,
        botWanderX: 0,
        botWanderZ: 0,
    };
}

/** 初始化宝箱布局：沿半径 14.4（原 4.8 的 3 倍）的圆均匀分布。 */
function createChests(startId: number): { chests: ChestState[]; nextId: number } {
    const chests: ChestState[] = [];
    let id = startId;
    for (let i = 0; i < CHEST_COUNT; i += 1) {
        const angle = (i / CHEST_COUNT) * Math.PI * 2 + Math.PI / CHEST_COUNT;
        const radius = CHEST_RING_RADIUS;
        chests.push({
            id: id++,
            x: Math.cos(angle) * radius,
            z: Math.sin(angle) * radius,
            alive: true,
            respawnIn: 0,
        });
    }
    return { chests, nextId: id };
}

/** 初始化局内玩家：真人在中心，AI 剑修围成一圈。 */
function createPlayers(): PlayerState[] {
    const players: PlayerState[] = [createPlayerState({ id: "you", name: "你", isBot: false, x: 0, z: 0, heading: 0 })];
    for (let i = 0; i < BOT_COUNT; i += 1) {
        const angle = (i / BOT_COUNT) * Math.PI * 2 + Math.PI / BOT_COUNT;
        const radius = BOT_SPAWN_RADIUS;
        const bot = createPlayerState({
            id: `bot-${i + 1}`,
            name: BOT_NAMES[i % BOT_NAMES.length],
            isBot: true,
            x: Math.cos(angle) * radius,
            z: Math.sin(angle) * radius,
            heading: angle + Math.PI,
        });
        // 开局给 AI 一点起步延迟，避免玩家刚进场就被围殴
        bot.botTimer = 1.1 + i * 0.35;
        bot.guard = 1.0;
        players.push(bot);
    }
    return players;
}

/**
 * 创建一个新世界：真人 + BOT_COUNT 名 AI 剑修 + CHEST_COUNT 个宝箱。
 * 初始布局固定；后续随机（掉落、AI 决策、重生点）全部来自 world.rng。
 */
export function createWorld(opts: { seed: number }): World {
    const seed = opts.seed >>> 0;
    const chestInit = createChests(1);
    return {
        seed,
        rng: makeRng(seed),
        time: 0,
        timeLeft: ROUND_SECONDS,
        phase: "playing",
        humanId: "you",
        players: createPlayers(),
        chests: chestInit.chests,
        drops: [],
        input: { steerX: 0, steerZ: 0, aim: null },
        events: [],
        ticks: 0,
        nextEntityId: chestInit.nextId,
    };
}

/** 把世界重置回开局状态（保留 seed 与 rng 当前位置，保证后续随机仍可复现）。 */
export function resetWorld(world: World): void {
    const chestInit = createChests(1);
    world.time = 0;
    world.timeLeft = ROUND_SECONDS;
    world.phase = "playing";
    world.players = createPlayers();
    world.chests = chestInit.chests;
    world.drops = [];
    world.input = { steerX: 0, steerZ: 0, aim: null };
    world.ticks = 0;
    world.nextEntityId = chestInit.nextId;
}

/** 把位置夹进圆形擂台（扣掉实体半径）。 */
export function clampToArena(x: number, z: number, radius: number): Vec2 {
    const limit = ARENA_RADIUS - radius;
    const distance = Math.hypot(x, z);
    if (distance <= limit) return { x, z };
    const scale = limit / distance;
    return { x: x * scale, z: z * scale };
}
