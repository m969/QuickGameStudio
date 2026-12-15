/**
 * kernel · 数值表
 *
 * 定位：玩法里所有可调数字的唯一落点。改手感、改难度只动本文件，不碰逻辑。
 *       本作按约定**写死数值**（不读外部 tuning.json），所以这张表就是全部。
 * 禁令（TEMPLATE-SPEC §3）：本层不引 three / DOM / Math.random / Date。
 */

/** 内核推进频率（Hz）。client 必须按这个频率喂 step。 */
export const TICK_HZ = 30;

/** 单个内核步的秒数。 */
export const DT = 1 / TICK_HZ;

/** 单帧时间上限（秒）。切标签页回来时 dt 会非常大，调用方需按它钳住。 */
export const MAX_FRAME_DT = 0.05;

/** 方形地图边长（世界单位，米）。玩家被夹在这个范围里。 */
export const MAP_SIZE = 64;

/** 主角参数：移动速度、碰撞半径、自动攻击的间隔与射程。 */
export const PLAYER = { speed: 5.2, radius: 0.45, attackInterval: 0.75, attackRange: 2.4 };

/** 打坐时的修炼效率倍率（相对境界基础速率）。站着不动时也会有一点，但不值得挂。 */
export const MEDITATE = { rate: 1, idleRate: 0.08 };

/** 背包格子数。固定格数才有取舍，也省得 UI 无限滚动。 */
export const BAG_SLOTS = 12;

/** 掉落物在地上的样子与拾取距离。背包满时不会自动捡，会留在地上。 */
export const DROP = { radius: 0.3, pickupRange: 1.6 };

/** 同时存在的敌人上限与刷新间隔（秒）。 */
export const ENEMY = { max: 6, spawnInterval: 3.5, minSpawnDistance: 7, maxSpawnDistance: 16 };

/** 死亡惩罚：损失当前修为的比例，并在出生点复活。 */
export const DEATH = { cultivationLoss: 0.1, respawnX: 0, respawnZ: 0 };

/** 日志保留条数（表现层只显示最后几行）。 */
export const LOG_MAX = 40;

/** 自动存档间隔（秒）。client 用游戏内时间判断，内核不读真实时钟。 */
export const AUTOSAVE_SECONDS = 8;

/** 属性面板与战斗共用的属性形状。final = base + 装备加成。 */
export interface Stats {
    maxHp: number;
    atk: number;
    def: number;
    /** 每秒修为（打坐时按此值，走动时按 MEDITATE.idleRate 折算）。 */
    cultSpeed: number;
}

/** 境界定义。need = 从本境界突破到下一境所需的修为。 */
export interface RealmDef {
    name: string;
    /** 突破到下一境所需修为；最后一境用 Infinity。 */
    need: number;
    /** 该境界的基础属性（不含装备加成）。 */
    base: Stats;
}

/** 五个境界：炼气 → 筑基 → 金丹 → 元婴 → 化神。 */
export const REALMS: RealmDef[] = [
    { name: "炼气", need: 120, base: { maxHp: 120, atk: 12, def: 2, cultSpeed: 1.0 } },
    { name: "筑基", need: 320, base: { maxHp: 220, atk: 22, def: 6, cultSpeed: 2.0 } },
    { name: "金丹", need: 760, base: { maxHp: 380, atk: 38, def: 11, cultSpeed: 3.6 } },
    { name: "元婴", need: 1600, base: { maxHp: 600, atk: 60, def: 18, cultSpeed: 6.0 } },
    { name: "化神", need: Number.POSITIVE_INFINITY, base: { maxHp: 920, atk: 92, def: 27, cultSpeed: 9.5 } },
];

/** 装备槽。三槽各自只吃对应类型的装备。 */
export type EquipSlot = "weapon" | "armor" | "talisman";

/** 槽位显示名，供 UI 用（内核只提供数据，不给文案排版）。 */
export const EQUIP_SLOT_LABELS: Record<EquipSlot, string> = {
    weapon: "兵器",
    armor: "道袍",
    talisman: "法宝",
};

/** 物品类型：材料只堆叠，丹药可用，装备可穿。 */
export type ItemKind = "material" | "consume" | "equip";

/** 物品定义。 */
export interface ItemDef {
    id: string;
    name: string;
    kind: ItemKind;
    /** 单格堆叠上限；装备固定 1。 */
    stack: number;
    desc: string;
    /** 装备专用：可穿的槽位。 */
    slot?: EquipSlot;
    /** 装备专用：穿上的属性加成。 */
    bonus?: Partial<Stats>;
    /** 丹药专用：使用效果。 */
    effect?: { heal?: number; cultivation?: number };
}

/** 物品表。id 决定存档里的引用，改名可以，改 id 会让旧存档里的那格失效。 */
export const ITEMS: ItemDef[] = [
    {
        id: "herb.spirit",
        name: "灵草",
        kind: "material",
        stack: 99,
        desc: "山野灵气所结，炼气修士的口粮。",
    },
    {
        id: "pill.qi",
        name: "聚气丹",
        kind: "consume",
        stack: 20,
        desc: "服下立涨 60 点修为。",
        effect: { cultivation: 60 },
    },
    {
        id: "pill.heal",
        name: "回春丹",
        kind: "consume",
        stack: 20,
        desc: "服下回复 70 点气血。",
        effect: { heal: 70 },
    },
    {
        id: "sword.wood",
        name: "桃木剑",
        kind: "equip",
        stack: 1,
        desc: "练手用的木剑，聊胜于无。",
        slot: "weapon",
        bonus: { atk: 4 },
    },
    {
        id: "robe.cloth",
        name: "青布道袍",
        kind: "equip",
        stack: 1,
        desc: "粗布缝制，胜在耐穿。",
        slot: "armor",
        bonus: { maxHp: 40, def: 2 },
    },
    {
        id: "sword.frost",
        name: "寒霜剑",
        kind: "equip",
        stack: 1,
        desc: "魔修遗物，出鞘三尺生寒。",
        slot: "weapon",
        bonus: { atk: 14 },
    },
    {
        id: "talisman.jade",
        name: "青玉符",
        kind: "equip",
        stack: 1,
        desc: "玉中封着一缕地脉灵机，助长修为。",
        slot: "talisman",
        bonus: { cultSpeed: 1.5 },
    },
];

/** 按 id 取物品定义；存档里可能留着已下架的 id，取不到时由调用方跳过。 */
export function itemDef(id: string): ItemDef | undefined {
    return ITEMS.find((item) => item.id === id);
}

/** 敌人定义。 */
export interface EnemyDef {
    id: string;
    name: string;
    hp: number;
    atk: number;
    def: number;
    speed: number;
    /** 击杀给多少修为。 */
    cultivation: number;
    /** 引得它追人的距离。 */
    aggroRange: number;
    attackRange: number;
    attackInterval: number;
    /** 掉落表：概率 + 数量。判定走 world.rng。 */
    drops: Array<{ itemId: string; chance: number; count: number }>;
}

/** 敌人表：游魂是练手怪，魔修是会掉寒霜剑的小 boss。 */
export const ENEMIES: EnemyDef[] = [
    {
        id: "ghost",
        name: "游魂",
        hp: 34,
        atk: 7,
        def: 0,
        speed: 1.9,
        cultivation: 10,
        aggroRange: 7,
        attackRange: 1.3,
        attackInterval: 1.4,
        drops: [
            { itemId: "herb.spirit", chance: 0.75, count: 1 },
            { itemId: "pill.qi", chance: 0.12, count: 1 },
        ],
    },
    {
        id: "demon",
        name: "魔修",
        hp: 110,
        atk: 16,
        def: 4,
        speed: 2.4,
        cultivation: 32,
        aggroRange: 9,
        attackRange: 1.5,
        attackInterval: 1.2,
        drops: [
            { itemId: "herb.spirit", chance: 0.9, count: 2 },
            { itemId: "pill.heal", chance: 0.4, count: 1 },
            { itemId: "pill.qi", chance: 0.25, count: 1 },
            { itemId: "sword.frost", chance: 0.08, count: 1 },
        ],
    },
];

/** 按 id 取敌人定义。 */
export function enemyDef(id: string): EnemyDef | undefined {
    return ENEMIES.find((item) => item.id === id);
}

/** 任务目标：击杀指定怪 / 持有指定物品 / 达到指定境界。 */
export type QuestGoal =
    | { kind: "kill"; enemyId: string; count: number }
    | { kind: "gather"; itemId: string; count: number }
    | { kind: "realm"; realmIndex: number };

/** 奖励：修为与物品。所有发放都走 kernel/rewards.ts 的 grantRewards。 */
export interface Reward {
    cultivation?: number;
    items?: Array<{ itemId: string; count: number }>;
}

/** 任务定义。requires 用 id 数组表示前置，不做图论。 */
export interface QuestDef {
    id: string;
    title: string;
    desc: string;
    goal: QuestGoal;
    reward: Reward;
    requires?: string[];
}

/** 任务表：三条主线覆盖击杀 / 持有 / 境界三种目标，外加两条后续。 */
export const QUESTS: QuestDef[] = [
    {
        id: "quest.first-blood",
        title: "初入江湖",
        desc: "击杀 3 只游魂，试试手里的桃木剑。",
        goal: { kind: "kill", enemyId: "ghost", count: 3 },
        reward: { cultivation: 30, items: [{ itemId: "pill.heal", count: 2 }] },
    },
    {
        id: "quest.herb",
        title: "采药人",
        desc: "身上带 5 株灵草，山门药庐等着收。",
        goal: { kind: "gather", itemId: "herb.spirit", count: 5 },
        reward: { cultivation: 60, items: [{ itemId: "pill.qi", count: 2 }] },
        requires: ["quest.first-blood"],
    },
    {
        id: "quest.foundation",
        title: "筑基之路",
        desc: "修为攒够，突破到筑基境。",
        goal: { kind: "realm", realmIndex: 1 },
        reward: { cultivation: 80, items: [{ itemId: "talisman.jade", count: 1 }] },
        requires: ["quest.herb"],
    },
    {
        id: "quest.demon",
        title: "斩魔",
        desc: "魔修作祟，斩其二。",
        goal: { kind: "kill", enemyId: "demon", count: 2 },
        reward: { cultivation: 200, items: [{ itemId: "sword.frost", count: 1 }] },
        requires: ["quest.foundation"],
    },
    {
        id: "quest.ascend",
        title: "金丹大道",
        desc: "结成金丹，方算真正入了仙途。",
        goal: { kind: "realm", realmIndex: 2 },
        reward: { cultivation: 400, items: [{ itemId: "pill.qi", count: 5 }] },
        requires: ["quest.demon"],
    },
];
