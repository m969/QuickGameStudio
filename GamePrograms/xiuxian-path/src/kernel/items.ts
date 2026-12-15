/**
 * kernel · 背包与装备
 *
 * 定位：物品的进出与穿戴。全是纯函数，只改 world 的 inventory / equip，
 *       改完由调用方决定是否重算属性（穿戴必须重算，捡材料不必）。
 *
 * 设计：固定格数 + 堆叠。背包满时 addItem 返回"没放下的数量"，
 *       rules 据此把掉落留在地上并发一条 bagFull 事件，而不是静默吞掉。
 */
import { BAG_SLOTS, itemDef, type EquipSlot, type Stats } from "./config.ts";
import type { World } from "./world.ts";

/** 往背包里塞物品，返回实际放进去的数量。优先补已有堆叠，再占空格。 */
export function addItem(world: World, itemId: string, count: number): number {
    const def = itemDef(itemId);
    if (!def || count <= 0) return 0;

    let left = count;

    // 第一轮：补已有堆叠（装备 stack 为 1，自然补不上）。
    for (const slot of world.inventory) {
        if (left <= 0) break;
        if (!slot || slot.itemId !== itemId) continue;
        const room = def.stack - slot.count;
        if (room <= 0) continue;
        const moved = Math.min(room, left);
        slot.count += moved;
        left -= moved;
    }

    // 第二轮：占空格。
    for (let i = 0; i < world.inventory.length && left > 0; i += 1) {
        if (world.inventory[i]) continue;
        const moved = Math.min(def.stack, left);
        world.inventory[i] = { itemId, count: moved };
        left -= moved;
    }

    return count - left;
}

/** 数一数背包（不含装备槽）里某种物品的总数。任务的"持有"目标读它。 */
export function countItem(world: World, itemId: string): number {
    let total = 0;
    for (const slot of world.inventory) {
        if (slot?.itemId === itemId) total += slot.count;
    }
    return total;
}

/** 从某一格取出 n 个；取空则该格置 null。返回实际取出的数量。 */
export function takeFromSlot(world: World, index: number, count: number): number {
    const slot = world.inventory[index];
    if (!slot || count <= 0) return 0;

    const taken = Math.min(slot.count, count);
    slot.count -= taken;
    if (slot.count <= 0) world.inventory[index] = null;
    return taken;
}

/** 背包里第一个空格的下标；没有则 -1。 */
export function firstEmptySlot(world: World): number {
    for (let i = 0; i < world.inventory.length; i += 1) {
        if (!world.inventory[i]) return i;
    }
    return -1;
}

/** 背包是否已满（装备槽不算）。 */
export function isBagFull(world: World): boolean {
    return firstEmptySlot(world) === -1;
}

/** 装备的总加成（三个槽相加）。属性重算读它。 */
export function equipBonus(world: World): Partial<Stats> {
    const bonus: Partial<Stats> = {};
    for (const stack of Object.values(world.equip)) {
        if (!stack) continue;
        const def = itemDef(stack.itemId);
        if (!def?.bonus) continue;
        for (const [key, value] of Object.entries(def.bonus) as Array<[keyof Stats, number]>) {
            bonus[key] = (bonus[key] ?? 0) + value;
        }
    }
    return bonus;
}

/**
 * 把背包第 index 格的装备穿上。
 * 原来那件会退回同一格（所以格数不变，不会因为换装而溢出）。
 * 调用方负责 recomputeStats。
 */
export function equipFromSlot(world: World, index: number): { ok: boolean; slot?: EquipSlot; name?: string } {
    const stack = world.inventory[index];
    if (!stack) return { ok: false };

    const def = itemDef(stack.itemId);
    if (!def || def.kind !== "equip" || !def.slot) return { ok: false };

    const previous = world.equip[def.slot];
    world.equip[def.slot] = { itemId: stack.itemId, count: 1 };

    // 旧装备回背包：优先塞回原格，避免"换装后背包里多出一件"的错觉。
    if (previous) {
        world.inventory[index] = { ...previous };
    } else {
        stack.count -= 1;
        if (stack.count <= 0) world.inventory[index] = null;
    }

    return { ok: true, slot: def.slot, name: def.name };
}

/**
 * 卸下某个槽位的装备。
 * 背包满时拒绝卸下（否则装备会凭空消失），返回 false 让界面提示。
 */
export function unequipToBag(world: World, slot: EquipSlot): boolean {
    const current = world.equip[slot];
    if (!current) return false;
    if (isBagFull(world)) return false;

    const index = firstEmptySlot(world);
    if (index < 0) return false;

    world.inventory[index] = { ...current };
    world.equip[slot] = null;
    return true;
}

/** 背包是不是空的（调试抽屉与存档校验会用到）。 */
export function isInventoryEmpty(world: World): boolean {
    return world.inventory.every((slot) => slot === null) && BAG_SLOTS === world.inventory.length;
}
