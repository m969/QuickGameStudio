/**
 * present · 表现层
 *
 * 定位：把内核快照加工成渲染层能直接画的视图数据——
 *       当前句的已显示部分、选项（可不可选 + 原因）、数值条、结局、历史。
 *
 * 纪律（TEMPLATE-SPEC §3）：不引渲染库、不碰 DOM、不用随机源、不读时钟。
 */
import { evalCondition, fullText, isChoiceEnabled, requirementText, type Choice } from "../kernel/index.ts";
import type { Snapshot } from "../kernel/index.ts";
import { createWorld, type World } from "../kernel/index.ts";

/** 一个选项的显示数据。 */
export interface ChoiceView {
    index: number;
    text: string;
    enabled: boolean;
    /** 不可选时的原因（如「需 道心 ≥ 7」）。 */
    req: string;
}

/** 一条数值条。 */
export interface VarView {
    name: string;
    label: string;
    value: number;
    min: number;
    max: number;
    /** 0..1：条上的归一化位置。 */
    ratio: number;
    lowLabel: string;
    highLabel: string;
    /** 是双轴刻度（有 low/high 语义）还是纯数值。 */
    axis: boolean;
}

/** 一条历史。 */
export interface HistoryView {
    speaker: string;
    text: string;
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    title: string;
    chapterTitle: string;
    /** 章节 id（ch1/ch2/ch3）：render 据此选背景图。 */
    chapterId: string;
    speaker: string;
    /** 已显示出来的那部分文本（打字机）。 */
    text: string;
    /** 整句是否显示完。 */
    complete: boolean;
    /** 可以继续（有 next 且已显示完）。 */
    canAdvance: boolean;
    choices: ChoiceView[];
    ending: { title: string; text: string } | null;
    vars: VarView[];
    history: HistoryView[];
    /** 已走到的节点 id（调界面状态用）。 */
    nodeId: string;
}

/**
 * 表现层用"一份轻量的世界"来复用内核的条件求值（选项是否可选、要求文案），
 * 这样选项逻辑只有 kernel 一处实现，present 不重新写一遍。
 */
export class Presenter {
    /**
     * 生成视图数据。
     * @param cur 内核快照
     * @param world 内核世界（只读它求条件；present 不改它）
     */
    frame(cur: Snapshot, world: World): ViewModel {
        const story = world.story;
        if (!story) {
            return {
                title: "",
                chapterTitle: "",
                chapterId: "",
                speaker: "",
                text: "",
                complete: true,
                canAdvance: false,
                choices: [],
                ending: null,
                vars: [],
                history: [],
                nodeId: "",
            };
        }

        const node = story.nodes[cur.nodeId];
        const chapterTitle = story.chapters.find((chapter) => chapter.id === node?.chapter)?.title ?? "";
        const chapterId = node?.chapter ?? "";
        const full = fullText(world);
        const text = full.slice(0, Math.floor(cur.revealed));
        const complete = Math.floor(cur.revealed) >= full.length;

        const choices: ChoiceView[] = (node?.choices ?? []).map((choice, index) => ({
            index,
            text: choice.text,
            enabled: isChoiceEnabled(world, choice),
            req: isChoiceEnabled(world, choice) ? "" : requirementText(world, choice),
        }));

        const ending = node?.ending
            ? { title: node.endingTitle ?? "结局", text: full }
            : null;

        return {
            title: story.title,
            chapterTitle,
            chapterId,
            speaker: node?.speaker ?? "",
            text,
            complete,
            canAdvance: !node?.ending && !!node?.next && complete,
            choices,
            ending,
            vars: Object.entries(story.variables).map(([name, def]) => {
                const value = cur.vars[name] ?? def.initial;
                return {
                    name,
                    label: def.label,
                    value,
                    min: def.min,
                    max: def.max,
                    ratio: def.max > def.min ? (value - def.min) / (def.max - def.min) : 0,
                    lowLabel: def.lowLabel ?? "",
                    highLabel: def.highLabel ?? "",
                    axis: Boolean(def.lowLabel || def.highLabel),
                };
            }),
            history: cur.history.map((entry) => ({ speaker: entry.speaker, text: entry.text })),
            nodeId: cur.nodeId,
        };
    }
}

/** 供界面/编辑器复用的条件判断（避免它们再 import kernel 的另一条路径）。 */
export function conditionHolds(world: World, choice: Choice): boolean {
    return evalCondition(world, choice.if);
}

/** 新建一个空世界（present 的调用方与测试/编辑器用）。 */
export { createWorld };
