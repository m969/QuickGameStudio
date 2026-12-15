/**
 * kernel · 奖励发放
 *
 * 定位：**唯一**发东西的入口。任务领取、击杀掉落、突破馈赠都应走这里，
 *       这样"背包满了怎么办""要不要记日志""要不要记事件"只有一处答案。
 *
 * 策略：先试放背包；放不下的部分**不放地上**，而是返回缺口数量让调用方提示，
 *       避免"领奖时背包满 → 奖励凭空消失"和"领奖掉一地"两种更差的手感。
 */
import { addItem } from "./items.ts";
import { addLog, type World } from "./world.ts";
import type { Reward } from "./config.ts";
import { itemDef } from "./config.ts";

/** 发放结果：实际发生的事，供调用方写日志/提示。 */
export interface GrantResult {
    cultivation: number;
    /** 成功放进背包的条目。 */
    items: Array<{ itemId: string; count: number }>;
    /** 因背包满而没放下的条目（数量为缺口）。 */
    lost: Array<{ itemId: string; count: number }>;
}

/**
 * 发放一份奖励。
 * @param world  目标世界
 * @param reward 奖励定义
 * @param source 日志里显示的来源，例如任务名
 */
export function grantRewards(world: World, reward: Reward, source: string): GrantResult {
    const result: GrantResult = { cultivation: 0, items: [], lost: [] };

    if (reward.cultivation) {
        world.player.cultivation += reward.cultivation;
        result.cultivation = reward.cultivation;
        world.saveDirty = true;
    }

    for (const entry of reward.items ?? []) {
        const placed = addItem(world, entry.itemId, entry.count);
        if (placed > 0) result.items.push({ itemId: entry.itemId, count: placed });
        if (placed < entry.count) result.lost.push({ itemId: entry.itemId, count: entry.count - placed });
    }

    const parts: string[] = [];
    if (result.cultivation > 0) parts.push(`修为 +${result.cultivation}`);
    for (const item of result.items) {
        parts.push(`${itemDef(item.itemId)?.name ?? item.itemId} ×${item.count}`);
    }
    if (parts.length > 0) addLog(world, `${source}：${parts.join("，")}`);
    if (result.lost.length > 0) {
        addLog(world, `${source}：背包已满，${result.lost.map((l) => itemDef(l.itemId)?.name ?? l.itemId).join("、")} 未能收取`);
    }

    return result;
}
