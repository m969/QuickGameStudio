/**
 * present · 表现层
 *
 * 定位：把编辑器状态加工成界面能直接用的视图数据——章节树、节点表单（含"条件/效果"
 *       文本）、校验报告、以及**试玩视图**（用游戏内核的 World 算出来的当前屏）。
 *
 * 纪律：不引渲染库、不碰 DOM、不用随机源、不读时钟。
 */
import {
    fullText,
    isChoiceEnabled,
    requirementText,
    type Choice,
    type Story,
    type StoryNode,
} from "@game-kernel/index.ts";
import { formatConditionText, formatEffectsText, type ChoiceForm, type NodeForm } from "../kernel/index.ts";
import type { EditorState } from "../kernel/index.ts";

export interface NodeListItem {
    id: string;
    type: "line" | "choice" | "ending";
    selected: boolean;
    /** 从起始节点能不能走到（不可达只是提醒，不阻止保存）。 */
    reachable: boolean;
}

export interface SectionView {
    id: string;
    title: string;
    nodes: NodeListItem[];
}

export interface VarRow {
    name: string;
    label: string;
    initial: number;
    min: number;
    max: number;
}

export interface PreviewChoice {
    index: number;
    text: string;
    enabled: boolean;
    req: string;
}

export interface PreviewView {
    speaker: string;
    text: string;
    choices: PreviewChoice[];
    ending: { title: string; text: string } | null;
    vars: Array<{ label: string; value: number; ratio: number }>;
    nodeId: string;
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    storyTitle: string;
    startId: string;
    sections: SectionView[];
    form: NodeForm | null;
    vars: VarRow[];
    report: { errors: string[]; warnings: string[] };
    preview: PreviewView | null;
    dirty: boolean;
    busy: EditorState["busy"];
    status: EditorState["status"];
    /** 校验通过且试玩世界可用。 */
    canPlay: boolean;
}

export class Presenter {
    frame(state: EditorState): ViewModel {
        const story = state.story;
        if (!story) {
            return {
                storyTitle: "",
                startId: "",
                sections: [],
                form: null,
                vars: [],
                report: state.report,
                preview: null,
                dirty: state.dirty,
                busy: state.busy,
                status: state.status,
                canPlay: false,
            };
        }

        return {
            storyTitle: story.title,
            startId: story.start,
            sections: buildSections(story, state.selectedId),
            form: buildForm(story, state.selectedId),
            vars: Object.entries(story.variables).map(([name, def]) => ({
                name,
                label: def.label,
                initial: def.initial,
                min: def.min,
                max: def.max,
            })),
            report: state.report,
            preview: buildPreview(state),
            dirty: state.dirty,
            busy: state.busy,
            status: state.status,
            canPlay: state.previewReady,
        };
    }
}

/** 章节 → 节点列表；顺手标出"从起始节点不可达"的节点。 */
function buildSections(story: Story, selectedId: string | null): SectionView[] {
    const reachable = collectReachable(story);
    return story.chapters.map((chapter) => ({
        id: chapter.id,
        title: chapter.title,
        nodes: Object.entries(story.nodes)
            .filter(([, node]) => node.chapter === chapter.id)
            .map(([id, node]): NodeListItem => ({
                id,
                type: node.ending ? "ending" : node.choices ? "choice" : "line",
                selected: id === selectedId,
                reachable: reachable.has(id),
            }))
            .sort((a, b) => a.id.localeCompare(b.id)),
    }));
}

/** 从 start 出发做一次可达性遍历（与内核校验同一算法的简版，只用于给列表打标）。 */
function collectReachable(story: Story): Set<string> {
    const seen = new Set<string>();
    const stack = [story.start];
    while (stack.length > 0) {
        const id = stack.pop() as string;
        if (seen.has(id)) continue;
        seen.add(id);
        const node = story.nodes[id];
        if (!node || node.ending) continue;
        if (node.next) stack.push(node.next);
        for (const choice of node.choices ?? []) stack.push(choice.next);
    }
    return seen;
}

/** 选中节点 → 表单数据。 */
function buildForm(story: Story, selectedId: string | null): NodeForm | null {
    if (!selectedId) return null;
    const node: StoryNode | undefined = story.nodes[selectedId];
    if (!node) return null;

    return {
        id: selectedId,
        chapter: node.chapter,
        speaker: node.speaker ?? "",
        text: node.text,
        next: node.next ?? "",
        ending: node.ending === true,
        endingTitle: node.endingTitle ?? "",
        choices: (node.choices ?? []).map(toChoiceForm),
    };
}

function toChoiceForm(choice: Choice): ChoiceForm {
    return {
        text: choice.text,
        ifText: formatConditionText(choice.if),
        req: choice.req ?? "",
        effectsText: formatEffectsText(choice.effects),
        next: choice.next,
    };
}

/** 试玩视图：从游戏内核的 World 里读出当前屏。 */
function buildPreview(state: EditorState): PreviewView | null {
    const world = state.preview;
    if (!state.previewReady || !world.story) return null;

    const node = world.story.nodes[world.nodeId];
    if (!node) return null;

    const text = fullText(world);

    return {
        speaker: node.speaker ?? "",
        text,
        choices: node.ending
            ? []
            : (node.choices ?? []).map((choice, index) => ({
                  index,
                  text: choice.text,
                  enabled: isChoiceEnabled(world, choice),
                  req: isChoiceEnabled(world, choice) ? "" : requirementText(world, choice),
              })),
        ending: node.ending ? { title: node.endingTitle ?? "结局", text } : null,
        vars: Object.entries(world.story.variables).map(([name, def]) => {
            const value = world.vars[name] ?? def.initial;
            return {
                label: def.label,
                value,
                ratio: def.max > def.min ? (value - def.min) / (def.max - def.min) : 0,
            };
        }),
        nodeId: world.nodeId,
    };
}
