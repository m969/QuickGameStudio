/**
 * kernel · 存档序列化
 *
 * 定位：World 与一份可长期保存的 SaveData 互转。
 *       只存"会影响玩法的状态"，**派生量一律不存**（属性、任务是否可领取、背包满没满都重算）。
 *
 * 禁令（TEMPLATE-SPEC §3）：不读 Date。存档时间戳由 server/client 传入。
 * 版本策略：结构变了就加 SAVE_VERSION，旧版存档被拒绝而不是崩掉。
 */
import { BAG_SLOTS, QUESTS, REALMS, itemDef } from "./config.ts";
import { recomputeStats } from "./stats.ts";
import {
    addLog,
    createPlayer,
    createWorld,
    emptyInventory,
    emptyQuests,
    type ItemStack,
    type QuestState,
    type World,
} from "./world.ts";
import { makeRng } from "./rng.ts";

/** 存档格式版本。 */
export const SAVE_VERSION = 1;

/** 一份存档。字段都是普通 JSON 值。 */
export interface SaveData {
    version: number;
    /** 存档时间戳（毫秒）。由调用方传入，内核不读时钟。 */
    savedAt: number;
    seed: number;
    time: number;
    ticks: number;
    player: {
        realmIndex: number;
        cultivation: number;
        hp: number;
        x: number;
        z: number;
    };
    equip: { weapon: ItemStack | null; armor: ItemStack | null; talisman: ItemStack | null };
    inventory: Array<ItemStack | null>;
    quests: Record<string, QuestState>;
}

/** 从世界抓一份存档。 */
export function captureSave(world: World, savedAt: number): SaveData {
    return {
        version: SAVE_VERSION,
        savedAt,
        seed: world.seed,
        time: world.time,
        ticks: world.ticks,
        player: {
            realmIndex: world.player.realmIndex,
            cultivation: world.player.cultivation,
            hp: world.player.hp,
            x: world.player.x,
            z: world.player.z,
        },
        equip: {
            weapon: world.equip.weapon ? { ...world.equip.weapon } : null,
            armor: world.equip.armor ? { ...world.equip.armor } : null,
            talisman: world.equip.talisman ? { ...world.equip.talisman } : null,
        },
        inventory: world.inventory.map((slot) => (slot ? { ...slot } : null)),
        quests: Object.fromEntries(Object.entries(world.quests).map(([id, state]) => [id, { ...state }])),
    };
}

/** 还原结果：成功给世界，失败给原因（界面要能说清为什么读不出来）。 */
export type RestoreResult = { ok: true; world: World } | { ok: false; reason: string };

/**
 * 从存档还原世界。
 * 所有外部数字都当不可信输入：版本、境界下标、物品 id、堆叠数量逐项夹紧，
 * 坏数据被丢掉而不是让世界进入非法状态。
 */
export function restoreSave(raw: unknown, opts: { savedAtFallback: number }): RestoreResult {
    if (typeof raw !== "object" || raw === null) return { ok: false, reason: "存档不是对象" };
    const data = raw as Partial<SaveData>;

    if (data.version !== SAVE_VERSION) {
        return { ok: false, reason: `存档版本 ${String(data.version)} 与当前 ${SAVE_VERSION} 不符` };
    }

    const seed = Number.isFinite(data.seed) ? (data.seed as number) >>> 0 : 0;
    const world = createWorld({ seed });
    // createWorld 会顺手刷一只怪并写日志；读档时把这两样清掉，避免"读档就多一只怪"。
    world.enemies = [];
    world.drops = [];
    world.log = [];
    world.events = [];

    const player: Partial<SaveData["player"]> = data.player ?? {};
    const realmIndex = clampInt(player.realmIndex, 0, REALMS.length - 1, 0);
    world.player = createPlayer();
    world.player.realmIndex = realmIndex;
    world.player.cultivation = Math.max(0, Number(player.cultivation) || 0);
    world.player.x = Number(player.x) || 0;
    world.player.z = Number(player.z) || 0;
    world.time = Math.max(0, Number(data.time) || 0);
    world.ticks = Math.max(0, Number(data.ticks) || 0);
    world.rng = makeRng(seed + (world.ticks % 0xffff));

    // 装备：只认物品表里存在、且槽位对得上的。
    world.equip = { weapon: null, armor: null, talisman: null };
    for (const slot of ["weapon", "armor", "talisman"] as const) {
        const stack = sanitizeStack(data.equip?.[slot]);
        if (!stack) continue;
        const def = itemDef(stack.itemId);
        if (def?.kind === "equip" && def.slot === slot) world.equip[slot] = stack;
    }

    // 背包：按固定格数铺，坏条目丢成空格。
    world.inventory = emptyInventory();
    const incoming = Array.isArray(data.inventory) ? data.inventory : [];
    for (let i = 0; i < BAG_SLOTS && i < incoming.length; i += 1) {
        world.inventory[i] = sanitizeStack(incoming[i]);
    }

    // 任务：表里有的才认，claimed 必须是布尔。
    world.quests = emptyQuests();
    for (const quest of QUESTS) {
        const state = data.quests?.[quest.id];
        if (!state) continue;
        world.quests[quest.id] = {
            progress: clampInt(state.progress, 0, Number.MAX_SAFE_INTEGER, 0),
            claimed: state.claimed === true,
        };
    }

    // 属性与血量：先重算再夹，避免旧档里 hp 超过新上限。
    recomputeStats(world);
    world.player.hp = Math.min(Math.max(1, Number(player.hp) || world.stats.maxHp), world.stats.maxHp);
    world.saveDirty = false;

    addLog(world, `读取存档：${REALMS[world.player.realmIndex].name}境，修为 ${Math.floor(world.player.cultivation)}。`);
    void opts.savedAtFallback;

    return { ok: true, world };
}

/** 一格物品的防御性清洗：未知 id、非法数量都视为空。 */
function sanitizeStack(raw: unknown): ItemStack | null {
    if (typeof raw !== "object" || raw === null) return null;
    const stack = raw as Partial<ItemStack>;
    if (typeof stack.itemId !== "string") return null;

    const def = itemDef(stack.itemId);
    if (!def) return null;

    const count = clampInt(stack.count, 1, def.stack, 0);
    return count > 0 ? { itemId: def.id, count } : null;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(num)));
}
