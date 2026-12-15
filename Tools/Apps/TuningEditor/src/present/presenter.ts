/**
 * present · 表现层
 *
 * 定位：把编辑世界加工成渲染层能直接用的视图数据——字段按分组排好、每行的数值条占比、
 *       选中/悬停态、顶部读数。纯数据变换，不引 three、不碰 DOM。
 *
 * 与游戏工程同构：那边 present 输出的是"3D 物体的位置 + 相机姿态"，
 * 这边输出的是"DOM 行与数值条宽度"——**同一层，只是渲染目标从场景换成了界面**。
 */
import type { FieldState } from "../kernel/index.ts";

/** 数值条上的一行。 */
export interface RowView {
    id: string;
    label: string;
    /** 当前值的显示文本（带单位）。 */
    text: string;
    /** 数值在区间里的占比 0..1，渲染层用它设条宽。 */
    ratio: number;
    selected: boolean;
    hovered: boolean;
}

/** 一个分组（境界 / 技能 / Boss / 冲撞）。 */
export interface GroupView {
    name: string;
    rows: RowView[];
}

/** 顶部读数。 */
export interface HudData {
    selectedLabel: string;
    selectedValue: string;
    selectedRange: string;
    dirty: boolean;
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    groups: GroupView[];
    hud: HudData;
}

/** frame 的输入：只有悬停/选中这类交互态，不需要相机与投影。 */
export interface FrameOptions {
    /** 指针悬停的字段 id。 */
    hovered: string | null;
}

/** 数值占比 0..1。 */
function ratioOf(field: FieldState): number {
    const { min, max } = field.def;
    return Math.min(Math.max((field.value - min) / Math.max(max - min, 1e-6), 0), 1);
}

/** 数值显示：整数不带小数点，小数最多两位。 */
function formatValue(field: FieldState): string {
    const { def, value } = field;
    const text = Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
    return `${text}${def.unit ?? ""}`;
}

export class Presenter {
    /**
     * 生成视图数据。
     * @param cur 编辑世界快照
     * @param opts 悬停字段
     */
    frame(
        cur: { fields: FieldState[]; selected: string | null; dirty: boolean },
        opts: FrameOptions
    ): ViewModel {
        // 按分组聚合，保持字段表里的原始顺序（不重排，避免每次刷新行位置乱跳）。
        const groups: GroupView[] = [];
        const index = new Map<string, GroupView>();

        for (const field of cur.fields) {
            const name = field.def.group;
            let group = index.get(name);
            if (!group) {
                group = { name, rows: [] };
                index.set(name, group);
                groups.push(group);
            }

            group.rows.push({
                id: field.def.id,
                label: field.def.label,
                text: formatValue(field),
                ratio: ratioOf(field),
                selected: cur.selected === field.def.id,
                hovered: opts.hovered === field.def.id,
            });
        }

        const selectedField = cur.fields.find((field) => field.def.id === cur.selected);

        return {
            groups,
            hud: {
                selectedLabel: selectedField?.def.label ?? "（未选中）",
                selectedValue: selectedField ? formatValue(selectedField) : "—",
                selectedRange: selectedField
                    ? `${selectedField.def.min} ~ ${selectedField.def.max}（步进 ${selectedField.def.step}）`
                    : "点一行选中，按住左右或上下拖动调值",
                dirty: cur.dirty,
            },
        };
    }
}
