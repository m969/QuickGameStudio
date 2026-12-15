/**
 * kernel · 派生属性
 *
 * 定位：玩家的最大生命与攻击力是**派生量**（境界基础 + 装备加成），
 *       任何改来源的路径（升级、换装、卸装、读档）都统一走 recomputeStats，绝不直接 `atk += 5`。
 *       参考 xiuxian-path 的属性边界约定。
 */
import { getItemDef, getRealmDef, type Content } from "./content.ts";
import type { PlayerState } from "./world.ts";

/**
 * 按当前境界与装备重算最大生命 / 攻击力，并把当前生命夹回上限。
 * 不回血：升级回满由 rewards 处理，装备变化只保证不超上限。
 */
export function recomputeStats(content: Content, player: PlayerState): void {
    const realm = getRealmDef(content, player.realmIndex);
    let bonusAtk = 0;
    let bonusHp = 0;

    const equipment = player.equipment;
    for (const itemId of [equipment.weapon, equipment.armor]) {
        if (itemId === null) continue;
        const stats = getItemDef(content, itemId).stats;
        if (!stats) continue;
        bonusAtk += stats.atk ?? 0;
        bonusHp += stats.hp ?? 0;
    }

    player.atk = realm.atk + bonusAtk;
    player.maxHp = realm.maxHp + bonusHp;
    if (player.hp > player.maxHp) player.hp = player.maxHp;
    if (player.hp < 0) player.hp = 0;
}

/** 取某境界升到下一境所需修为；最高境界返回 0（表示不再突破）。 */
export function expToNextFor(content: Content, realmIndex: number): number {
    return getRealmDef(content, realmIndex).expToNext;
}
