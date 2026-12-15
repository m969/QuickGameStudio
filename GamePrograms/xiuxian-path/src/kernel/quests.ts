/**
 * kernel · 任务推进
 *
 * 定位：把世界事件翻成任务进度。**单向**：事件 → 任务，任务不反过来改世界。
 *       达成只把进度写满并置 ready（由 present 读成"可领取"），
 *       真正发奖励是玩家点领取时走 rewards.grantRewards，两件事分开。
 *
 * 为什么不直接发奖励：自动发奖会让玩家不知道自己拿了什么，也没法处理"背包满"。
 */
import { QUESTS, itemDef, enemyDef, type QuestDef, type QuestGoal } from "./config.ts";
import { countItem } from "./items.ts";
import type { GameEvent, World } from "./world.ts";

/** 任务状态（给 UI 用）：locked 前置未满足 / active 进行中 / ready 可领取 / done 已领取。 */
export type QuestStatus = "locked" | "active" | "ready" | "done";

/** 取任务定义。 */
export function questDef(id: string): QuestDef | undefined {
    return QUESTS.find((quest) => quest.id === id);
}

/** 前置是否都已完成（领取过）。 */
export function isUnlocked(world: World, quest: QuestDef): boolean {
    if (!quest.requires || quest.requires.length === 0) return true;
    return quest.requires.every((id) => world.quests[id]?.claimed === true);
}

/** 目标还差多少（ready 时为 0）。 */
export function goalCount(goal: QuestGoal): number {
    return goal.kind === "realm" ? 1 : goal.count;
}

/**
 * 当前进度。
 * gather 这类目标是"持有量"，不是累计量——所以每次都从背包重算，
 * 不依赖事件，玩家把灵草卖掉/用掉进度就会掉下来（符合"身上带 5 株"的语义）。
 */
export function currentProgress(world: World, quest: QuestDef): number {
    const state = world.quests[quest.id];
    if (!state) return 0;

    if (quest.goal.kind === "gather") {
        return Math.min(countItem(world, quest.goal.itemId), quest.goal.count);
    }
    return Math.min(state.progress, goalCount(quest.goal));
}

/** 任务状态。 */
export function questStatus(world: World, quest: QuestDef): QuestStatus {
    const state = world.quests[quest.id];
    if (!state) return "locked";
    if (state.claimed) return "done";
    if (!isUnlocked(world, quest)) return "locked";
    return currentProgress(world, quest) >= goalCount(quest.goal) ? "ready" : "active";
}

/** 目标描述（给 UI 当副标题）。 */
export function goalText(quest: QuestDef): string {
    switch (quest.goal.kind) {
        case "kill":
            return `击杀 ${enemyDef(quest.goal.enemyId)?.name ?? quest.goal.enemyId} × ${quest.goal.count}`;
        case "gather":
            return `持有 ${itemDef(quest.goal.itemId)?.name ?? quest.goal.itemId} × ${quest.goal.count}`;
        case "realm":
            return `突破至第 ${quest.goal.realmIndex + 1} 境`;
    }
}

/**
 * 用一条事件推进所有进行中的任务。由 rules 在产生事件后立即调用（内核内部，不开异步）。
 * 只处理 kill 目标：gather 靠重算，realm 靠突破时显式刷新。
 */
export function applyEventToQuests(world: World, event: GameEvent): void {
    if (event.type !== "kill") return;

    for (const quest of QUESTS) {
        if (quest.goal.kind !== "kill" || quest.goal.enemyId !== event.enemyId) continue;

        const state = world.quests[quest.id];
        if (!state || state.claimed || !isUnlocked(world, quest)) continue;
        if (state.progress >= quest.goal.count) continue;

        state.progress += 1;
    }
}

/** 突破类目标没有事件，靠这里把进度刷成 1（已达成的不再动）。 */
export function refreshRealmQuests(world: World): void {
    for (const quest of QUESTS) {
        if (quest.goal.kind !== "realm") continue;

        const state = world.quests[quest.id];
        if (!state || state.claimed || !isUnlocked(world, quest)) continue;
        if (world.player.realmIndex >= quest.goal.realmIndex) state.progress = 1;
    }
}
