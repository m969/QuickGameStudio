/**
 * kernel · 世界数据与构造
 *
 * 定位：定义 World / PlayerState / ChestState / DropState 的形状与创建世界。
 *       World 的全部字段都能 JSON 往返（TEMPLATE-SPEC §4），不含函数、不含循环引用。
 *
 * 局内结构：players[0] 是本地/网络控制的真人玩家，其余是 AI 剑修（也按玩家规则行动、可被攻击）。
 * 古剑台半径 94.5，宝箱分三圈（半径 26 / 46 / 66，每圈 6 个）；障碍物布局来自 config.ts 的 OBSTACLES。
 */
import {
    BOT_COUNT,
    BOT_NAMES,
    BOT_SPAWN_ANGLES,
    BOT_SPAWN_RADII,
    CHEST_RADIUS,
    CHEST_RING_RADII,
    DEFAULT_WEAPON_ID,
    OBSTACLES,
    PLAYER_MAX_HP,
    WALLS,
    distancePointToSegment,
    PLAYER_RADIUS,
    ROUND_SECONDS,
    START_SHIELD,
} from "./config.ts";
import { resolveArenaPosition } from "./collision.ts";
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

/**
 * 初始化宝箱布局：三圈（半径 26 / 46 / 66）× 6 个，每圈按 60° 均布并错开角度。
 * 落在障碍物上时沿圆周偏移重试，保证宝箱不会嵌进建筑 / 岩石 / 灵泉池里。
 */
function createChests(startId: number): { chests: ChestState[]; nextId: number } {
    const chests: ChestState[] = [];
    const placed: Vec2[] = [];
    let id = startId;

    CHEST_RING_RADII.forEach((ringRadius, ringIndex) => {
        const count = 6;
        const baseAngle = (ringIndex * 23 + ringIndex * 41) * (Math.PI / 180);
        for (let i = 0; i < count; i += 1) {
            let angle = (i / count) * Math.PI * 2 + baseAngle;
            let point: Vec2 | null = null;

            for (let attempt = 0; attempt < 72; attempt += 1) {
                const x = Math.cos(angle) * ringRadius;
                const z = Math.sin(angle) * ringRadius;
                let clear = true;
                for (const obstacle of OBSTACLES) {
                    if (Math.hypot(obstacle.x - x, obstacle.z - z) < obstacle.radius + CHEST_RADIUS + 1.2) {
                        clear = false;
                        break;
                    }
                }
                if (clear) {
                    for (const wall of WALLS) {
                        const distance = distancePointToSegment(x, z, wall.x1, wall.z1, wall.x2, wall.z2);
                        if (distance < wall.thickness / 2 + CHEST_RADIUS + 1.2) {
                            clear = false;
                            break;
                        }
                    }
                }
                if (clear) {
                    for (const previous of placed) {
                        if (Math.hypot(previous.x - x, previous.z - z) < 5.0) {
                            clear = false;
                            break;
                        }
                    }
                }
                if (clear) {
                    point = { x, z };
                    break;
                }
                angle += (Math.PI * 2) / 72;
            }

            if (!point) {
                const fallbackAngle = (i / count) * Math.PI * 2 + baseAngle;
                point = { x: Math.cos(fallbackAngle) * ringRadius, z: Math.sin(fallbackAngle) * ringRadius };
            }
            placed.push(point);
            chests.push({ id: id++, x: point.x, z: point.z, alive: true, respawnIn: 0 });
        }
    });

    return { chests, nextId: id };
}

/** 初始化局内玩家：真人在古剑台中心，AI 剑修分布在四个斜向方位（半径 34 / 50 交替）。 */
function createPlayers(): PlayerState[] {
    const players: PlayerState[] = [createPlayerState({ id: "you", name: "你", isBot: false, x: 0, z: 0, heading: 0 })];
    for (let i = 0; i < BOT_COUNT; i += 1) {
        const angle = (BOT_SPAWN_ANGLES[i % BOT_SPAWN_ANGLES.length] * Math.PI) / 180;
        const radius = BOT_SPAWN_RADII[i % BOT_SPAWN_RADII.length];
        const spawn = resolveArenaPosition(Math.cos(angle) * radius, Math.sin(angle) * radius, PLAYER_RADIUS);
        const bot = createPlayerState({
            id: `bot-${i + 1}`,
            name: BOT_NAMES[i % BOT_NAMES.length],
            isBot: true,
            x: spawn.x,
            z: spawn.z,
            heading: Math.atan2(-spawn.x, -spawn.z),
        });
        // 开局给 AI 一点起步延迟，避免玩家刚进场就被围殴
        bot.botTimer = 1.1 + i * 0.35;
        bot.guard = 1.0;
        players.push(bot);
    }
    return players;
}

/**
 * 创建一个新世界：真人 + BOT_COUNT 名 AI 剑修 + 18 个宝箱。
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
