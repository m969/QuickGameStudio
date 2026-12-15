/**
 * present · 表现层
 *
 * 定位：把内核快照加工成渲染层能直接画的东西——
 *       世界坐标 → 屏幕像素的正交投影、飘字寿命、HUD 的文案与比例。
 *
 * 三条纪律（TEMPLATE-SPEC §3）：不引渲染库、不碰 DOM、不用随机源。
 * 属性加成/任务状态这类"要算"的东西在这里算成显示值，render 只负责画。
 */
import { BAG_SLOTS, EQUIP_SLOT_LABELS, QUESTS, REALMS, itemDef } from "../kernel/index.ts";
import type {
    EquipSlot,
    GameEvent,
    ItemStack,
    QuestDef,
    QuestStatus,
    Snapshot,
    StatsBreakdown,
} from "../kernel/index.ts";
import { baseStats } from "../kernel/index.ts";
import { goalCount, goalText } from "../kernel/index.ts";

/** 视口里能看到多少世界单位（短边）。数值越小越"近"。 */
const VIEW_SPAN = 24;

/** 飘字最长寿命（秒）与同时存在上限。 */
const FLOATER_LIFE = 0.9;
const MAX_FLOATERS = 40;

/** 世界 → 屏幕的投影参数。渲染层只需按 屏幕 = 中心 + 世界坐标 × scale 画。 */
export interface Projection {
    scale: number;
    /** 玩家在屏幕上的位置（相机跟着玩家）。 */
    centerX: number;
    centerY: number;
}

/** 画布上的一个圆（玩家/敌人/掉落物共用形状）。 */
export interface BallView {
    x: number;
    y: number;
    radius: number;
    /** 0..1，敌人血条用它。 */
    hpRatio: number;
    /** 受击高亮剩余比例（0 = 不亮）。 */
    hurt: number;
    label: string;
    /** 敌人种类（渲染层配色用）；玩家与掉落物为空。 */
    variant?: "ghost" | "demon";
}

/** 一条飘字。 */
export interface FloaterView {
    x: number;
    y: number;
    text: string;
    /** 0..1，剩余寿命比例。 */
    life: number;
    kind: "damage" | "crit" | "hurt" | "item" | "note";
}

/** 背包一格。 */
export interface BagCellView {
    index: number;
    empty: boolean;
    name: string;
    count: number;
    kind: string;
    /** 可用（丹药/装备）：不可用的材料在界面上灰一点。 */
    usable: boolean;
}

/** 装备槽一格。 */
export interface EquipSlotView {
    slot: EquipSlot;
    label: string;
    empty: boolean;
    name: string;
}

/** 任务一条。 */
export interface QuestView {
    id: string;
    title: string;
    desc: string;
    goal: string;
    status: QuestStatus;
    progress: number;
    count: number;
    canClaim: boolean;
    reward: string;
}

/** 属性面板一行（三列：基础 / 装备 / 最终）。 */
export interface StatRowView {
    /** 属性 key（maxHp / atk / def / cultSpeed），界面按它找节点。 */
    key: string;
    label: string;
    base: string;
    bonus: string;
    final: string;
}

/** HUD 数据。 */
export interface HudData {
    realmName: string;
    realmIndex: number;
    cultivation: number;
    /** 到下一境还差多少；已到顶为 null。 */
    need: number | null;
    cultivationRatio: number;
    hp: number;
    maxHp: number;
    hpRatio: number;
    meditating: boolean;
    bagFull: boolean;
    canBreakthrough: boolean;
    stats: StatRowView[];
    bag: BagCellView[];
    equip: EquipSlotView[];
    quests: QuestView[];
    log: string[];
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    projection: Projection;
    width: number;
    height: number;
    player: BallView & { heading: number; meditating: boolean; realmIndex: number };
    enemies: BallView[];
    drops: BallView[];
    floaters: FloaterView[];
    hud: HudData;
    /** 地图半径（世界单位），渲染层据此画边界与网格。 */
    mapHalf: number;
}

/** 内部飘字记录：存世界坐标，投影每帧算，相机移动时不会"粘在屏幕上"。 */
interface Floater {
    x: number;
    z: number;
    text: string;
    life: number;
    kind: FloaterView["kind"];
    /** 向上飘的初速度（像素/秒），避免所有字叠在一起。 */
    rise: number;
}

export class Presenter {
    private readonly floaters: Floater[] = [];

    /** 消费内核事件：命中/拾取/突破/死亡都变成飘字。 */
    consume(events: GameEvent[]): void {
        for (const event of events) {
            switch (event.type) {
                case "hit":
                    this.push({
                        x: event.x,
                        z: event.z,
                        text: event.target === "player" ? `-${event.amount}` : `${event.amount}`,
                        kind: event.target === "player" ? "hurt" : event.crit ? "crit" : "damage",
                    });
                    break;
                case "pickup":
                    this.push({
                        x: event.x,
                        z: event.z,
                        text: `${itemDef(event.itemId)?.name ?? event.itemId} +${event.count}`,
                        kind: "item",
                    });
                    break;
                case "realmUp":
                    this.push({ x: 0, z: 0, text: `突破 ${REALMS[event.realmIndex].name}`, kind: "note" });
                    break;
                case "death":
                    this.push({ x: event.x, z: event.z, text: "身死道消", kind: "hurt" });
                    break;
                case "bagFull":
                    this.push({ x: event.x, z: event.z, text: "背包已满", kind: "note" });
                    break;
                case "kill":
                    // 击杀本身不飘字：伤害数字已经给了反馈，再叠一层会糊。
                    break;
            }
        }

        // 上限保护：飘字多了按顺序丢掉最旧的。
        while (this.floaters.length > MAX_FLOATERS) this.floaters.shift();
    }

    /** 推进飘字寿命。dt 由 client 传入（渲染帧间隔）。 */
    update(dt: number): void {
        for (const floater of this.floaters) floater.life -= dt;
        while (this.floaters.length > 0 && this.floaters[0].life <= 0) this.floaters.shift();
    }

    /**
     * 生成视图数据。
     * @param cur    当前内核快照
     * @param opts   画布尺寸（像素）
     */
    frame(cur: Snapshot, opts: { width: number; height: number }): ViewModel {
        const projection = projectionFor(opts.width, opts.height, cur.player.x, cur.player.z);
        const radiusPx = (world: number) => world * projection.scale;

        const player: ViewModel["player"] = {
            x: projection.centerX,
            y: projection.centerY,
            radius: radiusPx(0.45),
            hpRatio: ratio(cur.player.hp, cur.stats.maxHp),
            hurt: 0,
            label: "",
            heading: cur.player.heading,
            meditating: cur.player.meditating,
            realmIndex: cur.player.realmIndex,
        };

        const enemies: BallView[] = cur.enemies.map((enemy) => ({
            x: projection.centerX + (enemy.x - cur.player.x) * projection.scale,
            y: projection.centerY + (enemy.z - cur.player.z) * projection.scale,
            radius: radiusPx(enemy.defId === "demon" ? 0.62 : 0.45),
            hpRatio: ratio(enemy.hp, enemy.maxHp),
            hurt: enemy.hurt > 0 ? 1 : 0,
            label: "",
            variant: enemy.defId === "demon" ? "demon" : "ghost",
        }));

        const drops: BallView[] = cur.drops.map((drop) => ({
            x: projection.centerX + (drop.x - cur.player.x) * projection.scale,
            y: projection.centerY + (drop.z - cur.player.z) * projection.scale,
            radius: radiusPx(0.3),
            hpRatio: 1,
            hurt: 0,
            label: itemDef(drop.itemId)?.name ?? drop.itemId,
        }));

        const floaters: FloaterView[] = [];
        for (const floater of this.floaters) {
            if (floater.life <= 0) continue;
            floaters.push({
                x: projection.centerX + (floater.x - cur.player.x) * projection.scale,
                y:
                    projection.centerY +
                    (floater.z - cur.player.z) * projection.scale -
                    (1 - floater.life / FLOATER_LIFE) * floater.rise,
                text: floater.text,
                life: Math.max(0, floater.life / FLOATER_LIFE),
                kind: floater.kind,
            });
        }

        return {
            projection,
            width: opts.width,
            height: opts.height,
            player,
            enemies,
            drops,
            floaters,
            hud: this.hud(cur),
            mapHalf: 32,
        };
    }

    /** HUD 数据：只算显示值，不改世界。 */
    private hud(cur: Snapshot): HudData {
        const realm = REALMS[cur.player.realmIndex];
        const next = REALMS[cur.player.realmIndex + 1] ?? null;
        const need = next ? realm.need : null;

        const breakdown: StatsBreakdown = statsBreakdownOf(cur);

        return {
            realmName: realm.name,
            realmIndex: cur.player.realmIndex,
            cultivation: Math.floor(cur.player.cultivation),
            need: need === null ? null : Math.ceil(need),
            cultivationRatio: need === null ? 1 : ratio(cur.player.cultivation, need),
            hp: Math.ceil(cur.player.hp),
            maxHp: Math.round(cur.stats.maxHp),
            hpRatio: ratio(cur.player.hp, cur.stats.maxHp),
            meditating: cur.player.meditating,
            bagFull: cur.bagFull,
            canBreakthrough: need !== null && cur.player.cultivation >= need,
            stats: statRows(breakdown),
            bag: bagCells(cur.inventory),
            equip: equipSlots(cur.equip),
            quests: questViews(cur),
            log: cur.log.map((entry) => entry.text),
        };
    }

    private push(opts: { x: number; z: number; text: string; kind: FloaterView["kind"] }): void {
        this.floaters.push({
            x: opts.x,
            z: opts.z,
            text: opts.text,
            life: FLOATER_LIFE,
            kind: opts.kind,
            // 每条飘字给一点固定抬升，靠 kind 决定幅度（暴击飘得更高）。
            rise: opts.kind === "crit" ? 34 : 26,
        });
    }
}

/** 相机跟随玩家的正交投影：短边始终看到 VIEW_SPAN 个世界单位。 */
function projectionFor(width: number, height: number, playerX: number, playerZ: number): Projection {
    void playerX;
    void playerZ;
    const scale = Math.max(1, Math.min(width, height) / VIEW_SPAN);
    return { scale, centerX: width / 2, centerY: height / 2 };
}

/** 属性面板的三列：基础 / 装备加成 / 最终。 */
function statRows(breakdown: StatsBreakdown): StatRowView[] {
    const rows: Array<{ label: string; key: keyof typeof breakdown.final; digits: number }> = [
        { label: "气血上限", key: "maxHp", digits: 0 },
        { label: "攻击", key: "atk", digits: 0 },
        { label: "防御", key: "def", digits: 0 },
        { label: "修炼速率", key: "cultSpeed", digits: 1 },
    ];

    return rows.map((row) => {
        const baseValue = breakdown.base[row.key];
        const bonusValue = breakdown.bonus[row.key] ?? 0;
        const finalValue = breakdown.final[row.key];
        return {
            key: row.key,
            label: row.label,
            base: baseValue.toFixed(row.digits),
            bonus: bonusValue === 0 ? "—" : `+${bonusValue.toFixed(row.digits)}`,
            final: finalValue.toFixed(row.digits),
        };
    });
}

/** 背包格子视图：空格也给一个占位，界面靠它画固定格数。 */
function bagCells(inventory: Array<ItemStack | null>): BagCellView[] {
    const cells: BagCellView[] = [];
    for (let i = 0; i < BAG_SLOTS; i += 1) {
        const stack = inventory[i] ?? null;
        if (!stack) {
            cells.push({ index: i, empty: true, name: "", count: 0, kind: "", usable: false });
            continue;
        }
        const def = itemDef(stack.itemId);
        cells.push({
            index: i,
            empty: false,
            name: def?.name ?? stack.itemId,
            count: stack.count,
            kind: def?.kind ?? "material",
            usable: def?.kind === "consume" || def?.kind === "equip",
        });
    }
    return cells;
}

/** 装备槽视图。 */
function equipSlots(equip: Snapshot["equip"]): EquipSlotView[] {
    return (["weapon", "armor", "talisman"] as const).map((slot) => {
        const stack = equip[slot];
        const def = stack ? itemDef(stack.itemId) : undefined;
        return {
            slot,
            label: EQUIP_SLOT_LABELS[slot],
            empty: !stack,
            name: def?.name ?? "",
        };
    });
}

/** 任务视图：状态、进度、奖励文案都在这里算好，render 不做判断。 */
function questViews(cur: Snapshot): QuestView[] {
    return QUESTS.map((quest) => {
        const status = questStatusOf(cur, quest);
        const progress = progressOf(cur, quest);
        return {
            id: quest.id,
            title: quest.title,
            desc: quest.desc,
            goal: goalText(quest),
            status,
            progress: Math.floor(progress),
            count: goalCount(quest.goal),
            canClaim: status === "ready",
            reward: rewardText(quest),
        };
    });
}

/** 奖励文案：修为 + 物品列表。 */
function rewardText(quest: QuestDef): string {
    const parts: string[] = [];
    if (quest.reward.cultivation) parts.push(`修为 ${quest.reward.cultivation}`);
    for (const item of quest.reward.items ?? []) {
        parts.push(`${itemDef(item.itemId)?.name ?? item.itemId} ×${item.count}`);
    }
    return parts.join("，");
}

/**
 * 快照上的任务状态。
 * 内核的 questStatus 需要一个 World；这里按快照重算同样的判断，
 * 避免为了纯展示把 World 传进表现层（表现层不该持有可变世界）。
 */
function questStatusOf(cur: Snapshot, quest: QuestDef): QuestStatus {
    const state = cur.quests[quest.id];
    if (!state) return "locked";
    if (state.claimed) return "done";
    const unlocked = (quest.requires ?? []).every((id) => cur.quests[id]?.claimed === true);
    if (!unlocked) return "locked";
    return progressOf(cur, quest) >= goalCount(quest.goal) ? "ready" : "active";
}

/** 快照上的任务进度（gather 目标按背包重算）。 */
function progressOf(cur: Snapshot, quest: QuestDef): number {
    const state = cur.quests[quest.id];
    if (!state) return 0;

    if (quest.goal.kind === "gather") {
        const wantId = quest.goal.itemId;
        const wantCount = quest.goal.count;
        const total = cur.inventory.reduce(
            (sum, slot) => (slot !== null && slot.itemId === wantId ? sum + slot.count : sum),
            0
        );
        return Math.min(total, wantCount);
    }
    if (quest.goal.kind === "realm") {
        return cur.player.realmIndex >= quest.goal.realmIndex ? 1 : 0;
    }
    return Math.min(state.progress, quest.goal.count);
}

/** 属性拆解：快照里没有 world，用同一套规则从境界 + 装备重算。 */
function statsBreakdownOf(cur: Snapshot): StatsBreakdown {
    const base = baseStats(cur.player.realmIndex);
    const bonus: Partial<Record<keyof typeof base, number>> = {};

    for (const stack of Object.values(cur.equip)) {
        if (!stack) continue;
        const def = itemDef(stack.itemId);
        if (!def?.bonus) continue;
        for (const [key, value] of Object.entries(def.bonus) as Array<[keyof typeof base, number]>) {
            bonus[key] = (bonus[key] ?? 0) + value;
        }
    }

    return {
        base,
        bonus,
        final: {
            maxHp: base.maxHp + (bonus.maxHp ?? 0),
            atk: base.atk + (bonus.atk ?? 0),
            def: base.def + (bonus.def ?? 0),
            cultSpeed: base.cultSpeed + (bonus.cultSpeed ?? 0),
        },
    };
}

/** 统一的比例计算：分母为 0 时返回 0，并夹在 0..1。 */
function ratio(value: number, total: number): number {
    if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) return 0;
    return Math.max(0, Math.min(1, value / total));
}
