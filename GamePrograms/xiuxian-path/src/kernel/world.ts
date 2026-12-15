/**
 * kernel · 世界数据与构造
 *
 * 定位：定义 World 的形状、创建世界、以及"往世界里放东西"的纯数据操作。
 *       World 的全部字段都能 JSON 往返（TEMPLATE-SPEC §4）：不含函数、不含循环引用。
 *
 * 不在这里做的事：推进时间（rules.step）、算属性（stats.recomputeStats）、渲染、输入采集。
 */
import { BAG_SLOTS, DEATH, ENEMIES, ENEMY, LOG_MAX, MAP_SIZE, QUESTS, REALMS, type Stats } from "./config.ts";
import { makeRng, rngRange, type Rng } from "./rng.ts";

/** 地面平面上的二维点。 */
export interface Vec2 {
    x: number;
    z: number;
}

/** 背包/装备格里的物品。装备槽也用它，count 恒为 1。 */
export interface ItemStack {
    itemId: string;
    count: number;
}

/** 主角状态。cultivation 是"修为"，跨境界不重置。 */
export interface PlayerState {
    x: number;
    z: number;
    heading: number;
    hp: number;
    realmIndex: number;
    cultivation: number;
    /** 是否在打坐（打坐时不能移动，修为速率按满值算）。 */
    meditating: boolean;
}

/** 敌人状态。id 只用于表现层区分对象。 */
export interface EnemyState {
    id: number;
    defId: string;
    x: number;
    z: number;
    hp: number;
    maxHp: number;
    attackCd: number;
    /** 受击闪白的剩余时间（表现用，规则不读）。 */
    hurt: number;
}

/** 地上的掉落物。 */
export interface DropState {
    id: number;
    itemId: string;
    count: number;
    x: number;
    z: number;
}

/** 任务进度。claimed 之后不再推进。 */
export interface QuestState {
    progress: number;
    claimed: boolean;
}

/** 一条日志（最近若干条，用于 UI 滚动区）。 */
export interface LogEntry {
    text: string;
    /** 记账时的游戏内时间，表现层用它在若干秒后淡出。 */
    at: number;
}

/** 本帧输入意图（client 每帧覆盖写入）。 */
export interface InputState {
    steerX: number;
    steerZ: number;
}

/** 内核产出的一次性事件，由 present 消费成飘字/特效。 */
export type GameEvent =
    | { type: "hit"; x: number; z: number; amount: number; target: "enemy" | "player"; crit: boolean }
    | { type: "kill"; x: number; z: number; enemyId: string }
    | { type: "pickup"; x: number; z: number; itemId: string; count: number }
    | { type: "realmUp"; realmIndex: number }
    | { type: "bagFull"; x: number; z: number }
    | { type: "death"; x: number; z: number };

/** 完整世界状态。可变，但只能由 rules / 本文件的函数修改。 */
export interface World {
    seed: number;
    rng: Rng;
    time: number;
    ticks: number;
    player: PlayerState;
    /** 三个装备槽；null 表示空。 */
    equip: Record<"weapon" | "armor" | "talisman", ItemStack | null>;
    /** 固定格数背包；null 表示空格。 */
    inventory: Array<ItemStack | null>;
    enemies: EnemyState[];
    drops: DropState[];
    quests: Record<string, QuestState>;
    log: LogEntry[];
    input: InputState;
    /** 属性缓存：任何改属性的路径都要调 stats.recomputeStats 把它刷新。 */
    stats: Stats;
    /** 自动攻击与刷怪的倒计时。 */
    playerAttackCd: number;
    spawnCd: number;
    /** 背包满提示的冷却，避免每帧刷日志。 */
    bagFullCd: number;
    nextId: number;
    /** 自上次存档以来是否有改动（client 据此自动存档）。 */
    saveDirty: boolean;
    events: GameEvent[];
}

/** 由境界定义造一位炼丹都没服过的凡人。 */
export function createPlayer(): PlayerState {
    return {
        x: 0,
        z: 0,
        heading: -Math.PI / 2,
        hp: REALMS[0].base.maxHp,
        realmIndex: 0,
        cultivation: 0,
        meditating: false,
    };
}

/** 空背包。 */
export function emptyInventory(): Array<ItemStack | null> {
    return new Array<ItemStack | null>(BAG_SLOTS).fill(null);
}

/** 全部任务都从 0 进度开始；前置未满足的也一样，只是界面上锁住。 */
export function emptyQuests(): Record<string, QuestState> {
    const quests: Record<string, QuestState> = {};
    for (const quest of QUESTS) quests[quest.id] = { progress: 0, claimed: false };
    return quests;
}

/**
 * 创建一个新世界。
 * 属性缓存这里先用手算的初值占位，createWorld 的调用方随后会调 recomputeStats
 * （rules 层负责；本文件不 import stats 以避免循环依赖）。
 */
export function createWorld(opts: { seed: number }): World {
    const seed = opts.seed >>> 0;
    const player = createPlayer();

    const world: World = {
        seed,
        rng: makeRng(seed),
        time: 0,
        ticks: 0,
        player,
        equip: { weapon: null, armor: null, talisman: null },
        inventory: emptyInventory(),
        enemies: [],
        drops: [],
        quests: emptyQuests(),
        log: [],
        input: { steerX: 0, steerZ: 0 },
        // 与 REALMS[0].base 一致：真正的权威值由 recomputeStats 写入。
        stats: { ...REALMS[0].base },
        playerAttackCd: 0,
        spawnCd: 0,
        bagFullCd: 0,
        nextId: 1,
        saveDirty: false,
        events: [],
    };

    addLog(world, "青灯古卷，仙途初开。按 W A S D 走动，靠近邪祟自动出手。");
    spawnEnemy(world, "ghost");
    return world;
}

/** 打一条日志，超出上限就丢最旧的。 */
export function addLog(world: World, text: string): void {
    world.log.push({ text, at: world.time });
    while (world.log.length > LOG_MAX) world.log.shift();
}

/** 取下一个实例 id（敌人与掉落共用，保证表现层能稳定区分）。 */
export function nextId(world: World): number {
    const id = world.nextId;
    world.nextId += 1;
    return id;
}

/** 把点夹进地图边界（留出半径，物体不会探出边缘）。 */
export function clampToMap(x: number, z: number, radius: number): Vec2 {
    const limit = MAP_SIZE / 2 - radius;
    return {
        x: Math.max(-limit, Math.min(limit, x)),
        z: Math.max(-limit, Math.min(limit, z)),
    };
}

/** 敌人定义的局部索引：刷怪时按 id 取，避免每帧线性查找。 */
const ENEMY_BY_ID = new Map(ENEMIES.map((def) => [def.id, def]));

/** 刷怪时距边界的余量（别让怪出生在墙里）。 */
const SPAWN_MARGIN = 1.2;

/**
 * 在玩家周围环带刷一只怪。
 * 以玩家为中心而不是整场随机：竖屏/小窗口下远处的怪看不见，玩法会退化成盲走。
 */
export function spawnEnemy(world: World, defId: string): EnemyState | null {
    if (world.enemies.length >= ENEMY.max) return null;

    const angle = rngRange(world.rng, 0, Math.PI * 2);
    const distance = rngRange(world.rng, ENEMY.minSpawnDistance, ENEMY.maxSpawnDistance);
    const def = ENEMY_BY_ID.get(defId);
    if (!def) return null;

    const point = clampToMap(
        world.player.x + Math.cos(angle) * distance,
        world.player.z + Math.sin(angle) * distance,
        SPAWN_MARGIN
    );

    const enemy: EnemyState = {
        id: nextId(world),
        defId,
        x: point.x,
        z: point.z,
        hp: def.hp,
        maxHp: def.hp,
        attackCd: 0,
        hurt: 0,
    };
    world.enemies.push(enemy);
    return enemy;
}

/** 把玩家送回出生点并满血（死亡惩罚在 rules 里扣修为）。 */
export function respawn(world: World): void {
    world.player.x = DEATH.respawnX;
    world.player.z = DEATH.respawnZ;
    world.player.hp = world.stats.maxHp;
    world.player.meditating = false;
}
