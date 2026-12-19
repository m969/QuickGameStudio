/**
 * kernel · 数值表与内容目录
 *
 * 定位：玩法里所有可调数字与静态内容（境界、技能、灵械、怪物、灵机节点、地图分区）的唯一落点。
 *       改手感、改难度、改内容先动本文件，不碰规则逻辑。
 * 禁令（TEMPLATE-SPEC §3）：本层不引 three / DOM / Math.random / Date。
 */

/** 内核推进频率（Hz）。client 与 server 都必须按这个频率喂 step。 */
export const TICK_HZ = 30;

/** 单个内核步的秒数，等于 1 / TICK_HZ。 */
export const DT = 1 / TICK_HZ;

/** 单帧时间上限（秒）。切标签页回来时 dt 会非常大，调用方需按它钳住。 */
export const MAX_FRAME_DT = 0.05;

/** 服务端每推进多少 tick 广播一次快照：30 Hz 模拟 → 15 Hz 快照。 */
export const SNAPSHOT_EVERY = 2;

/** 玩家显示名最大长度。 */
export const MAX_NAME_LENGTH = 12;

/** 服务端会话 id 允许的字符：16 位十六进制或测试用的 solo 等。 */
export const PLAYER_ID_PATTERN = /^[a-z0-9_-]{4,32}$/i;

/** 玩家每 0.3 秒没有新的方向输入就停下，避免切标签页后角色一直跑。 */
export const INPUT_TIMEOUT = 0.3;

/** 地图边界（世界坐标，地面平面 x/z）。 */
export const WORLD_BOUNDS = { minX: -34, maxX: 34, minZ: -34, maxZ: 34 };

/** 天工城：安全区与出生点。 */
export const HUB = { x: -19, z: 16, radius: 9 };

/** 坠星残境：灵脉潮汐与公共 Boss 区域。 */
export const RIFT = { x: 21, z: 21, radius: 11.5 };

/** 地图分区摘要（渲染层画地面标识时使用）。 */
export const ZONES = [
    { id: "hub", name: "天工城", kind: "hub" as const, x: HUB.x, z: HUB.z, radius: HUB.radius },
    { id: "wild", name: "青冥岭", kind: "wild" as const, x: 0, z: 0, radius: 30 },
    { id: "rift", name: "坠星残境", kind: "rift" as const, x: RIFT.x, z: RIFT.z, radius: RIFT.radius },
];

/** 基础玩家参数。 */
export const PLAYER_BASE = {
    speed: 7.4,
    radius: 0.55,
    /** 在安全区每秒回复最大生命的比例。 */
    hubHealRatio: 0.12,
};

/** 采集交互距离。 */
export const INTERACT_RANGE = 3.4;

/** 观察半径（世界单位）：服务端按它给每个玩家裁剪快照与事件。 */
export const AOI_RADIUS = 26;

/** 世界事件在 AOI 半径外额外保留的余量，避免刚出视野的特效突然消失。 */
export const AOI_EVENT_MARGIN = 8;

/** 灵械槽数量。 */
export const MODULE_SLOTS = 2;

/** 灵脉潮汐时序：首次平静等待 / 平静时长 / 潮汐持续时长。 */
export const TIDE = {
    firstCalmSeconds: 22,
    calmSeconds: 45,
    tideDuration: 60,
    bossRewardExp: 120,
    bossKillBonusExp: 40,
    bossRewardCores: 20,
    bossKillBonusCores: 10,
    richGatherContribution: 6,
};

/** 境界定义：经验是当前境界内的进度，突破后清零重新累计。 */
export interface RealmDef {
    level: number;
    name: string;
    /** 突破到下一境界所需经验；null 表示已到当前版本最高境界。 */
    expToNext: number | null;
    maxHp: number;
    attack: number;
}

export const REALMS: RealmDef[] = [
    { level: 0, name: "练气一层", expToNext: 70, maxHp: 130, attack: 15 },
    { level: 1, name: "练气三层", expToNext: 180, maxHp: 180, attack: 20 },
    { level: 2, name: "筑基初期", expToNext: 380, maxHp: 240, attack: 27 },
    { level: 3, name: "筑基中期", expToNext: 700, maxHp: 320, attack: 35 },
    { level: 4, name: "金丹初期", expToNext: null, maxHp: 420, attack: 46 },
];

/** 基础功法定义。 */
export interface SkillDef {
    index: 0 | 1 | 2;
    id: "sword" | "thunder" | "heal";
    key: "1" | "2" | "3";
    name: string;
    cooldown: number;
    range: number;
    description: string;
}

export const SKILLS: SkillDef[] = [
    {
        index: 0,
        id: "sword",
        key: "1",
        name: "御剑术",
        cooldown: 0.8,
        range: 15,
        description: "向目标掷出灵剑，造成 100% 攻击伤害",
    },
    {
        index: 1,
        id: "thunder",
        key: "2",
        name: "掌心雷",
        cooldown: 4.5,
        range: 11,
        description: "对目标造成 150% 攻击伤害",
    },
    {
        index: 2,
        id: "heal",
        key: "3",
        name: "回春诀",
        cooldown: 10,
        range: 0,
        description: "立即回复 38% 最大生命",
    },
];

/** 灵械模块定义。 */
export interface ModuleDef {
    id: "rail-coil" | "swarm-crate" | "capacitor" | "nano-pod" | "overclock";
    name: string;
    /** 改造的功法槽位；passive 表示全技能被动。 */
    slot: "sword" | "thunder" | "heal" | "passive";
    description: string;
}

export const MODULES: ModuleDef[] = [
    {
        id: "rail-coil",
        name: "电磁线圈",
        slot: "sword",
        description: "御剑术变体 · 磁轨飞剑：直线贯穿路径上的敌人，伤害 +35%",
    },
    {
        id: "swarm-crate",
        name: "子母机匣",
        slot: "sword",
        description: "御剑术变体 · 子母追魂剑：发射 3 枚追踪飞剑，每枚 60% 伤害",
    },
    {
        id: "capacitor",
        name: "聚能电容",
        slot: "thunder",
        description: "掌心雷变体 · 链式雷网：在至多 4 个目标间弹射，每个目标 95% 伤害",
    },
    {
        id: "nano-pod",
        name: "纳米修复舱",
        slot: "heal",
        description: "回春诀变体 · 纳米修复场：回复 60% 生命，并附加 30% 生命护盾（8 秒）",
    },
    {
        id: "overclock",
        name: "过载芯片",
        slot: "passive",
        description: "被动 · 全技能冷却 -20%，技能伤害 +15%",
    },
];

/** 全部灵械 id（存档校验与 tooltip 用）。 */
export const ALL_MODULE_IDS: string[] = MODULES.map((module) => module.id);

/** 初始拥有的灵械：电磁线圈与纳米修复舱；其余三件回天工城用灵械核心解锁。 */
export const DEFAULT_OWNED: string[] = ["rail-coil", "nano-pod"];

/** 新角色默认装配：先装一件电磁线圈，让玩家立刻看见功法被改造。 */
export const DEFAULT_EQUIPPED: string[] = ["rail-coil"];

/** 解锁各灵械模块所需灵械核心；初始已拥有的模块为 0。 */
export const MODULE_COSTS: Record<string, number> = {
    "rail-coil": 0,
    "swarm-crate": 18,
    "capacitor": 24,
    "nano-pod": 0,
    "overclock": 36,
};

/** 怪物类型 id。 */
export type MonsterTypeId = "wolf" | "golem" | "wraith" | "boss";

/** 怪物定义与固定刷点。 */
export interface MonsterDef {
    typeId: MonsterTypeId;
    name: string;
    maxHp: number;
    attack: number;
    speed: number;
    aggroRadius: number;
    leashRadius: number;
    attackRange: number;
    attackInterval: number;
    exp: number;
    /** 击杀后掉落的灵械核心数量。 */
    cores: number;
    radius: number;
    scale: number;
    respawnSeconds: number;
    elite: boolean;
    spawns: Vec2[];
}

export const MONSTERS: MonsterDef[] = [
    {
        typeId: "wolf",
        name: "机关妖狼",
        maxHp: 62,
        attack: 8,
        speed: 4.4,
        aggroRadius: 7.5,
        leashRadius: 16,
        attackRange: 1.4,
        attackInterval: 1.15,
        exp: 18,
        cores: 4,
        radius: 0.75,
        scale: 0.9,
        respawnSeconds: 14,
        elite: false,
        spawns: [
            { x: -4, z: 4 },
            { x: 2, z: -4 },
            { x: -7, z: -9 },
            { x: 6, z: 8 },
            { x: -2, z: 13 },
            { x: 8, z: -11 },
        ],
    },
    {
        typeId: "golem",
        name: "玄铁傀儡",
        maxHp: 120,
        attack: 12,
        speed: 2.7,
        aggroRadius: 6.5,
        leashRadius: 14,
        attackRange: 1.7,
        attackInterval: 1.5,
        exp: 30,
        cores: 7,
        radius: 1.05,
        scale: 1.25,
        respawnSeconds: 18,
        elite: false,
        spawns: [
            { x: 4, z: 8 },
            { x: -9, z: 2 },
            { x: 11, z: -2 },
            { x: -3, z: -11 },
        ],
    },
    {
        typeId: "wraith",
        name: "星蚀妖傀",
        maxHp: 96,
        attack: 15,
        speed: 5.1,
        aggroRadius: 8,
        leashRadius: 17,
        attackRange: 1.5,
        attackInterval: 1.25,
        exp: 38,
        cores: 10,
        radius: 0.85,
        scale: 1.1,
        respawnSeconds: 20,
        elite: true,
        spawns: [
            { x: 20, z: 16 },
            { x: 27, z: 24 },
            { x: 16, z: 26 },
        ],
    },
    {
        typeId: "boss",
        name: "陨星傀",
        maxHp: 1100,
        attack: 26,
        speed: 3.2,
        aggroRadius: 14,
        leashRadius: 26,
        attackRange: 2.8,
        attackInterval: 1.6,
        exp: 0,
        cores: 0,
        radius: 2.2,
        scale: 2.6,
        respawnSeconds: 0,
        elite: true,
        spawns: [{ x: 22, z: 23 }],
    },
];

/** 按 typeId 取怪物定义；调用方保证 typeId 来自内容表。 */
export function getMonsterDef(typeId: string): MonsterDef {
    const found = MONSTERS.find((def) => def.typeId === typeId);
    if (!found) throw new Error(`未知怪物类型：${typeId}`);
    return found;
}

/** 灵机节点定义。rich 节点只在灵脉潮汐期间激活并产出更多修为。 */
export interface NodeDef {
    id: string;
    kind: "spirit" | "rich";
    name: string;
    x: number;
    z: number;
    exp: number;
    respawnSeconds: number;
    /** 采集一次获得的灵械核心。 */
    cores: number;
    radius: number;
}

export const NODES: NodeDef[] = [
    { id: "sp-1", kind: "spirit", name: "灵机矿", x: -10, z: 12, exp: 12, respawnSeconds: 16, cores: 1, radius: 0.55 },
    { id: "sp-2", kind: "spirit", name: "灵机矿", x: -6, z: 25, exp: 12, respawnSeconds: 16, cores: 1, radius: 0.55 },
    { id: "sp-3", kind: "spirit", name: "灵机矿", x: 2, z: 18, exp: 12, respawnSeconds: 16, cores: 1, radius: 0.55 },
    { id: "sp-4", kind: "spirit", name: "灵机矿", x: 8, z: 14, exp: 12, respawnSeconds: 16, cores: 1, radius: 0.55 },
    { id: "sp-5", kind: "spirit", name: "灵机矿", x: 6, z: -6, exp: 12, respawnSeconds: 16, cores: 1, radius: 0.55 },
    { id: "sp-6", kind: "spirit", name: "灵机矿", x: -4, z: -17, exp: 12, respawnSeconds: 16, cores: 1, radius: 0.55 },
    { id: "sp-7", kind: "spirit", name: "灵机矿", x: 10, z: -18, exp: 12, respawnSeconds: 16, cores: 1, radius: 0.55 },
    { id: "sp-8", kind: "spirit", name: "灵机矿", x: 16, z: 2, exp: 12, respawnSeconds: 16, cores: 1, radius: 0.55 },
    { id: "sp-9", kind: "spirit", name: "灵机矿", x: 4, z: 27, exp: 12, respawnSeconds: 16, cores: 1, radius: 0.55 },
    { id: "sp-10", kind: "spirit", name: "灵机矿", x: -12, z: -7, exp: 12, respawnSeconds: 16, cores: 1, radius: 0.55 },
    { id: "rich-1", kind: "rich", name: "灵脉结晶", x: 18, z: 18, exp: 26, respawnSeconds: 14, cores: 2, radius: 0.7 },
    { id: "rich-2", kind: "rich", name: "灵脉结晶", x: 26, z: 17, exp: 26, respawnSeconds: 14, cores: 2, radius: 0.7 },
    { id: "rich-3", kind: "rich", name: "灵脉结晶", x: 17, z: 26, exp: 26, respawnSeconds: 14, cores: 2, radius: 0.7 },
    { id: "rich-4", kind: "rich", name: "灵脉结晶", x: 27, z: 27, exp: 26, respawnSeconds: 14, cores: 2, radius: 0.7 },
];

/** 按 id 取节点定义。 */
export function getNodeDef(id: string): NodeDef {
    const found = NODES.find((def) => def.id === id);
    if (!found) throw new Error(`未知灵机节点：${id}`);
    return found;
}

/** 二维点。 */
export interface Vec2 {
    x: number;
    z: number;
}

/** 两点水平距离。 */
export function distance2D(ax: number, az: number, bx: number, bz: number): number {
    return Math.hypot(bx - ax, bz - az);
}

/** 点是否在安全区天工城内（留 0.5 余量，贴边也算进城）。 */
export function inHub(x: number, z: number): boolean {
    return distance2D(x, z, HUB.x, HUB.z) <= HUB.radius - 0.5;
}

/** 点是否在坠星残境内。 */
export function inRift(x: number, z: number): boolean {
    return distance2D(x, z, RIFT.x, RIFT.z) <= RIFT.radius;
}
