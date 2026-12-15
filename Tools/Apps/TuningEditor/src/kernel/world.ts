/**
 * kernel · 可调字段表与编辑世界
 *
 * 定位：编辑器自己的"玩法数据"——哪些字段可调、取值范围、当前值、选中状态。
 *       与游戏内核同构：纯数据 + 纯函数、可 JSON 往返、不碰 three / DOM / 随机 / 时钟。
 *
 * 字段表从**游戏内核的 Tuning 结构**生成（`@game-kernel/config`），
 * 所以游戏加字段时这里只补一行区间描述，不必重抄数值。
 */
import { currentTuning, type Tuning } from "@game-kernel/config";

/** 一个可调字段。 */
export interface FieldDef {
    /** 唯一 id，同时是写回 JSON 的路径（如 `skills[0].cd`）。 */
    id: string;
    label: string;
    /** 分组：决定在场景里的区块。 */
    group: string;
    min: number;
    max: number;
    step: number;
    /** 单位后缀，显示用。 */
    unit?: string;
}

/** 字段在 3D 场景里的位置（由 present 布局，内核只存顺序）。 */
export interface FieldState {
    def: FieldDef;
    value: number;
}

/** 编辑世界。 */
export interface World {
    fields: FieldState[];
    /** 当前选中的字段 id。 */
    selected: string | null;
    /** 是否改过（用于提示"未保存"）。 */
    dirty: boolean;
    /** 表现时钟：只驱动选中脉冲与漂浮，不参与编辑逻辑。 */
    time: number;
    ticks: number;
}

/** 外部意图：选中 / 调值 / 重置 / 标记已保存。 */
export type Intent =
    | { type: "select"; id: string | null }
    | { type: "adjust"; id: string; delta: number }
    | { type: "set"; id: string; value: number }
    | { type: "reset" }
    | { type: "markSaved" };

/**
 * 字段表：与游戏的 Tuning 结构一一对应。
 * 每一行的区间是"人在编辑器里愿意拖的范围"，不是内核的合法范围（内核不做上下限校验）。
 */
const FIELD_DEFS: FieldDef[] = [
    // 境界 ×3
    ...["练气", "筑基", "金丹"].flatMap((name, i) => [
        { id: `realms[${i}].hp`, label: `${name} · 气血`, group: "境界", min: 100, max: 1200, step: 10 },
        { id: `realms[${i}].atk`, label: `${name} · 攻击`, group: "境界", min: 5, max: 120, step: 1 },
    ]),
    // 技能 ×3
    ...["斩", "御剑", "爆发"].flatMap((name, i) => [
        { id: `skills[${i}].cd`, label: `${name} · 冷却`, group: "技能", min: 1, max: 20, step: 0.5, unit: "s" },
        { id: `skills[${i}].multiplier`, label: `${name} · 倍率`, group: "技能", min: 1, max: 20, step: 0.5, unit: "×" },
        { id: `skills[${i}].reach`, label: `${name} · 距离`, group: "技能", min: 1, max: 8, step: 0.2 },
    ]),
    // Boss 本体
    { id: "boss.hp", label: "Boss · 血量", group: "Boss", min: 1000, max: 12000, step: 500 },
    { id: "boss.recover", label: "Boss · 硬直", group: "Boss", min: 0.2, max: 3, step: 0.1, unit: "s" },
    // Boss 冲撞
    { id: "bossSkill[0].cd", label: "冲撞 · 冷却", group: "冲撞", min: 2, max: 20, step: 0.5, unit: "s" },
    { id: "bossSkill[0].warmup", label: "冲撞 · 预警", group: "冲撞", min: 0.3, max: 3, step: 0.1, unit: "s" },
    { id: "bossSkill[0].damage", label: "冲撞 · 伤害", group: "冲撞", min: 10, max: 250, step: 5 },
    { id: "bossSkill[0].length", label: "冲撞 · 距离", group: "冲撞", min: 3, max: 14, step: 0.5 },
    { id: "bossSkill[0].knockback", label: "冲撞 · 击退", group: "冲撞", min: 0, max: 6, step: 0.2 },
];

/** 按 id 路径从 Tuning 里读值（只支持 `a.b` 与 `a[0].b` 这两种写法）。 */
export function readPath(tuning: Tuning, id: string): number {
    const segments = id.split(".");
    let cursor: unknown = tuning;

    for (const segment of segments) {
        const match = segment.match(/^(\w+)(?:\[(\d+)\])?$/);
        if (!match) return 0;
        const [, key, index] = match;
        cursor = (cursor as Record<string, unknown> | undefined)?.[key];
        if (index !== undefined) cursor = (cursor as unknown[] | undefined)?.[Number(index)];
        if (cursor === undefined) return 0;
    }

    return typeof cursor === "number" ? cursor : 0;
}

/** 按 id 路径把值写回 Tuning（缺失的容器就地创建）。 */
export function writePath(tuning: Tuning, id: string, value: number): void {
    const segments = id.split(".");
    let cursor: Record<string, unknown> = tuning as Record<string, unknown>;

    for (let i = 0; i < segments.length; i += 1) {
        const match = segments[i].match(/^(\w+)(?:\[(\d+)\])?$/);
        if (!match) return;
        const [, key, index] = match;
        const last = i === segments.length - 1;

        if (index !== undefined) {
            const list = (cursor[key] ??= []) as Array<Record<string, unknown>>;
            const position = Number(index);
            if (last) {
                list[position] = value as unknown as Record<string, unknown>;
                return;
            }
            list[position] ??= {};
            cursor = list[position];
            continue;
        }

        if (last) {
            cursor[key] = value;
            return;
        }
        cursor[key] ??= {};
        cursor = cursor[key] as Record<string, unknown>;
    }
}

/** 从游戏内核的当前默认值构造编辑世界。 */
export function createWorld(): World {
    const tuning = currentTuning();

    return {
        fields: FIELD_DEFS.map((def) => ({ def, value: readPath(tuning, def.id) })),
        selected: null,
        dirty: false,
        time: 0,
        ticks: 0,
    };
}

/** 把世界里的当前值导出成一份可写盘的 Tuning。 */
export function toTuning(world: World): Tuning {
    const tuning: Tuning = {};
    for (const field of world.fields) writePath(tuning, field.def.id, field.value);
    return tuning;
}

/** 把一份已存在的 Tuning 灌进世界（读文件时用），字段表不变。 */
export function loadTuning(world: World, tuning: Tuning): void {
    for (const field of world.fields) {
        const value = readPath(tuning, field.def.id);
        if (Number.isFinite(value) && value !== 0) field.value = value;
    }
    world.dirty = false;
}
