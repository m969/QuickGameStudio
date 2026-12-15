/**
 * kernel · 编辑规则
 *
 * 定位：唯一允许改编辑器状态的入口。界面把操作翻成意图，这里统一处理：
 *   读入剧本 / 选中节点 / 改节点 / 增删节点 / 试玩推进 / 保存完成 / 提示。
 *
 * 每次改动草稿都会顺手重算校验报告，并把"当前试玩位置"保留下来
 * （改一句台词，预览里当场看到新台词，不用从头再点一遍）。
 */
import {
    applyIntent as gameApplyIntent,
    applyStory as gameApplyStory,
    createWorld as gameCreateWorld,
    validateStory,
    type Intent as GameIntent,
    type Story,
    type StoryNode,
} from "@game-kernel/index.ts";
import type { EditorState, StatusMessage } from "./world.ts";

/** 外部意图。 */
export type Intent =
    | { type: "loaded"; story: Story }
    | { type: "select"; id: string | null }
    | { type: "setNode"; id: string; node: StoryNode }
    | { type: "addNode" }
    | { type: "removeNode"; id: string }
    | { type: "preview"; intent: GameIntent }
    | { type: "resetPreview" }
    | { type: "saved"; story: Story }
    | { type: "busy"; busy: EditorState["busy"] }
    | { type: "status"; status: StatusMessage | null };

/** 应用一条意图。 */
export function applyIntent(state: EditorState, intent: Intent): void {
    switch (intent.type) {
        case "loaded": {
            state.story = intent.story;
            state.selectedId = intent.story.start ?? null;
            state.dirty = false;
            state.report = validateStory(state.story);
            resetPreview(state);
            return;
        }

        case "select":
            state.selectedId = intent.id;
            return;

        case "setNode": {
            if (!state.story) return;
            if (!state.story.nodes[intent.id]) return;
            state.story.nodes[intent.id] = intent.node;
            afterDraftChange(state);
            return;
        }

        case "addNode": {
            if (!state.story) return;
            const id = nextNodeId(state.story);
            const chapter = state.story.chapters[0]?.id ?? "ch1";
            state.story.nodes[id] = { chapter, speaker: "", text: "（新节点）", next: "" };
            state.selectedId = id;
            afterDraftChange(state);
            return;
        }

        case "removeNode": {
            const story = state.story;
            if (!story) return;
            // 起始节点不能删：整本剧本靠它进来。
            if (intent.id === story.start) {
                state.status = { kind: "error", text: "起始节点不能删除（可在别处改 start，但本编辑器只读它）" };
                return;
            }
            delete story.nodes[intent.id];
            if (state.selectedId === intent.id) {
                state.selectedId = Object.keys(story.nodes)[0] ?? null;
            }
            afterDraftChange(state);
            return;
        }

        case "preview":
            if (!state.story) return;
            ensurePreview(state);
            gameApplyIntent(state.preview, intent.intent);
            return;

        case "resetPreview":
            resetPreview(state);
            return;

        case "saved":
            state.story = intent.story;
            state.dirty = false;
            state.report = validateStory(intent.story);
            return;

        case "busy":
            state.busy = intent.busy;
            return;

        case "status":
            state.status = intent.status;
            return;
    }
}

/** 草稿改了：重算校验、标脏、并让试玩世界跟上（保留当前位置）。 */
function afterDraftChange(state: EditorState): void {
    if (!state.story) return;
    state.dirty = true;
    state.status = null;
    state.report = validateStory(state.story);
    syncPreview(state);
}

/** 保证试玩世界里有当前剧本（第一次用或剧本为空时）。 */
function ensurePreview(state: EditorState): void {
    if (!state.story) return;
    if (!state.previewReady) {
        resetPreview(state);
        return;
    }
    // 剧本换了（比如重新 load 后）就重置
    if (state.preview.story?.title !== state.story.title) resetPreview(state);
}

/** 重置试玩：从起始节点重新开始。 */
export function resetPreview(state: EditorState): void {
    if (!state.story) return;
    // 校验不通过时不能注入（游戏内核会抛），此时只清空试玩世界。
    if (validateStory(state.story).errors.length > 0) {
        state.preview = gameCreateWorld();
        state.previewReady = false;
        return;
    }
    try {
        state.preview = gameCreateWorld();
        gameApplyStory(state.preview, clone(state.story));
        state.previewReady = true;
        // 预览不播打字机：整句直接显示。
        state.preview.revealed = Number.MAX_SAFE_INTEGER;
    } catch {
        state.preview = gameCreateWorld();
        state.previewReady = false;
    }
}

/**
 * 草稿编辑后同步试玩世界：重新注入剧本（拿到新文本/新分支），
 * 但把"当前节点、变量、标记、历史"保留下来——正在看的这一屏不跳走。
 */
function syncPreview(state: EditorState): void {
    if (!state.story) return;
    if (validateStory(state.story).errors.length > 0) {
        // 校验不过时保留上一次可玩的试玩世界，不把预览弄坏。
        return;
    }

    const previous = state.preview;
    const keep = {
        nodeId: previous.nodeId,
        vars: { ...previous.vars },
        flags: [...previous.flags],
        history: previous.history.map((entry) => ({ ...entry })),
        time: previous.time,
        phase: previous.phase,
    };

    try {
        state.preview = gameCreateWorld();
        gameApplyStory(state.preview, clone(state.story));
        state.previewReady = true;
    } catch {
        return;
    }

    if (!keep.nodeId || !state.story.nodes[keep.nodeId]) return;
    const preview = state.preview;
    preview.nodeId = keep.nodeId;
    preview.vars = { ...keep.vars };
    // 变量可能被删，按新定义裁剪
    for (const [name, def] of Object.entries(state.story.variables)) {
        const value = preview.vars[name] ?? def.initial;
        preview.vars[name] = Math.max(def.min, Math.min(def.max, value));
    }
    preview.flags = keep.flags;
    preview.history = keep.history;
    preview.time = keep.time;
    preview.phase = state.story.nodes[keep.nodeId]?.ending ? "ending" : "playing";
    preview.revealed = Number.MAX_SAFE_INTEGER;
}

/** 生成一个不冲突的节点 id（n1、n2……）。 */
function nextNodeId(story: Story): string {
    let index = 1;
    while (story.nodes[`n${index}`]) index += 1;
    return `n${index}`;
}

function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}
