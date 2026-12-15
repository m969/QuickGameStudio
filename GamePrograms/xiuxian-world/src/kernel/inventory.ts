/**
 * kernel · 背包与装备
 *
 * 定位：物品的进出、堆叠、装备穿脱与消耗品使用的唯一落点。
 *       装备变化后调用 recomputeStats，属性不会漂移。
 *       所有可能被玩家输入触发的失败都返回 ActionResult（带中文原因），不抛异常。
 */
import { getItemDef, type Content, type ItemType } from "./content.ts";
import { recomputeStats } from "./stats.ts";
import type { InventoryStack, PlayerState } from "./world.ts";

/** 一次玩家操作的纯结果：失败时带可展示的原因；成功时可带数值（如治疗量）。 */
export interface ActionResult {
    ok: boolean;
    reason?: string;
    amount?: number;
}

/** 背包里某物品的总数（所有堆叠相加）。 */
export function countItem(player: PlayerState, itemId: string): number {
    let total = 0;
    for (const stack of player.inventory) {
        if (stack.itemId === itemId) total += stack.count;
    }
    return total;
}

/** 往背包里加物品：按 itemId 堆叠，不设格数上限（原型取向）。 */
export function addItem(player: PlayerState, itemId: string, count: number): void {
    if (count <= 0) return;
    const stack = player.inventory.find((entry) => entry.itemId === itemId);
    if (stack) {
        stack.count += count;
        return;
    }
    player.inventory.push({ itemId, count });
}

/** 从背包扣物品；数量不足返回 false 且不改动背包。 */
export function removeItem(player: PlayerState, itemId: string, count: number): boolean {
    if (count <= 0) return true;
    if (countItem(player, itemId) < count) return false;

    let remaining = count;
    for (let i = player.inventory.length - 1; i >= 0 && remaining > 0; i -= 1) {
        const stack = player.inventory[i];
        if (stack.itemId !== itemId) continue;
        const taken = Math.min(stack.count, remaining);
        stack.count -= taken;
        remaining -= taken;
        if (stack.count === 0) player.inventory.splice(i, 1);
    }
    return true;
}

/** 判断物品类型是否可装备到某个槽位。 */
function slotForType(type: ItemType): "weapon" | "armor" | null {
    if (type === "weapon") return "weapon";
    if (type === "armor") return "armor";
    return null;
}

/** 穿装备：把背包里的一件装备穿上，原来槽位里的旧装备退回背包。 */
export function equipItem(content: Content, player: PlayerState, itemId: string): ActionResult {
    const def = getItemDef(content, itemId);
    const slot = slotForType(def.type);
    if (slot === null) return { ok: false, reason: "这件物品不能装备" };
    if (countItem(player, itemId) < 1) return { ok: false, reason: "背包里没有这件装备" };

    removeItem(player, itemId, 1);
    const previous = player.equipment[slot];
    if (previous !== null) addItem(player, previous, 1);
    player.equipment[slot] = itemId;
    recomputeStats(content, player);
    return { ok: true };
}

/** 卸下某个槽位的装备，退回背包。 */
export function unequipSlot(content: Content, player: PlayerState, slot: "weapon" | "armor"): ActionResult {
    const itemId = player.equipment[slot];
    if (itemId === null) return { ok: false, reason: "该槽位没有装备" };

    player.equipment[slot] = null;
    addItem(player, itemId, 1);
    recomputeStats(content, player);
    return { ok: true };
}

/** 使用消耗品：回血类立即生效并扣掉一件；非消耗品或已满血时给出原因。 */
export function useConsumable(content: Content, player: PlayerState, itemId: string): ActionResult {
    const def = getItemDef(content, itemId);
    if (def.type !== "consumable") return { ok: false, reason: "这件物品不能直接使用" };
    if (!player.alive) return { ok: false, reason: "魂未归位，无法服药" };
    if (countItem(player, itemId) < 1) return { ok: false, reason: "背包里没有这件丹药" };

    const heal = def.heal ?? 0;
    const actual = Math.min(player.maxHp - player.hp, heal);
    if (actual <= 0) return { ok: false, reason: "气血充盈，无需服药" };

    removeItem(player, itemId, 1);
    player.hp += actual;
    return { ok: true, amount: actual };
}

/** 背包堆叠列表的浅拷贝（快照 / 存档用）。 */
export function cloneInventory(player: PlayerState): InventoryStack[] {
    return player.inventory.map((stack) => ({ itemId: stack.itemId, count: stack.count }));
}
