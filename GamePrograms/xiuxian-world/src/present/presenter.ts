/**
 * present · 表现层
 *
 * 定位：把内核快照加工成渲染层能直接用的视图数据（ViewModel）——
 *       实体位置插值、相机姿态、HUD 数值、任务追踪、对话面板、飘字与技能特效。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three、不碰 DOM、不使用真正意义上的随机源。
 *       所有文字与数值都由快照 + 静态内容表（JSON）计算得到，可直接脱离浏览器验证。
 */
import { INTERACT_RANGE } from "../kernel/config.ts";
import type {
    Content,
    GameEvent,
    ItemType,
    ObjectiveDef,
    QuestDef,
    RewardDef,
    SkillDef,
    Snapshot,
} from "../kernel/index.ts";
import {
    getItemDef,
    getMonsterDef,
    getNpcDef,
    getQuestDef,
    getRealmDef,
    getSkillDef,
} from "../kernel/index.ts";
import { cameraHeightFor, cameraPose, type CameraPose } from "./camera.ts";

/** 同时存在的飘字上限；超出丢弃最旧的。 */
export const MAX_FLOATS = 32;
/** 同时存在的技能/受击特效上限。 */
export const MAX_EFFECTS = 32;
/** 日志最多保留条数。 */
export const MAX_LOGS = 5;

/** 技能按钮的视图数据。 */
export interface HudSkill {
    id: string;
    name: string;
    key: string;
    desc: string;
    color: string;
    cooldown: number;
    remaining: number;
    ready: boolean;
}

/** 任务目标条目（HUD 只负责显示）。 */
export interface HudObjective {
    text: string;
    current: number;
    count: number;
    done: boolean;
}

/** 右侧任务追踪面板数据。 */
export interface HudQuestTracker {
    questId: string;
    title: string;
    summary: string;
    objectives: HudObjective[];
    ready: boolean;
    hint: string;
}

/** NPC 对话面板数据（是否可接/可交已在表现层算好，规则仍由内核校验）。 */
export interface HudDialogue {
    npcId: string;
    npcName: string;
    npcTitle: string;
    color: string;
    text: string;
    questId: string | null;
    questTitle: string;
    objectives: HudObjective[];
    rewardText: string;
    canAccept: boolean;
    canTurnIn: boolean;
}

/** 顶部目标框数据。 */
export interface HudTarget {
    id: number;
    name: string;
    hp: number;
    maxHp: number;
    ratio: number;
}

/** 靠近 NPC 时的交互提示。 */
export interface HudNpcPrompt {
    id: string;
    name: string;
    text: string;
}

/** 玩家自身状态面板数据。 */
export interface SelfHud {
    id: string;
    name: string;
    realmIndex: number;
    realmName: string;
    atk: number;
    hp: number;
    maxHp: number;
    hpRatio: number;
    exp: number;
    expToNext: number;
    expRatio: number;
    alive: boolean;
    respawnIn: number;
    completedQuests: number;
    totalQuests: number;
}

/** 场景中的玩家视图（插值后坐标）。 */
export interface ViewPlayer {
    id: string;
    name: string;
    x: number;
    y: number;
    z: number;
    heading: number;
    hp: number;
    maxHp: number;
    ratio: number;
    realmIndex: number;
    alive: boolean;
    isSelf: boolean;
}

/** 场景中的妖物视图。 */
export interface ViewMonster {
    id: number;
    typeId: string;
    name: string;
    x: number;
    y: number;
    z: number;
    hp: number;
    maxHp: number;
    ratio: number;
    alive: boolean;
    color: string;
    radius: number;
    isTarget: boolean;
}

/** 场景中的掉落物视图。 */
export interface ViewDrop {
    id: number;
    itemId: string;
    name: string;
    color: string;
    x: number;
    y: number;
    z: number;
}

/** 场景中的 NPC 视图。 */
export interface ViewNpc {
    id: string;
    name: string;
    title: string;
    color: string;
    x: number;
    z: number;
}

/** 世界坐标飘字（伤害/治疗/突破）。 */
export interface ViewFloat {
    id: number;
    x: number;
    y: number;
    z: number;
    text: string;
    color: string;
    ratio: number;
}

/** 世界特效（剑气弧、回春光环、受击/死亡爆点）。 */
export interface ViewEffect {
    id: number;
    kind: "slash" | "heal" | "hit" | "death";
    x: number;
    y: number;
    z: number;
    color: string;
    ratio: number;
    heading: number;
}

/** 日志条目。 */
export interface ViewLog {
    id: number;
    text: string;
    color: string;
}

/** 背包物品条目。 */
export interface HudInventoryItem {
    itemId: string;
    name: string;
    count: number;
    type: ItemType;
    desc: string;
    color: string;
    canEquip: boolean;
    canUse: boolean;
}

/** 装备槽位条目。 */
export interface HudEquipmentSlot {
    slot: "weapon" | "armor";
    slotName: string;
    itemId: string | null;
    itemName: string;
    desc: string;
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    time: number;
    camera: CameraPose;
    self: SelfHud;
    target: HudTarget | null;
    quest: HudQuestTracker | null;
    skills: HudSkill[];
    equipment: HudEquipmentSlot[];
    inventory: HudInventoryItem[];
    dialogue: HudDialogue | null;
    npcPrompt: HudNpcPrompt | null;
    players: ViewPlayer[];
    monsters: ViewMonster[];
    drops: ViewDrop[];
    npcs: ViewNpc[];
    floats: ViewFloat[];
    effects: ViewEffect[];
    log: ViewLog[];
    ui: {
        inventoryOpen: boolean;
        connected: boolean;
        netMode: boolean;
        playerCount: number;
    };
}

/** 客户端传入的纯 UI 状态（开哪个面板、网络状态）。 */
export interface PresentUiState {
    dialogueNpcId: string | null;
    inventoryOpen: boolean;
    connected: boolean;
    netMode: boolean;
}

/** frame 的附加选项。 */
export interface FrameOptions {
    aspect: number;
    ui: PresentUiState;
}

/** 表现层内部维护的飘字（带寿命）。 */
interface LiveFloat {
    id: number;
    x: number;
    y: number;
    z: number;
    text: string;
    color: string;
    life: number;
    maxLife: number;
}

/** 表现层内部维护的特效（带寿命）。 */
interface LiveEffect {
    id: number;
    kind: ViewEffect["kind"];
    x: number;
    y: number;
    z: number;
    color: string;
    heading: number;
    life: number;
    maxLife: number;
}

/** 表现层内部维护的日志（带寿命）。 */
interface LiveLog {
    id: number;
    text: string;
    color: string;
    life: number;
}

/** 线性插值。 */
function lerp(from: number, to: number, t: number): number {
    return from + (to - from) * t;
}

function clamp01(value: number): number {
    if (value < 0) return 0;
    if (value > 1) return 1;
    return value;
}

/**
 * 表现层：纯计算，每个客户端一份。
 * 事件消费成飘字/特效/日志，帧循环把快照插值成 ViewModel。
 */
export class Presenter {
    private readonly content: Content;
    /** 表现时钟（秒），只驱动飘字/特效/日志寿命与掉落物漂浮，不影响规则。 */
    private clock = 0;
    private nextId = 1;
    private floats: LiveFloat[] = [];
    private effects: LiveEffect[] = [];
    private logs: LiveLog[] = [];

    constructor(content: Content) {
        this.content = content;
    }

    /** 消费内核事件：转成飘字、特效与日志。 */
    consume(events: GameEvent[]): void {
        for (const event of events) {
            switch (event.type) {
                case "damage":
                    this.addFloat(
                        event.x + ((event.amount % 5) - 2) * 0.12,
                        1.9,
                        event.z,
                        `-${event.amount}`,
                        event.target === "monster" ? "#ffd166" : "#ff7b72"
                    );
                    break;
                case "heal":
                    this.addFloat(event.x, 2.1, event.z, `+${event.amount}`, "#8ff0a8");
                    break;
                case "loot": {
                    const item = getItemDef(this.content, event.itemId);
                    this.addLog(`获得 ${item.name} ×${event.count}`, item.color);
                    break;
                }
                case "attack":
                    this.addEffect("slash", event.x, 1.0, event.z, 0.18, "#e8eefc", event.heading);
                    break;
                case "skillCast": {
                    const skill = getSkillDef(this.content, event.skillId);
                    if (skill.kind === "heal") {
                        this.addEffect("heal", event.x, 0.15, event.z, 0.65, skill.color, 0);
                    } else {
                        this.addEffect("slash", event.x, 1.0, event.z, 0.42, skill.color, event.heading);
                    }
                    break;
                }
                case "monsterDied": {
                    const def = getMonsterDef(this.content, event.monsterTypeId);
                    this.addEffect("death", event.x, 0.9, event.z, 0.55, def.color, 0);
                    this.addLog(`击败 ${def.name}`, "#ffe08a");
                    break;
                }
                case "questAccepted": {
                    const quest = getQuestDef(this.content, event.questId);
                    this.addLog(`接取任务：${quest.title}`, "#ffe08a");
                    break;
                }
                case "questReady": {
                    const quest = getQuestDef(this.content, event.questId);
                    this.addLog(`任务可交付：${quest.title}`, "#ffd166");
                    break;
                }
                case "questCompleted": {
                    const quest = getQuestDef(this.content, event.questId);
                    this.addLog(`完成任务：${quest.title}（修为 +${event.exp}）`, "#8ff0a8");
                    break;
                }
                case "levelUp":
                    this.addLog(`境界突破：${event.realmName}`, "#ffd166");
                    this.addEffect("heal", event.x, 0.3, event.z, 0.85, "#ffd166", 0);
                    this.addFloat(event.x, 2.3, event.z, "突破！", "#ffd166");
                    break;
                case "playerDied":
                    this.addLog("你已陨落，三息后在营地重聚", "#ff7b72");
                    this.addEffect("death", event.x, 0.9, event.z, 0.6, "#ff7b72", 0);
                    break;
                case "playerRespawned":
                    this.addLog("魂归营地，重新出发", "#8ff0a8");
                    break;
                case "notice":
                    this.addLog(event.text, "#ffb86b");
                    break;
            }
        }
    }

    /** 推进表现动画（飘字/特效/日志寿命）。由 client 每帧调用。 */
    update(dt: number): void {
        this.clock += dt;

        for (let i = this.floats.length - 1; i >= 0; i -= 1) {
            this.floats[i].life -= dt;
            if (this.floats[i].life <= 0) this.floats.splice(i, 1);
        }
        for (let i = this.effects.length - 1; i >= 0; i -= 1) {
            this.effects[i].life -= dt;
            if (this.effects[i].life <= 0) this.effects.splice(i, 1);
        }
        for (let i = this.logs.length - 1; i >= 0; i -= 1) {
            this.logs[i].life -= dt;
            if (this.logs[i].life <= 0) this.logs.splice(i, 1);
        }
    }

    /**
     * 生成视图数据。
     * @param cur   最新快照
     * @param prev  上一快照
     * @param alpha 当前帧在 prev→cur 之间的位置（0..1）
     * @param opts  aspect + 客户端 UI 状态
     */
    frame(cur: Snapshot, prev: Snapshot, alpha: number, opts: FrameOptions): ViewModel {
        const selfSnapshot = cur.self;
        const selfX = this.interpSelfCoord(prev.self.x, selfSnapshot.x, alpha);
        const selfZ = this.interpSelfCoord(prev.self.z, selfSnapshot.z, alpha);
        const selfPos = { x: selfX, z: selfZ };

        const height = cameraHeightFor(opts.aspect);
        const camera = cameraPose({ x: selfX, y: 0.9, z: selfZ }, height);

        const prevPlayers = new Map(prev.players.map((player) => [player.id, player]));
        const players: ViewPlayer[] = cur.players.map((player) => {
            const before = prevPlayers.get(player.id);
            let x = player.x;
            let z = player.z;
            if (player.id === selfSnapshot.id) {
                x = selfX;
                z = selfZ;
            } else if (before) {
                const jumped = Math.hypot(player.x - before.x, player.z - before.z) > 8;
                x = jumped ? player.x : lerp(before.x, player.x, alpha);
                z = jumped ? player.z : lerp(before.z, player.z, alpha);
            }
            return {
                id: player.id,
                name: player.name,
                x,
                y: 0,
                z,
                heading: player.heading,
                hp: player.hp,
                maxHp: player.maxHp,
                ratio: player.maxHp > 0 ? clamp01(player.hp / player.maxHp) : 0,
                realmIndex: player.realmIndex,
                alive: player.alive,
                isSelf: player.id === selfSnapshot.id,
            };
        });

        const prevMonsters = new Map(prev.monsters.map((monster) => [monster.id, monster]));
        const monsters: ViewMonster[] = cur.monsters.map((monster) => {
            const def = getMonsterDef(this.content, monster.typeId);
            const before = prevMonsters.get(monster.id);
            let x = monster.x;
            let z = monster.z;
            if (before) {
                const jumped = Math.hypot(monster.x - before.x, monster.z - before.z) > 8;
                x = jumped ? monster.x : lerp(before.x, monster.x, alpha);
                z = jumped ? monster.z : lerp(before.z, monster.z, alpha);
            }
            return {
                id: monster.id,
                typeId: monster.typeId,
                name: def.name,
                x,
                y: 0,
                z,
                hp: monster.hp,
                maxHp: monster.maxHp,
                ratio: monster.maxHp > 0 ? clamp01(monster.hp / monster.maxHp) : 0,
                alive: monster.alive,
                color: def.color,
                radius: def.radius,
                isTarget: monster.id === selfSnapshot.targetId,
            };
        });

        const drops: ViewDrop[] = cur.drops.map((drop) => {
            const def = getItemDef(this.content, drop.itemId);
            return {
                id: drop.id,
                itemId: drop.itemId,
                name: def.name,
                color: def.color,
                x: drop.x,
                y: 0.55 + Math.sin(this.clock * 3 + drop.id) * 0.12,
                z: drop.z,
            };
        });

        const npcs: ViewNpc[] = this.content.zone.npcs.map((npc) => ({
            id: npc.id,
            name: npc.name,
            title: npc.title,
            color: npc.color,
            x: npc.x,
            z: npc.z,
        }));

        const targetMonster = selfSnapshot.targetId === null
            ? null
            : cur.monsters.find((monster) => monster.id === selfSnapshot.targetId && monster.alive) ?? null;
        let target: HudTarget | null = null;
        if (targetMonster) {
            const def = getMonsterDef(this.content, targetMonster.typeId);
            target = {
                id: targetMonster.id,
                name: def.name,
                hp: targetMonster.hp,
                maxHp: targetMonster.maxHp,
                ratio: targetMonster.maxHp > 0 ? clamp01(targetMonster.hp / targetMonster.maxHp) : 0,
            };
        }

        const quest = this.buildQuestTracker(selfSnapshot);
        const skills = this.buildSkills(selfSnapshot);
        const inventory = this.buildInventory(selfSnapshot);
        const equipment = this.buildEquipment(selfSnapshot);
        const dialogue = this.buildDialogue(selfSnapshot, opts.ui.dialogueNpcId);
        const npcPrompt = dialogue === null ? this.buildNpcPrompt(selfPos) : null;

        const realm = getRealmDef(this.content, selfSnapshot.realmIndex);
        const expRatio = selfSnapshot.expToNext > 0 ? clamp01(selfSnapshot.exp / selfSnapshot.expToNext) : 1;
        const hpRatio = selfSnapshot.maxHp > 0 ? clamp01(selfSnapshot.hp / selfSnapshot.maxHp) : 0;

        return {
            time: cur.time,
            camera,
            self: {
                id: selfSnapshot.id,
                name: selfSnapshot.name,
                realmIndex: selfSnapshot.realmIndex,
                realmName: realm.name,
                atk: selfSnapshot.atk,
                hp: selfSnapshot.hp,
                maxHp: selfSnapshot.maxHp,
                hpRatio,
                exp: selfSnapshot.exp,
                expToNext: selfSnapshot.expToNext,
                expRatio,
                alive: selfSnapshot.alive,
                respawnIn: selfSnapshot.respawnIn,
                completedQuests: selfSnapshot.quests.completed.length,
                totalQuests: this.content.quests.quests.length,
            },
            target,
            quest,
            skills,
            equipment,
            inventory,
            dialogue,
            npcPrompt,
            players,
            monsters,
            drops,
            npcs,
            floats: this.floats.map((entry) => ({
                id: entry.id,
                x: entry.x,
                y: entry.y + (1 - entry.life / entry.maxLife) * 0.55,
                z: entry.z,
                text: entry.text,
                color: entry.color,
                ratio: clamp01(entry.life / entry.maxLife),
            })),
            effects: this.effects.map((entry) => ({
                id: entry.id,
                kind: entry.kind,
                x: entry.x,
                y: entry.y,
                z: entry.z,
                color: entry.color,
                ratio: clamp01(entry.life / entry.maxLife),
                heading: entry.heading,
            })),
            log: this.logs.map((entry) => ({ id: entry.id, text: entry.text, color: entry.color })),
            ui: {
                inventoryOpen: opts.ui.inventoryOpen,
                connected: opts.ui.connected,
                netMode: opts.ui.netMode,
                playerCount: cur.players.length,
            },
        };
    }

    /** 玩家自身位移插值；跨地图复活（位移 > 8）时直接吸附到新位置。 */
    private interpSelfCoord(from: number, to: number, alpha: number): number {
        return Math.abs(to - from) > 8 ? to : lerp(from, to, alpha);
    }

    /** 任务追踪：当前进行中任务的目标进度与提示。 */
    private buildQuestTracker(self: Snapshot["self"]): HudQuestTracker | null {
        const active = self.quests.active;
        if (active === null) return null;
        const quest = getQuestDef(this.content, active.questId);
        const objectives = this.objectivesFor(quest, active.killProgress, self.inventory);
        const ready = objectives.every((objective) => objective.done);
        const giver = getNpcDef(this.content, quest.giverNpcId);
        return {
            questId: quest.id,
            title: quest.title,
            summary: quest.summary,
            objectives,
            ready,
            hint: ready ? `目标已达成，回 ${giver.name} 处交付` : "继续历练，目标进度见上",
        };
    }

    /** 技能按钮：冷却剩余与是否可用。 */
    private buildSkills(self: Snapshot["self"]): HudSkill[] {
        return this.content.skills.skills.map((skill: SkillDef) => {
            const remaining = self.cooldowns[skill.id] ?? 0;
            return {
                id: skill.id,
                name: skill.name,
                key: skill.key,
                desc: skill.desc,
                color: skill.color,
                cooldown: skill.cooldown,
                remaining,
                ready: remaining <= 0 && self.alive,
            };
        });
    }

    /** 背包面板条目。 */
    private buildInventory(self: Snapshot["self"]): HudInventoryItem[] {
        return self.inventory.map((stack) => {
            const def = getItemDef(this.content, stack.itemId);
            return {
                itemId: def.id,
                name: def.name,
                count: stack.count,
                type: def.type,
                desc: def.desc,
                color: def.color,
                canEquip: def.type === "weapon" || def.type === "armor",
                canUse: def.type === "consumable" && self.alive,
            };
        });
    }

    /** 装备槽位条目。 */
    private buildEquipment(self: Snapshot["self"]): HudEquipmentSlot[] {
        const slotNames: Record<"weapon" | "armor", string> = { weapon: "兵器", armor: "护甲" };
        return (["weapon", "armor"] as const).map((slot) => {
            const itemId = self.equipment[slot];
            if (itemId === null) {
                return { slot, slotName: slotNames[slot], itemId: null, itemName: "未装备", desc: "点击背包中的装备穿戴" };
            }
            const def = getItemDef(this.content, itemId);
            return { slot, slotName: slotNames[slot], itemId, itemName: def.name, desc: def.desc };
        });
    }

    /** 靠近 NPC 的交互提示。 */
    private buildNpcPrompt(selfPos: { x: number; z: number }): HudNpcPrompt | null {
        let best = null as { id: string; name: string; x: number; z: number } | null;
        let bestDistance = INTERACT_RANGE;
        for (const npc of this.content.zone.npcs) {
            const distance = Math.hypot(selfPos.x - npc.x, selfPos.z - npc.z);
            if (distance <= bestDistance) {
                best = npc;
                bestDistance = distance;
            }
        }
        if (!best) return null;
        return { id: best.id, name: best.name, text: `按 F 与 ${best.name} 交谈` };
    }

    /** 对话面板：根据当前任务状态决定展示接取、交付还是闲聊。 */
    private buildDialogue(self: Snapshot["self"], npcId: string | null): HudDialogue | null {
        if (npcId === null) return null;
        const npc = this.content.zone.npcs.find((entry) => entry.id === npcId);
        if (!npc) return null;

        const active = self.quests.active;
        const activeQuest = active === null ? null : getQuestDef(this.content, active.questId);

        if (activeQuest !== null && activeQuest.giverNpcId === npc.id && active !== null) {
            const objectives = this.objectivesFor(activeQuest, active.killProgress, self.inventory);
            const complete = objectives.every((objective) => objective.done);
            return {
                npcId: npc.id,
                npcName: npc.name,
                npcTitle: npc.title,
                color: npc.color,
                text: complete ? activeQuest.finishText : activeQuest.progressText,
                questId: activeQuest.id,
                questTitle: activeQuest.title,
                objectives,
                rewardText: this.formatRewards(activeQuest.rewards),
                canAccept: false,
                canTurnIn: complete,
            };
        }

        if (activeQuest === null) {
            const available = this.availableQuestForNpc(npc.id, self.quests.completed);
            if (available) {
                const objectives = this.objectivesFor(available, null, self.inventory);
                return {
                    npcId: npc.id,
                    npcName: npc.name,
                    npcTitle: npc.title,
                    color: npc.color,
                    text: available.acceptText,
                    questId: available.id,
                    questTitle: available.title,
                    objectives,
                    rewardText: this.formatRewards(available.rewards),
                    canAccept: true,
                    canTurnIn: false,
                };
            }
        }

        const allDone = self.quests.completed.length >= this.content.quests.quests.length;
        const text = activeQuest !== null ? "先将手头的任务完成吧，道友。" : allDone ? "青石谷暂时安宁，多谢道友。" : "大道漫漫，且去历练。";
        return {
            npcId: npc.id,
            npcName: npc.name,
            npcTitle: npc.title,
            color: npc.color,
            text,
            questId: null,
            questTitle: "",
            objectives: [],
            rewardText: "",
            canAccept: false,
            canTurnIn: false,
        };
    }

    /** 某 NPC 当前可接取的任务（按 quests.json 顺序）。 */
    private availableQuestForNpc(npcId: string, completed: string[]): QuestDef | null {
        for (const quest of this.content.quests.quests) {
            if (quest.giverNpcId !== npcId) continue;
            if (completed.includes(quest.id)) continue;
            if (quest.prerequisite !== null && !completed.includes(quest.prerequisite)) continue;
            return quest;
        }
        return null;
    }

    /** 把任务目标换算成 HUD 文本与进度（收集类从背包数量实时取）。 */
    private objectivesFor(
        quest: QuestDef,
        killProgress: number[] | null,
        inventory: { itemId: string; count: number }[]
    ): HudObjective[] {
        return quest.objectives.map((objective: ObjectiveDef, index: number) => {
            if (objective.type === "kill") {
                const def = getMonsterDef(this.content, objective.monsterId);
                const raw = killProgress === null ? 0 : killProgress[index] ?? 0;
                const current = Math.min(raw, objective.count);
                return {
                    text: `斩杀 ${def.name} ${current}/${objective.count}`,
                    current,
                    count: objective.count,
                    done: current >= objective.count,
                };
            }
            const def = getItemDef(this.content, objective.itemId);
            const owned = inventory
                .filter((stack) => stack.itemId === objective.itemId)
                .reduce((sum, stack) => sum + stack.count, 0);
            const current = Math.min(owned, objective.count);
            return {
                text: `收集 ${def.name} ${current}/${objective.count}`,
                current,
                count: objective.count,
                done: current >= objective.count,
            };
        });
    }

    /** 奖励预览文本：修为 + 物品名。 */
    private formatRewards(reward: RewardDef): string {
        const parts: string[] = [];
        if (reward.exp > 0) parts.push(`修为 +${reward.exp}`);
        for (const entry of reward.items) {
            parts.push(`${getItemDef(this.content, entry.itemId).name} ×${entry.count}`);
        }
        return parts.length > 0 ? parts.join(" · ") : "无";
    }

    /** 新增一条飘字；超过容量丢最旧的。 */
    private addFloat(x: number, y: number, z: number, text: string, color: string): void {
        if (this.floats.length >= MAX_FLOATS) this.floats.shift();
        this.floats.push({ id: this.nextId++, x, y, z, text, color, life: 0.9, maxLife: 0.9 });
    }

    /** 新增一个特效；超过容量丢最旧的。 */
    private addEffect(
        kind: ViewEffect["kind"],
        x: number,
        y: number,
        z: number,
        life: number,
        color: string,
        heading: number
    ): void {
        if (this.effects.length >= MAX_EFFECTS) this.effects.shift();
        this.effects.push({ id: this.nextId++, kind, x, y, z, color, heading, life, maxLife: life });
    }

    /** 新增一条日志；最多保留 MAX_LOGS 条。 */
    private addLog(text: string, color: string): void {
        this.logs.push({ id: this.nextId++, text, color, life: 9 });
        while (this.logs.length > MAX_LOGS) this.logs.shift();
    }
}
