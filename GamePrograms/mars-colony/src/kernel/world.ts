/**
 * kernel · 世界数据与构造
 *
 * 定位：定义 World 的形状、创建世界，以及"往世界里放东西"的纯数据操作。
 *       World 的全部字段都能 JSON 往返（TEMPLATE-SPEC §4）。
 *
 * 本款是**沙盒经营**，没有倒计时也没有胜负：
 *   建建筑 → 涨评分 → 拉游客 → 游客消费赚钱 → 建更多
 * 所以 World 里只保留这条链条上的量：rating / tourists / capacity / coins。
 *
 * 不在这里做的事：推进时间与收入（rules.step）、渲染、输入采集。
 */
import {
    BUILDINGS,
    GRID_SIZE,
    NEIGHBOR_BONUS,
    OXYGEN,
    STORM,
    SUPPLY,
    STAR_THRESHOLDS,
    START_COINS,
    TOURISTS_PER_RATING,
    type BuildingDef,
    type BuildingId,
} from "./config.ts";
import { makeRng, type Rng } from "./rng.ts";

/** 建筑阶段：building = 正在盖；active = 已投产（可接待 / 提供评分）。 */
export type BuildingPhase = "building" | "active";

/** 已建成的一座建筑。x/z 是占地左上角格坐标，w/h 是占地格数。 */
export interface Building {
    /** 单调递增的实例 id，客户端用它做选择与差分。 */
    id: number;
    type: BuildingId;
    x: number;
    z: number;
    w: number;
    h: number;
    /** 当前阶段。 */
    phase: BuildingPhase;
    /** 建造进度 0..1；进入 active 后固定为 0（收入周期是全局的，不按建筑计）。 */
    progress: number;
}

/** 内核产出的一次性事件，由 present 消费成特效或提示。 */
export type GameEvent =
    | { type: "placed"; x: number; z: number }
    | { type: "built"; x: number; z: number; building: BuildingId }
    | { type: "harvest"; x: number; z: number; amount: number }
    | { type: "demolished"; x: number; z: number }
    | { type: "rejected"; reason: "coins" | "occupied" | "bounds" | "unknown" | "locked" }
    | { type: "achievement"; label: string }
    | { type: "levelUp"; stars: number }
    | { type: "stormStart" }
    | { type: "stormEnd" }
    | { type: "supplyArrive"; bonus: number }
    | { type: "oxygenLow" }
    | { type: "restart" };

/** 完整世界状态。可变，但只能由 rules 里的函数修改。 */
export interface World {
    seed: number;
    /** 唯一随机源（本款地形与玩法都确定，保留它以满足"随机只走 rng"的契约）。 */
    rng: Rng;
    /** 累计游玩时间（秒）。 */
    time: number;
    coins: number;
    /** 建筑贡献的原始评级（不含氧气/天气修正）。 */
    baseRating: number;
    /** 有效评级：原始评级 × 供氧系数。HUD 显示这个，访客数也用它算。 */
    rating: number;
    /** 氧气储备与容量。 */
    oxygen: number;
    oxygenCapacity: number;
    /** 沙尘暴：是否正在刮、还剩多久、距下次多久。 */
    stormActive: boolean;
    stormRemaining: number;
    stormCooldown: number;
    /** 地球补给船：距下次抵达、访客加成还剩多久。 */
    supplyCooldown: number;
    supplyBoost: number;
    /** 已定居的居民数（由住宅位逐步填满）。 */
    residents: number;
    /** 住宅上限：所有已投产建筑的 homes 之和（含公园相邻加成）。 */
    homes: number;
    /** 由评分换算来的游客数（愿意来岛上的）。 */
    tourists: number;
    /** 商业接待位：所有已投产建筑的 beds 之和（含公园相邻加成）。 */
    capacity: number;
    /** 已达成的里程碑 id。 */
    achievements: string[];
    /** 当前星级 1..5，由评分阈值决定。 */
    stars: number;
    /** 收入周期进度 0..1：满一轮结算一次游客消费。 */
    incomeProgress: number;
    /** 已建成建筑，按放置顺序排列。 */
    buildings: Building[];
    /** 下一个实例 id。 */
    nextId: number;
    events: GameEvent[];
    ticks: number;
}

/**
 * 创建一个新世界。
 * 12×12 空地、起始金币、清空建筑；本款地形固定，因此 rng 只为保留契约而存在。
 */
export function createWorld(opts: { seed: number }): World {
    return {
        seed: opts.seed >>> 0,
        rng: makeRng(opts.seed >>> 0),
        time: 0,
        coins: START_COINS,
        baseRating: 0,
        rating: 0,
        oxygen: OXYGEN.baseCapacity,
        oxygenCapacity: OXYGEN.baseCapacity,
        stormActive: false,
        stormRemaining: 0,
        stormCooldown: STORM.interval,
        supplyCooldown: SUPPLY.interval,
        supplyBoost: 0,
        residents: 0,
        homes: 0,
        tourists: 0,
        capacity: 0,
        achievements: [],
        stars: 1,
        incomeProgress: 0,
        buildings: [],
        nextId: 1,
        events: [],
        ticks: 0,
    };
}

/** 重置一局，保留 seed 与 rng 状态（保证后续随机仍可复现）。 */
export function resetWorld(world: World): void {
    world.time = 0;
    world.coins = START_COINS;
    world.baseRating = 0;
    world.rating = 0;
    world.oxygen = OXYGEN.baseCapacity;
    world.oxygenCapacity = OXYGEN.baseCapacity;
    world.stormActive = false;
    world.stormRemaining = 0;
    world.stormCooldown = STORM.interval;
    world.supplyCooldown = SUPPLY.interval;
    world.supplyBoost = 0;
    world.residents = 0;
    world.homes = 0;
    world.tourists = 0;
    world.capacity = 0;
    world.achievements = [];
    world.stars = 1;
    world.incomeProgress = 0;
    world.buildings = [];
    world.nextId = 1;
    world.ticks = 0;
}

/** 格坐标是否在地块内。 */
export function inBounds(x: number, z: number, w: number, h: number): boolean {
    return x >= 0 && z >= 0 && x + w <= GRID_SIZE && z + h <= GRID_SIZE;
}

/** 取覆盖某格的建筑；空格返回 undefined。 */
export function buildingAt(world: World, x: number, z: number): Building | undefined {
    return world.buildings.find((b) => x >= b.x && x < b.x + b.w && z >= b.z && z < b.z + b.h);
}

/** 两个矩形是否重叠。 */
function overlaps(a: { x: number; z: number; w: number; h: number }, b: { x: number; z: number; w: number; h: number }): boolean {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.z < b.z + b.h && a.z + a.h > b.z;
}

/** 目标区域是否与已有建筑冲突。 */
export function isFree(world: World, x: number, z: number, w: number, h: number): boolean {
    return !world.buildings.some((b) => overlaps({ x, z, w, h }, b));
}

/**
 * 两个建筑是否"相邻"（含对角）：把各自占地向外扩 1 格后判断是否相交。
 * 用扩张矩形而不是逐格遍历，2×2 工坊与 1×1 公园的接触判定才准确。
 */
function touches(a: Building, b: Building): boolean {
    return overlaps({ x: a.x - 1, z: a.z - 1, w: a.w + 2, h: a.h + 2 }, b);
}

/** 某建筑受公园加成后的倍率（1 + 相邻公园数 × 加成）。 */
function auraMultiplier(world: World, building: Building): number {
    const parks = world.buildings.filter((b) => b.phase === "active" && defOf(b).aura);
    const adjacent = parks.filter((park) => park.id !== building.id && touches(park, building)).length;
    return 1 + adjacent * NEIGHBOR_BONUS;
}

/** 某建筑贡献的住宅位（公园 / 商业建筑为 0）。 */
export function buildingHomes(world: World, building: Building): number {
    const def = defOf(building);
    if (def.homes <= 0) return 0;
    return def.homes * auraMultiplier(world, building);
}

/** 某建筑贡献的商业接待位（公园 / 住宅为 0）。 */
export function buildingBeds(world: World, building: Building): number {
    const def = defOf(building);
    if (def.beds <= 0) return 0;
    return def.beds * auraMultiplier(world, building);
}

/**
 * 重算衍生的经营指标：评分、接待位、游客数、星级。
 *
 * 只统计 `active` 的建筑——建造中不贡献评分也不接待，所以"放下就升级"不成立。
 * 建好一栋、拆掉一栋、公园改变邻居加成，都走这里重算一次。
 */
export function recomputeStats(world: World): void {
    const active = world.buildings.filter((b) => b.phase === "active");

    let baseRating = 0;
    let homes = 0;
    let capacity = 0;
    let greenhouses = 0;

    for (const building of active) {
        const def = defOf(building);
        const multiplier = auraMultiplier(world, building);
        baseRating += def.score * multiplier;
        homes += def.homes * multiplier;
        capacity += def.beds * multiplier;
        // 温室数量决定产氧与储氧能力（评分与加成不改变它，那是"评级"层面的东西）。
        if (def.aura) greenhouses += 1;
    }

    const previousStars = world.stars;

    world.baseRating = baseRating;
    world.homes = homes;
    world.capacity = capacity;
    world.oxygenCapacity = OXYGEN.baseCapacity + greenhouses * OXYGEN.capacityPerGreenhouse;
    if (world.oxygen > world.oxygenCapacity) world.oxygen = world.oxygenCapacity;
    // 拆掉住宅后殖民者数要立刻降到新上限（住不下的人搬走）。
    if (world.residents > world.homes) world.residents = world.homes;

    // 星级只看建筑本身：沙尘暴/缺氧不该让基地掉级，那只是"当期表现差"。
    world.stars = starsFor(baseRating, STAR_THRESHOLDS);
    refreshDerived(world);

    if (world.stars > previousStars) {
        world.events.push({ type: "levelUp", stars: world.stars });
    }
}

/**
 * 刷新"当期"的派生量：有效评级与访客数。
 *
 * 与 recomputeStats 的分工：那个只在建筑变动时算静态量（含星级），
 * 这个每 tick 都要跑，把氧气与天气的系数叠上去——沙尘暴来了访客立刻掉，
 * 但基地等级不该跟着抖，所以星级留在 recomputeStats 里。
 */
export function refreshDerived(world: World): void {
    const oxygenRatio = world.oxygenCapacity > 0 ? world.oxygen / world.oxygenCapacity : 1;
    const oxygenFactor = oxygenRatio < OXYGEN.stressRatio ? OXYGEN.stressFactor : 1;

    let visitorFactor = 1;
    if (world.stormActive) visitorFactor *= STORM.visitorFactor;
    if (world.supplyBoost > 0) visitorFactor *= SUPPLY.visitorFactor;

    world.rating = world.baseRating * oxygenFactor;
    world.tourists = Math.floor(world.rating * TOURISTS_PER_RATING * visitorFactor);
}

/** 已投产温室数量（产氧与储氧都按它算）。 */
export function greenhouseCount(world: World): number {
    return world.buildings.filter((b) => b.phase === "active" && defOf(b).aura).length;
}

/** 评分 → 星级（1..5）。 */
function starsFor(rating: number, thresholds: readonly number[]): number {
    let stars = 1;
    for (let i = 1; i < thresholds.length; i += 1) {
        if (rating >= thresholds[i]) stars = i + 1;
    }
    return stars;
}

/** 建筑的静态定义（按 type 查表；类型由我们写入，一定存在）。 */
function defOf(building: Building): BuildingDef {
    const def = BUILDINGS.find((item) => item.id === building.type) as BuildingDef | undefined;
    if (!def) throw new Error(`未知建筑类型：${building.type}`);
    return def;
}

