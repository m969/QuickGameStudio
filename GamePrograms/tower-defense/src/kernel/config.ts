/**
 * kernel · 数值表
 *
 * 定位：塔防玩法里所有可调数字的唯一落点——地图、路径、塔、敌人、波次、经济。
 *       调难度、调手感只动本文件，不碰逻辑。
 * 禁令（TEMPLATE-SPEC §3）：本层不引 three / DOM / Math.random / Date。
 *
 * 本款是**波次防守**：敌人沿固定路径从传送门走向核心，玩家用金币建塔拦截。
 *   漏怪扣命，命归零即败；八波清空即胜。没有沙盒式的无限循环。
 */

/** 内核推进频率（Hz）。client 与 server 都必须按这个频率喂 step。 */
export const TICK_HZ = 30;

/** 单个内核步的秒数，等于 1 / TICK_HZ。 */
export const DT = 1 / TICK_HZ;

/** 单帧时间上限（秒）。切标签页回来时 dt 会非常大，调用方需按它钳住。 */
export const MAX_FRAME_DT = 0.05;

/**
 * 地图边长（格）。12×12 = 144 格。
 * 与 island-tycoon 同款上限：再大会让每格在竖屏上掉到 20px 以下、点不准。
 */
export const GRID_SIZE = 12;

/** 路径拐点（格坐标）。敌人沿相邻拐点的**格中心**连线走；拐点必须轴对齐。 */
export interface Waypoint {
    x: number;
    z: number;
}

/**
 * 敌人路径：从左边入口 (0,2) 蛇形穿过地图，终点 (10,10) 是玩家要守的核心。
 *
 * 形状刻意做成三段蛇形：路径长（30 个格中心距）给塔留足覆盖次数，
 * 拐角处是"塔位最值钱"的地方——一个塔能同时罩住两条直行段。
 */
export const PATH_WAYPOINTS: readonly Waypoint[] = [
    { x: 0, z: 2 },
    { x: 8, z: 2 },
    { x: 8, z: 6 },
    { x: 2, z: 6 },
    { x: 2, z: 10 },
    { x: 10, z: 10 },
];

/** 起始金币：够建两座箭塔，或一箭一冰，开局就有布防余地。 */
export const START_GOLD = 130;

/** 初始生命。漏一只走卒扣 1，巨卒扣 5——容错大约"放走 15 只普通怪"。 */
export const START_LIVES = 15;

/** 第一波前的准备时间（秒）。 */
export const FIRST_PREP_SECONDS = 10;

/** 波次之间的准备时间（秒）：清空一波后给玩家补塔、升级的窗口。 */
export const PREP_SECONDS = 6;

/** 清空一波的奖励金币。 */
export const WAVE_CLEAR_BONUS = 25;

/** 拆除退款比例：按累计投入（建造 + 已付升级）计算。 */
export const REFUND_RATIO = 0.55;

/** 塔的最高等级。 */
export const MAX_TOWER_LEVEL = 3;

/** 升级定价系数：升到下一级花费 = 底价 × 本系数 × 当前等级（越升越贵）。 */
export const UPGRADE_COST_RATIO = 0.6;

/** 每级伤害倍率（乘法叠加）：伤害 × 1.6^(等级-1)。 */
export const LEVEL_DAMAGE_MUL = 1.6;

/** 每级射程加成（加法）：射程 += 0.2 × (等级-1)。 */
export const LEVEL_RANGE_BONUS = 0.2;

/** 每级冷却倍率（乘法叠加）：冷却 × 0.85^(等级-1)。 */
export const LEVEL_COOLDOWN_MUL = 0.85;

/** 冰塔每级减速增量：减速系数 = 基础值 - 0.1 × (等级-1)（0.5 → 0.4 → 0.3）。 */
export const FROST_SLOW_PER_LEVEL = 0.1;

/** 敌人每波血量增幅：HP × (1 + 0.1 × 波次序号)。波次序号从 0 起。 */
export const WAVE_HP_SCALE = 0.1;

/** 塔类型 id。新增塔时同时加到 TOWERS 与 render 的造型表。 */
export type TowerId = "arrow" | "cannon" | "frost";

/** 一种塔的定义。只含逻辑字段；造型与颜色在 render 层按 id 映射。 */
export interface TowerDef {
    id: TowerId;
    /** 显示名（HUD 用，render 直接渲染，不做加工）。 */
    name: string;
    /** 造价。 */
    cost: number;
    /** 攻击半径（世界单位，塔中心到敌人中心）。 */
    range: number;
    /** 攻击间隔（秒）。冰塔不攻击，此值无意义。 */
    cooldown: number;
    /** 单次伤害。冰塔为 0。 */
    damage: number;
    /** 溅射半径（世界单位）；0 = 只打单一目标。炮塔专属。 */
    splash: number;
    /** 减速系数：范围内敌人速度 × 本值（<1）。冰塔专属，其余塔为 1。 */
    slowFactor: number;
}

/**
 * 塔表。三种塔各管一段：
 *   箭塔 = 廉价单体速射，开局铺量
 *   炮塔 = 贵但溅射，对付成群走卒
 *   冰塔 = 不造成伤害，专拖慢重甲与巨卒的推进
 */
export const TOWERS: readonly TowerDef[] = [
    { id: "arrow", name: "箭塔", cost: 50, range: 2.4, cooldown: 0.55, damage: 7, splash: 0, slowFactor: 1 },
    { id: "cannon", name: "炮塔", cost: 95, range: 2.8, cooldown: 1.9, damage: 26, splash: 1.3, slowFactor: 1 },
    { id: "frost", name: "冰塔", cost: 60, range: 2.2, cooldown: 0, damage: 0, splash: 0, slowFactor: 0.5 },
];

/** 按 id 取塔定义；id 由 intent 传入，可能来自外部，取不到时返回 undefined 交由调用方拒绝。 */
export function towerDef(id: string): TowerDef | undefined {
    return TOWERS.find((def) => def.id === id);
}

/** 塔升到 level+1 级的花费（level 为当前等级，1 或 2）。 */
export function upgradeCost(def: TowerDef, level: number): number {
    return Math.round(def.cost * UPGRADE_COST_RATIO * level);
}

/** 敌人类型 id。新增敌人时同时加到 ENEMIES 与 render 的造型表。 */
export type EnemyId = "walker" | "runner" | "tank" | "colossus";

/** 一种敌人的定义。只含逻辑字段；造型与颜色在 render 层按 id 映射。 */
export interface EnemyDef {
    id: EnemyId;
    /** 显示名（结算与提示文案用）。 */
    name: string;
    /** 移动速度（世界单位/秒）。 */
    speed: number;
    /** 基础血量（实际血量按波次再乘增幅）。 */
    hp: number;
    /** 击杀奖励金币。 */
    bounty: number;
    /** 漏怪扣的生命数。 */
    leak: number;
}

/**
 * 敌人表。快慢与血量的三角组合，逼玩家配不同塔：
 *   走卒 = 标准量产值，检验基础火力
 *   快卒 = 低血高速，箭塔的速射最划算
 *   重甲 = 高血慢速，没有冰塔拖住会被磨很久
 *   巨卒 = 终波 Boss，漏一只扣 5 命，必须集中火力
 */
export const ENEMIES: readonly EnemyDef[] = [
    { id: "walker", name: "走卒", speed: 1.1, hp: 22, bounty: 5, leak: 1 },
    { id: "runner", name: "快卒", speed: 2.1, hp: 14, bounty: 6, leak: 1 },
    { id: "tank", name: "重甲卒", speed: 0.62, hp: 95, bounty: 14, leak: 2 },
    { id: "colossus", name: "巨卒", speed: 0.5, hp: 420, bounty: 55, leak: 5 },
];

/** 按 id 取敌人定义；取不到时返回 undefined（波次表由我们写，正常不会发生）。 */
export function enemyDef(id: string): EnemyDef | undefined {
    return ENEMIES.find((def) => def.id === id);
}

/** 一波里的一组出怪：count 只间隔 interval 秒地出，整组晚于波次开始 delay 秒。 */
export interface SpawnEntry {
    type: EnemyId;
    /** 出怪数量。 */
    count: number;
    /** 同组内的出怪间隔（秒）。 */
    interval: number;
    /** 整组相对波次开始的延迟（秒）。 */
    delay: number;
}

/** 一波的定义：出怪组的集合。波次表本身是纯数据，内核按它展开成出怪时刻表。 */
export interface WaveDef {
    spawns: readonly SpawnEntry[];
}

/**
 * 波次表（8 波）。难度曲线：
 *   1-2 波教学（只有走卒与快卒）→ 3-4 波引入重甲 → 5-7 波混合压测 → 8 波巨卒收尾。
 * 每波血量还会按 WAVE_HP_SCALE 再涨，所以后期波次"看起来怪少"也不轻松。
 */
export const WAVES: readonly WaveDef[] = [
    { spawns: [{ type: "walker", count: 8, interval: 1.0, delay: 0 }] },
    {
        spawns: [
            { type: "walker", count: 8, interval: 0.9, delay: 0 },
            { type: "runner", count: 4, interval: 1.2, delay: 8 },
        ],
    },
    {
        spawns: [
            { type: "runner", count: 8, interval: 0.8, delay: 0 },
            { type: "walker", count: 6, interval: 1.0, delay: 4 },
        ],
    },
    {
        spawns: [
            { type: "walker", count: 10, interval: 0.8, delay: 0 },
            { type: "tank", count: 2, interval: 4, delay: 6 },
        ],
    },
    {
        spawns: [
            { type: "runner", count: 10, interval: 0.7, delay: 0 },
            { type: "tank", count: 3, interval: 3.5, delay: 5 },
        ],
    },
    {
        spawns: [
            { type: "walker", count: 8, interval: 0.8, delay: 0 },
            { type: "runner", count: 8, interval: 0.7, delay: 3 },
            { type: "tank", count: 3, interval: 3, delay: 10 },
        ],
    },
    {
        spawns: [
            { type: "runner", count: 12, interval: 0.6, delay: 0 },
            { type: "tank", count: 5, interval: 3, delay: 4 },
        ],
    },
    {
        spawns: [
            { type: "walker", count: 10, interval: 0.7, delay: 0 },
            { type: "runner", count: 10, interval: 0.6, delay: 2 },
            { type: "tank", count: 4, interval: 2.8, delay: 8 },
            { type: "colossus", count: 1, interval: 0, delay: 16 },
        ],
    },
];

/** 一次击杀产生的火花数量（表现层按此申请对象池，池容量 = 数量 × 4）。 */
export const SPARKS_PER_KILL = 6;

/** 曳光上限（表现层池容量）：一帧内多塔齐射不会爆池。 */
export const MAX_SHOTS = 48;
