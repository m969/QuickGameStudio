/**
 * kernel · 世界状态与构造
 *
 * 定位：一本剧的"游戏状态"——当前节点、变量、标记、历史、打字进度。
 *       全部字段可 JSON 往返（TEMPLATE-SPEC §4），不含函数、不含循环引用。
 */
import { HISTORY_MAX, TYPE_SPEED } from "./config.ts";
import type { Story, StoryNode } from "./script.ts";

/** 历史里的一条（用于回看）。 */
export interface HistoryEntry {
    nodeId: string;
    speaker: string;
    text: string;
}

/** 对局阶段。 */
export type Phase = "playing" | "ending";

/** 完整世界状态。可变，但只能由 rules 里的函数修改。 */
export interface World {
    /** 当前生效的剧本（由 client 读文件后经 applyStory 注入）。 */
    story: Story | null;
    /** 当前节点 id。 */
    nodeId: string;
    /** 数值变量：值都夹在 VarDef 的 [min, max] 里。 */
    vars: Record<string, number>;
    /** 标记集合（用数组存，便于 JSON 往返与比较）。 */
    flags: string[];
    /** 已走过的历史（最多 HISTORY_MAX 条）。 */
    history: HistoryEntry[];
    phase: Phase;
    /** 当前句已显示的字数；present 用它切字符串。 */
    revealed: number;
    /** 累计对局时间（秒）。 */
    time: number;
    ticks: number;
    /** 本帧是否产生事件（仅用于表现层的一次性提示）。 */
    events: GameEvent[];
    /** 自上次存档以来是否有改动。 */
    saveDirty: boolean;
}

/** 一次性事件（表现层消费）。 */
export type GameEvent =
    | { type: "choiceTaken"; index: number }
    | { type: "variableChanged"; name: string; from: number; to: number }
    | { type: "flagSet"; flag: string }
    | { type: "ending"; nodeId: string };

/** 创建空世界（剧本由 applyStory 注入后才是可玩状态）。 */
export function createWorld(): World {
    return {
        story: null,
        nodeId: "",
        vars: {},
        flags: [],
        history: [],
        phase: "playing",
        revealed: 0,
        time: 0,
        ticks: 0,
        events: [],
        saveDirty: false,
    };
}

/** 当前节点（剧本未注入或 id 失效时返回 null）。 */
export function currentNode(world: World): StoryNode | null {
    if (!world.story) return null;
    return world.story.nodes[world.nodeId] ?? null;
}

/** 某变量当前值（未定义时返回 0）。 */
export function varValue(world: World, name: string): number {
    return world.vars[name] ?? 0;
}

/** 压入一条历史。 */
export function pushHistory(world: World, entry: HistoryEntry): void {
    world.history.push(entry);
    while (world.history.length > HISTORY_MAX) world.history.shift();
}

/** 当前句完整文本（含变量插值：{变量名} → 值）。 */
export function fullText(world: World): string {
    const node = currentNode(world);
    if (!node) return "";
    return interpolate(node.text, world);
}

/** 把 `{name}` 替换成变量当前值；未知变量原样保留，作者能一眼看出拼错了。 */
export function interpolate(text: string, world: World): string {
    return text.replace(/\{([a-zA-Z0-9_]+)\}/g, (whole, name: string) => {
        if (!(name in world.vars)) return whole;
        return String(Math.round(world.vars[name]));
    });
}

/** 当前句的已显示部分（打字机进度）。 */
export function revealedText(world: World): string {
    const text = fullText(world);
    return text.slice(0, Math.floor(world.revealed));
}

/** 整句是否已经显示完。 */
export function fullyRevealed(world: World): boolean {
    return Math.floor(world.revealed) >= fullText(world).length;
}

/** 把打字进度推进 dt 秒。 */
export function advanceTyping(world: World, dt: number): void {
    const total = fullText(world).length;
    if (world.revealed < total) {
        // 按 TYPE_SPEED 推进；重置到整句上限。
        world.revealed = Math.min(total, world.revealed + TYPE_SPEED * dt);
    }
}

/** 直接跳到整句显示完（玩家点击跳过打字）。 */
export function completeTyping(world: World): void {
    world.revealed = fullText(world).length;
}
