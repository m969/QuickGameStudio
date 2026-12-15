/**
 * kernel · 任务链
 *
 * 定位：接取、目标进度、交付与奖励发放的规则落点。
 *       任务链是线性前置（prerequisite）结构；收集类目标的进度实时从背包数量推导，不单独存一份进度。
 *       任务规则全部在服务端/内核校验：客户端只能发意图，不能自己完成或领奖。
 */
import { INTERACT_RANGE } from "./config.ts";
import type { Content, ObjectiveDef, QuestDef } from "./content.ts";
import { getNpcDef, getQuestDef } from "./content.ts";
import type { ActionResult } from "./inventory.ts";
import { countItem, removeItem } from "./inventory.ts";
import { grantRewards } from "./rewards.ts";
import type { PlayerState, World } from "./world.ts";

/** 玩家离任务发布 NPC 是否在交谈距离内。 */
function nearNpc(content: Content, player: PlayerState, npcId: string): boolean {
    const npc = getNpcDef(content, npcId);
    return Math.hypot(player.x - npc.x, player.z - npc.z) <= INTERACT_RANGE;
}

/** 单个任务目标当前进度（击杀取存储值，收集实时数背包）。 */
export function objectiveProgress(player: PlayerState, quest: QuestDef, index: number): number {
    return progressForObjective(player, quest.objectives[index], index);
}

function progressForObjective(player: PlayerState, objective: ObjectiveDef, index: number): number {
    if (objective.type === "kill") {
        const raw = player.quests.active?.killProgress[index] ?? 0;
        return Math.min(raw, objective.count);
    }
    return Math.min(countItem(player, objective.itemId), objective.count);
}

/** 任务是否所有目标已达成。 */
export function isQuestComplete(player: PlayerState, quest: QuestDef): boolean {
    for (let i = 0; i < quest.objectives.length; i += 1) {
        if (progressForObjective(player, quest.objectives[i], i) < quest.objectives[i].count) return false;
    }
    return true;
}

/** 某 NPC 当前可接取的任务（按 quests.json 顺序取第一个满足前置的）。 */
export function availableQuestFor(content: Content, player: PlayerState, npcId: string): QuestDef | null {
    if (player.quests.active !== null) return null;
    for (const quest of content.quests.quests) {
        if (quest.giverNpcId !== npcId) continue;
        if (player.quests.completed.includes(quest.id)) continue;
        if (quest.prerequisite !== null && !player.quests.completed.includes(quest.prerequisite)) continue;
        return quest;
    }
    return null;
}

/** 接取任务：校验距离、无进行中任务与前置条件，初始化击杀进度数组。 */
export function acceptQuest(world: World, player: PlayerState, questId: string): ActionResult {
    const content = world.content;
    const quest = getQuestDef(content, questId);
    if (player.quests.active !== null) return { ok: false, reason: "你已有进行中的任务" };
    if (player.quests.completed.includes(quest.id)) return { ok: false, reason: "这个任务已经完成过了" };
    if (quest.prerequisite !== null && !player.quests.completed.includes(quest.prerequisite)) {
        return { ok: false, reason: "尚未满足任务前置条件" };
    }
    if (!nearNpc(content, player, quest.giverNpcId)) return { ok: false, reason: "离任务发布者太远了" };

    player.quests.active = {
        questId: quest.id,
        killProgress: quest.objectives.map(() => 0),
        readyNotified: false,
    };
    world.events.push({ type: "questAccepted", playerId: player.id, questId: quest.id });
    return { ok: true };
}

/** 交付任务：校验目标达成与距离，扣除收集类物品后发奖并标记完成。 */
export function turnInQuest(world: World, player: PlayerState, questId: string): ActionResult {
    const content = world.content;
    const quest = getQuestDef(content, questId);
    const active = player.quests.active;
    if (active === null || active.questId !== quest.id) return { ok: false, reason: "当前没有进行中的这个任务" };
    if (!nearNpc(content, player, quest.giverNpcId)) return { ok: false, reason: "离任务发布者太远了" };
    if (!isQuestComplete(player, quest)) return { ok: false, reason: "任务目标尚未完成" };

    // 先扣收集类物品（isQuestComplete 已确认数量足够），再发奖，避免扣完再判定失败。
    for (const objective of quest.objectives) {
        if (objective.type === "collect") removeItem(player, objective.itemId, objective.count);
    }

    player.quests.active = null;
    player.quests.completed.push(quest.id);
    world.events.push({ type: "questCompleted", playerId: player.id, questId: quest.id, exp: quest.rewards.exp });
    grantRewards(world, player, quest.rewards);
    return { ok: true };
}

/** 妖物死亡时推进击杀类任务目标；全部达成时产出一次 questReady 提醒。 */
export function onMonsterKilled(world: World, player: PlayerState, monsterTypeId: string): void {
    const active = player.quests.active;
    if (active === null) return;
    const quest = getQuestDef(world.content, active.questId);

    let changed = false;
    quest.objectives.forEach((objective, index) => {
        if (objective.type !== "kill" || objective.monsterId !== monsterTypeId) return;
        if (active.killProgress[index] < objective.count) {
            active.killProgress[index] += 1;
            changed = true;
        }
    });

    if (changed && !active.readyNotified && isQuestComplete(player, quest)) {
        active.readyNotified = true;
        world.events.push({ type: "questReady", playerId: player.id, questId: quest.id });
    }
}
