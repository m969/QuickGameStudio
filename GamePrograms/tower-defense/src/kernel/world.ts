/**
 * kernel · 世界数据与构造
 *
 * 定位：定义 World 的形状、创建世界，以及路径几何的纯数据操作。
 *       World 的全部字段都能 JSON 往返（TEMPLATE-SPEC §4），因此不含函数、不含循环引用。
 *
 * 本款是**波次防守**：敌人沿固定路径走，塔拦在路旁。
 * World 里只保留这条链条上的量：波次状态 / 出怪表 / 敌人(沿路径距离) / 塔 / 金币 / 生命。
 *
 * 不在这里做的事：推进时间与攻击（rules.step）、渲染、输入采集。
 */
import {
    FIRST_PREP_SECONDS,
    PATH_WAYPOINTS,
    START_GOLD,
    START_LIVES,
    WAVES,
    type EnemyId,
    type TowerId,
} from "./config.ts";
import { makeRng, type Rng } from "./rng.ts";

/** 地面平面上的二维点（y 由表现层决定，内核不关心）。 */
export interface Vec2 {
    x: number;
    z: number;
}

/** 一只敌人。只存沿路径的已走距离，世界坐标由 pointAtDistance 派生。 */
export interface Enemy {
    /** 单调递增的实例 id，客户端用它做选择与差分。 */
    id: number;
    type: EnemyId;
    hp: number;
    maxHp: number;
    /** 沿路径已走的距离（世界单位）；≥ PATH_LENGTH 即漏进核心。 */
    dist: number;
    /** 当前速度倍率（冰塔光环每帧重算）：1 = 未被减速。 */
    slow: number;
}

/** 玩家建的一座塔。x/z 是格坐标；世界中心 = cellCenter(x, z)。 */
export interface Tower {
    id: number;
    type: TowerId;
    /** 格坐标。 */
    x: number;
    z: number;
    /** 当前等级 1..MAX_TOWER_LEVEL。 */
    level: number;
    /** 累计投入（建造 + 已付升级），拆除退款按它算。 */
    invested: number;
    /** 攻击冷却倒计时（秒）；≤0 即可开火。冰塔恒为 0。 */
    cooldown: number;
}

/** 对局阶段。prep = 波间建造期；wave = 波次进行中；won/lost = 已结算。 */
export type Phase = "prep" | "wave" | "won" | "lost";

/** 内核产出的一次性事件，由 present 消费成特效或提示。 */
export type GameEvent =
    | { type: "shot"; towerId: TowerId; x: number; z: number; tx: number; tz: number }
    | { type: "kill"; x: number; z: number; gold: number; enemy: EnemyId }
    | { type: "leak"; x: number; z: number }
    | { type: "waveStart"; wave: number }
    | { type: "waveCleared"; wave: number; bonus: number }
    | { type: "built"; towerId: TowerId; x: number; z: number }
    | { type: "upgraded"; id: number; level: number }
    | { type: "sold"; id: number; refund: number }
    | { type: "rejected"; reason: "gold" | "path" | "occupied" | "bounds" | "unknown" | "maxLevel" }
    | { type: "end"; won: boolean }
    | { type: "restart" };

/** 出怪表里的一项：波次开始后第 at 秒出现一只 type 敌人。 */
export interface SpawnPoint {
    type: EnemyId;
    /** 相对波次开始的秒数。 */
    at: number;
}

/** 完整世界状态。可变，但只能由 rules 里的函数修改。 */
export interface World {
    /** 生成种子，重开不变。 */
    seed: number;
    /** 唯一随机源（本款地图与波次全确定，保留它以满足"随机只走 rng"的契约）。 */
    rng: Rng;
    /** 累计对局时间（秒）。 */
    time: number;
    phase: Phase;
    /** 当前波次序号（0 基）。prep 期是"即将来的波次"，wave 期是"正在打的波次"。 */
    waveIndex: number;
    /** 准备倒计时（秒），仅 prep 期有意义。 */
    prepLeft: number;
    /** 当前波次已进行的时间（秒），用于出怪调度。 */
    waveTime: number;
    /** 当前波次的出怪表（按 at 升序）；prep 期为空。 */
    schedule: SpawnPoint[];
    /** 出怪表中下一个要出的位置。 */
    spawnCursor: number;
    /** 路径上的敌人。 */
    enemies: Enemy[];
    /** 玩家建的塔。 */
    towers: Tower[];
    gold: number;
    lives: number;
    /** 下一个实例 id。 */
    nextId: number;
    /** 待消费事件；drainEvents 之后清空。 */
    events: GameEvent[];
    /** 已推进的步数，用于复现对拍。 */
    ticks: number;
}

/**
 * 路径几何预计算：拐点的**世界坐标**（格中心）、每段累计距离、总长。
 * 拐点保证轴对齐（config 注释约定），所以段长就是坐标差的绝对值和。
 */
export const PATH_POINTS: Vec2[] = PATH_WAYPOINTS.map((p) => ({ x: p.x + 0.5, z: p.z + 0.5 }));

/** 到每个拐点的累计距离：cum[i] = 入口到第 i 拐点的距离。 */
const CUM: number[] = [0];
for (let i = 1; i < PATH_POINTS.length; i += 1) {
    const a = PATH_POINTS[i - 1];
    const b = PATH_POINTS[i];
    CUM.push(CUM[i - 1] + Math.abs(b.x - a.x) + Math.abs(b.z - a.z));
}

/** 路径总长（世界单位）：从入口到核心。敌人 dist 达到它即漏怪。 */
export const PATH_LENGTH = CUM[CUM.length - 1];

/** 路径占用的格集合（"x,z" 键）：这些格不能建塔。 */
const PATH_CELLS = new Set<string>();
for (let i = 1; i < PATH_WAYPOINTS.length; i += 1) {
    const a = PATH_WAYPOINTS[i - 1];
    const b = PATH_WAYPOINTS[i];
    if (a.x === b.x) {
        const from = Math.min(a.z, b.z);
        const to = Math.max(a.z, b.z);
        for (let z = from; z <= to; z += 1) PATH_CELLS.add(`${a.x},${z}`);
    } else {
        const from = Math.min(a.x, b.x);
        const to = Math.max(a.x, b.x);
        for (let x = from; x <= to; x += 1) PATH_CELLS.add(`${x},${a.z}`);
    }
}

/** 某格是否为路径格（不能建塔）。格坐标须为整数。 */
export function isPathCell(x: number, z: number): boolean {
    return PATH_CELLS.has(`${x},${z}`);
}

/** 格中心的世界坐标（1 格 = 1 世界单位，格 (x,z) 占 [x, x+1) × [z, z+1)）。 */
export function cellCenter(x: number, z: number): Vec2 {
    return { x: x + 0.5, z: z + 0.5 };
}

/**
 * 沿路径已走距离 → 世界坐标。
 * 段数只有 5，线性找段即可；dist 钳到 [0, PATH_LENGTH]，越界不会出 NaN。
 */
export function pointAtDistance(dist: number): Vec2 {
    const clamped = Math.min(Math.max(dist, 0), PATH_LENGTH);

    // 找到 clamped 落在哪一段：cum[i] ≤ clamped ≤ cum[i+1]。
    let i = 0;
    while (i < CUM.length - 2 && CUM[i + 1] < clamped) i += 1;

    const a = PATH_POINTS[i];
    const b = PATH_POINTS[i + 1];
    const span = CUM[i + 1] - CUM[i];
    const t = span === 0 ? 0 : (clamped - CUM[i]) / span;
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
}

/** 某距离处的行进方向（弧度，atan2 风格）：给表现层摆敌人的朝向。 */
export function headingAtDistance(dist: number): number {
    const clamped = Math.min(Math.max(dist, 0), PATH_LENGTH);

    let i = 0;
    while (i < CUM.length - 2 && CUM[i + 1] < clamped) i += 1;

    const a = PATH_POINTS[i];
    const b = PATH_POINTS[i + 1];
    return Math.atan2(b.x - a.x, b.z - a.z);
}

/**
 * 把波次定义展开成出怪表：每组成怪摊平成"第 at 秒出怪"的点，再按 at 排序。
 * 纯函数：同波次序号必得到同一张表（波次表是纯数据，不掷骰子）。
 */
export function buildWaveSchedule(waveIndex: number): SpawnPoint[] {
    const wave = WAVES[waveIndex];
    const points: SpawnPoint[] = [];
    for (const entry of wave.spawns) {
        for (let i = 0; i < entry.count; i += 1) {
            points.push({ type: entry.type, at: entry.delay + i * entry.interval });
        }
    }
    points.sort((a, b) => a.at - b.at);
    return points;
}

/**
 * 创建一个新世界。
 * 开局是 prep 期：先给 FIRST_PREP_SECONDS 秒布防，然后第 1 波开打。
 * 本款地形与波次全确定，rng 只为保留契约而存在。
 */
export function createWorld(opts: { seed: number }): World {
    const seed = opts.seed >>> 0;
    return {
        seed,
        rng: makeRng(seed),
        time: 0,
        phase: "prep",
        waveIndex: 0,
        prepLeft: FIRST_PREP_SECONDS,
        waveTime: 0,
        schedule: [],
        spawnCursor: 0,
        enemies: [],
        towers: [],
        gold: START_GOLD,
        lives: START_LIVES,
        nextId: 1,
        events: [],
        ticks: 0,
    };
}

/** 重置一局回开局状态（保留 seed 与 rng 的当前位置，保证后续随机仍可复现）。 */
export function resetWorld(world: World): void {
    world.time = 0;
    world.phase = "prep";
    world.waveIndex = 0;
    world.prepLeft = FIRST_PREP_SECONDS;
    world.waveTime = 0;
    world.schedule = [];
    world.spawnCursor = 0;
    world.enemies = [];
    world.towers = [];
    world.gold = START_GOLD;
    world.lives = START_LIVES;
    world.nextId = 1;
    world.ticks = 0;
}

/** 取占用某格的塔；空格返回 undefined（供 client 做点击命中）。 */
export function towerAt(world: World, x: number, z: number): Tower | undefined {
    return world.towers.find((t) => t.x === x && t.z === z);
}
