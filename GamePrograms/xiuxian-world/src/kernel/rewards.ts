/**
 * kernel · 统一发奖入口
 *
 * 定位：全游戏只有这一个地方发修为与物品（任务交付、妖物击杀都走它）。
 *       发修为负责突破境界与升级回满；发物品负责入包并产出 personal loot 事件。
 */
import { getRealmDef, type RewardDef } from "./content.ts";
import { addItem } from "./inventory.ts";
import { recomputeStats } from "./stats.ts";
import type { PlayerState, World } from "./world.ts";

/** 发修为：处理境界突破、属性重算与升级回满，并产出 levelUp 个人事件。 */
export function grantExp(world: World, player: PlayerState, exp: number): void {
    if (exp <= 0) return;
    const content = world.content;
    player.exp += exp;

    while (player.realmIndex < content.progression.realms.length - 1) {
        const need = getRealmDef(content, player.realmIndex).expToNext;
        if (need <= 0 || player.exp < need) break;

        player.exp -= need;
        player.realmIndex += 1;
        recomputeStats(content, player);
        player.hp = player.maxHp;
        const realm = getRealmDef(content, player.realmIndex);
        world.events.push({
            type: "levelUp",
            playerId: player.id,
            realmIndex: player.realmIndex,
            realmName: realm.name,
            x: player.x,
            z: player.z,
        });
    }
}

/** 发物品：逐条入包，并为每条产出 personal loot 事件（日志 / 飘字用）。 */
export function grantItems(world: World, player: PlayerState, items: { itemId: string; count: number }[]): void {
    for (const entry of items) {
        if (entry.count <= 0) continue;
        addItem(player, entry.itemId, entry.count);
        world.events.push({
            type: "loot",
            playerId: player.id,
            itemId: entry.itemId,
            count: entry.count,
            x: player.x,
            z: player.z,
        });
    }
}

/** 发完整奖励（修为 + 物品）。 */
export function grantRewards(world: World, player: PlayerState, reward: RewardDef): void {
    grantExp(world, player, reward.exp);
    grantItems(world, player, reward.items);
}
