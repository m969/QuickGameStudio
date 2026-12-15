/**
 * kernel · 存档序列化与还原
 *
 * 定位：把 PlayerState 里需要长期保存的字段导出成普通 JSON，读档时重建玩家并重算派生属性。
 *       派生量（maxHp / atk）一律不存，读档走 recomputeStats；进度类字段做引用校验，坏数据拒绝而不是崩。
 */
import { MAX_NAME_LENGTH } from "./config.ts";
import { resolvePosition } from "./collision.ts";
import type { Content } from "./content.ts";
import { recomputeStats } from "./stats.ts";
import type { EquipmentState, InventoryStack, PlayerState, QuestState, World } from "./world.ts";

/** 存档格式版本。结构变化时递增并兼容旧版本。 */
export const SAVE_VERSION = 1;

/** 落盘的玩家进度：不包含输入、冷却、目标等瞬时状态。 */
export interface SavedPlayer {
    version: number;
    id: string;
    name: string;
    x: number;
    z: number;
    heading: number;
    hp: number;
    exp: number;
    realmIndex: number;
    inventory: InventoryStack[];
    equipment: EquipmentState;
    quests: QuestState;
}

/** 把玩家导出为存档对象。 */
export function serializePlayer(player: PlayerState): SavedPlayer {
    return {
        version: SAVE_VERSION,
        id: player.id,
        name: player.name,
        x: player.x,
        z: player.z,
        heading: player.heading,
        hp: player.hp,
        exp: player.exp,
        realmIndex: player.realmIndex,
        inventory: player.inventory.map((stack) => ({ itemId: stack.itemId, count: stack.count })),
        equipment: { weapon: player.equipment.weapon, armor: player.equipment.armor },
        quests: {
            active:
                player.quests.active === null
                    ? null
                    : {
                          questId: player.quests.active.questId,
                          killProgress: [...player.quests.active.killProgress],
                          readyNotified: player.quests.active.readyNotified,
                      },
            completed: [...player.quests.completed],
        },
    };
}

/** 判断未知 JSON 是否长得像一份存档（只做结构检查，字段合法性由 restorePlayer 处理）。 */
export function parseSavedPlayer(raw: unknown): SavedPlayer | null {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const data = raw as Record<string, unknown>;
    if (data.version !== SAVE_VERSION) return null;
    if (typeof data.id !== "string" || typeof data.name !== "string") return null;
    if (typeof data.x !== "number" || typeof data.z !== "number" || typeof data.heading !== "number") return null;
    if (typeof data.hp !== "number" || typeof data.exp !== "number" || typeof data.realmIndex !== "number") return null;
    if (!Array.isArray(data.inventory)) return null;
    if (typeof data.equipment !== "object" || data.equipment === null) return null;
    const equipment = data.equipment as Record<string, unknown>;
    if (equipment.weapon !== null && typeof equipment.weapon !== "string") return null;
    if (equipment.armor !== null && typeof equipment.armor !== "string") return null;
    if (typeof data.quests !== "object" || data.quests === null) return null;
    const quests = data.quests as Record<string, unknown>;
    if (!Array.isArray(quests.completed)) return null;
    if (quests.active !== null && (typeof quests.active !== "object" || Array.isArray(quests.active))) return null;
    return raw as SavedPlayer;
}

/** 防御性过滤坏物品与坏任务引用（存档是外部输入）。 */
function sanitizeInventory(content: Content, raw: SavedPlayer): InventoryStack[] {
    const result: InventoryStack[] = [];
    const validIds = new Set(content.items.items.map((item) => item.id));
    const rawInventory: unknown[] = raw.inventory;
    for (const entry of rawInventory) {
        if (typeof entry !== "object" || entry === null) continue;
        const stack = entry as Record<string, unknown>;
        if (typeof stack.itemId !== "string" || !validIds.has(stack.itemId)) continue;
        if (typeof stack.count !== "number" || !Number.isFinite(stack.count) || stack.count < 1) continue;
        const count = Math.floor(stack.count);
        const existing = result.find((existingStack) => existingStack.itemId === stack.itemId);
        if (existing) existing.count += count;
        else result.push({ itemId: stack.itemId, count });
    }
    return result;
}

/** 只保留类型匹配且物品存在的装备槽。 */
function sanitizeEquipment(content: Content, raw: SavedPlayer): EquipmentState {
    const readSlot = (id: unknown, type: "weapon" | "armor"): string | null => {
        if (typeof id !== "string") return null;
        const def = content.items.items.find((item) => item.id === id);
        if (!def || def.type !== type) return null;
        return def.id;
    };
    return { weapon: readSlot(raw.equipment.weapon, "weapon"), armor: readSlot(raw.equipment.armor, "armor") };
}

/** 过滤坏任务引用：已完成列表只留存在的任务；进行中任务目标数量必须对得上。 */
function sanitizeQuests(content: Content, raw: SavedPlayer): QuestState {
    const completed: string[] = [];
    for (const questId of raw.quests.completed) {
        if (typeof questId !== "string") continue;
        const def = content.quests.quests.find((quest) => quest.id === questId);
        if (def && !completed.includes(questId)) completed.push(questId);
    }

    let active: QuestState["active"] = null;
    const rawActive = raw.quests.active;
    if (rawActive !== null && typeof rawActive === "object") {
        const def = content.quests.quests.find((quest) => quest.id === rawActive.questId);
        if (def && !completed.includes(def.id)) {
            const killProgress = def.objectives.map((objective, index) => {
                if (objective.type !== "kill") return 0;
                const value = Array.isArray(rawActive.killProgress) ? rawActive.killProgress[index] : 0;
                if (typeof value !== "number" || !Number.isFinite(value)) return 0;
                return Math.min(Math.max(0, Math.floor(value)), objective.count);
            });
            active = {
                questId: def.id,
                killProgress,
                readyNotified: rawActive.readyNotified === true,
            };
        }
    }
    return { active, completed };
}

/**
 * 把存档还原成玩家并加入世界；返回重建后的 PlayerState。
 * 坐标做碰撞解算，境界索引夹进合法区间，生命夹在 1..maxHp（读档不复活在尸堆里）。
 */
export function restorePlayer(world: World, saved: SavedPlayer): PlayerState {
    const content = world.content;
    const realms = content.progression.realms;
    const realmIndex = Math.min(Math.max(Math.floor(saved.realmIndex), 0), realms.length - 1);
    // 存档时已经陨落（hp <= 0）：按复活规则回到营地出生点。
    const savedHpRaw = Number.isFinite(saved.hp) ? saved.hp : 0;
    const startPoint = savedHpRaw <= 0 ? content.zone.spawn : { x: saved.x, z: saved.z };
    const point = resolvePosition(startPoint.x, startPoint.z, 0.45, content.zone);

    const cooldowns: Record<string, number> = {};
    for (const skill of content.skills.skills) cooldowns[skill.id] = 0;

    const quests = sanitizeQuests(content, saved);
    const name = saved.name.slice(0, MAX_NAME_LENGTH) || `修士${saved.id.slice(0, 4)}`;

    const player: PlayerState = {
        id: saved.id,
        name,
        x: point.x,
        z: point.z,
        heading: Number.isFinite(saved.heading) ? saved.heading : 0,
        hp: 1,
        maxHp: 1,
        atk: 0,
        alive: true,
        respawnIn: 0,
        realmIndex,
        exp: Math.max(0, Math.floor(Number.isFinite(saved.exp) ? saved.exp : 0)),
        inventory: sanitizeInventory(content, saved),
        equipment: sanitizeEquipment(content, saved),
        quests,
        input: { steerX: 0, steerZ: 0, moveTarget: null, autoChase: false },
        targetId: null,
        attackCooldown: 0,
        combatCooldown: 0,
        cooldowns,
    };
    recomputeStats(content, player);
    player.hp = savedHpRaw <= 0 ? player.maxHp : Math.min(Math.max(1, Math.round(savedHpRaw)), player.maxHp);
    world.players[player.id] = player;
    return player;
}
