/**
 * kernel · 数值表与武器/道具定义
 *
 * 定位：玩法里所有可调数字、武器与道具表的唯一落点。改手感、改强度只动本文件，不碰逻辑。
 * 禁令（TEMPLATE-SPEC §3）：本层不引 three / DOM / Math.random / Date。
 */

/** 内核推进频率（Hz）。client 与 server 都必须按这个频率喂 step。 */
export const TICK_HZ = 30;

/** 单个内核步的秒数，等于 1 / TICK_HZ。 */
export const DT = 1 / TICK_HZ;

/** 单帧时间上限（秒）。切标签页回来时 dt 会非常大，调用方需按它钳住。 */
export const MAX_FRAME_DT = 0.05;

/** 每局时长（秒）。 */
export const ROUND_SECONDS = 90;

/** 圆形擂台半径（世界单位，原 10.5 放大 3 倍 → 31.5），所有玩家活动范围都在这个圈内。 */
export const ARENA_RADIUS = 31.5;

/** 宝箱沿半径 14.4 的圆分布（原 4.8 的 3 倍）。 */
export const CHEST_RING_RADIUS = 14.4;

/** AI 剑修初始站位半径（原 7.2 的 3 倍）。 */
export const BOT_SPAWN_RADIUS = 21.6;

/** 玩家碰撞半径（世界单位）。 */
export const PLAYER_RADIUS = 0.55;

/** 除玩家外的 AI 剑修数量（局内共 1 + BOT_COUNT 名玩家混战）。 */
export const BOT_COUNT = 4;

/** 玩家最大生命与开局护盾层数。 */
export const PLAYER_MAX_HP = 100;
export const START_SHIELD = 1;
export const MAX_SHIELD = 3;

/** 移动速度与蓄势时移动速度倍率（蓄势也能移动选位，但稍慢）。 */
export const MOVE_SPEED = 6.2;
export const CHARGE_MOVE_FACTOR = 0.82;

/** 蓄满所需时间（秒）。 */
export const CHARGE_MAX = 1.5;

/** 一剑斩的范围成长：蓄势越久，攻击距离越远、扇形角度越大、伤害越高。 */
export const ATTACK_MIN_RANGE = 3.2;
export const ATTACK_MAX_RANGE = 7.6;
export const ATTACK_MIN_HALF_ANGLE = 0.55;
export const ATTACK_MAX_HALF_ANGLE = 0.95;
export const ATTACK_MIN_DAMAGE = 16;
export const ATTACK_MAX_DAMAGE = 34;

/** 出招后的攻击冷却（秒），防止贴脸连点。 */
export const ATTACK_COOLDOWN = 0.55;

/** 阵亡后的复活等待时间（秒）。 */
export const RESPAWN_DELAY = 3;

/** 宝箱数量与击碎后的重生时间（秒）。 */
export const CHEST_COUNT = 6;
export const CHEST_RESPAWN = 16;

/** 宝箱碰撞半径与掉落物自动拾取半径。 */
export const CHEST_RADIUS = 0.55;
export const PICKUP_RADIUS = 1.25;

/** 道具效果数值。 */
export const HEAL_AMOUNT = 35;

/** 默认武器 id。 */
export const DEFAULT_WEAPON_ID = "bamboo-sword";

/** 武器定义：伤害加成 + 攻击距离加成。 */
export interface WeaponDef {
    id: string;
    name: string;
    damageBonus: number;
    rangeBonus: number;
    color: string;
}

/** 宝箱可掉落的武器表。 */
export const WEAPONS: Record<string, WeaponDef> = {
    "bamboo-sword": { id: "bamboo-sword", name: "青竹剑", damageBonus: 0, rangeBonus: 0, color: "#9be564" },
    "iron-sword": { id: "iron-sword", name: "玄铁剑", damageBonus: 8, rangeBonus: 0, color: "#c9d6e3" },
    "azure-sword": { id: "azure-sword", name: "青霜剑", damageBonus: 2, rangeBonus: 1.3, color: "#7fe7ff" },
    "flame-sword": { id: "flame-sword", name: "赤霄剑", damageBonus: 11, rangeBonus: 0.6, color: "#ff9f43" },
};

/** 道具定义：护盾符 / 回气丹。 */
export interface ItemDef {
    id: string;
    name: string;
    color: string;
    desc: string;
}

export const ITEMS: Record<string, ItemDef> = {
    "shield-talisman": { id: "shield-talisman", name: "护盾符", color: "#8ff0ff", desc: "护盾 +1（上限 3）" },
    "healing-pill": { id: "healing-pill", name: "回气丹", color: "#ff8fa3", desc: `回复 ${HEAL_AMOUNT} 生命` },
};

/** 宝箱掉落池：武器 + 道具，按索引等概率抽取（rng 驱动）。 */
export interface LootEntry {
    itemId: string;
    kind: "weapon" | "item";
}

export const CHEST_LOOT: LootEntry[] = [
    { itemId: "iron-sword", kind: "weapon" },
    { itemId: "azure-sword", kind: "weapon" },
    { itemId: "flame-sword", kind: "weapon" },
    { itemId: "shield-talisman", kind: "item" },
    { itemId: "healing-pill", kind: "item" },
    { itemId: "healing-pill", kind: "item" },
];

/** AI 剑修名字。 */
export const BOT_NAMES = ["剑痴", "酒剑仙", "青莲客", "斩月"];

/** 取武器定义；id 缺失属于配置错误，直接抛错。 */
export function getWeaponDef(id: string): WeaponDef {
    const def = WEAPONS[id];
    if (!def) throw new Error(`未知武器：${id}`);
    return def;
}

/** 取道具定义；id 缺失属于配置错误，直接抛错。 */
export function getItemDef(id: string): ItemDef {
    const def = ITEMS[id];
    if (!def) throw new Error(`未知道具：${id}`);
    return def;
}

/** 掉落物统一取显示名与颜色（武器 / 道具二选一）。 */
export function lootDisplay(kind: "weapon" | "item", itemId: string): { name: string; color: string } {
    if (kind === "weapon") {
        const def = getWeaponDef(itemId);
        return { name: def.name, color: def.color };
    }
    const def = getItemDef(itemId);
    return { name: def.name, color: def.color };
}
