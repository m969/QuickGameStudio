/**
 * kernel · 存档序列化
 *
 * 定位：World ↔ SaveData。只存"会影响玩法"的东西：当前节点、变量、标记、历史、时间。
 *       **不存**派生量（打字进度、阶段）——读档后重新算，天然和存档一致。
 *
 * 版本策略：结构变了就加 SAVE_VERSION；旧档被拒绝而不是崩掉。
 */
import { SAVE_VERSION } from "./config.ts";
import { applyStory, resetRun } from "./rules.ts";
import type { World } from "./world.ts";

/** 一份存档。 */
export interface SaveData {
    version: number;
    /** 存档时间戳（毫秒），由调用方传入；内核不读时钟。 */
    savedAt: number;
    /** 剧本标题，用来提示"这份存档是哪个剧本的"。 */
    storyTitle: string;
    nodeId: string;
    vars: Record<string, number>;
    flags: string[];
    history: Array<{ nodeId: string; speaker: string; text: string }>;
    time: number;
}

export type RestoreResult = { ok: true } | { ok: false; reason: string };

/** 抓一份存档。 */
export function captureSave(world: World, savedAt: number): SaveData {
    return {
        version: SAVE_VERSION,
        savedAt,
        storyTitle: world.story?.title ?? "",
        nodeId: world.nodeId,
        vars: { ...world.vars },
        flags: [...world.flags],
        history: world.history.map((entry) => ({ ...entry })),
        time: world.time,
    };
}

/**
 * 把存档还原进 world。
 * 剧本可能被改过：节点被删、变量被删都要处理——不崩，退回开局并说明原因。
 */
export function restoreSave(world: World, raw: unknown): RestoreResult {
    if (!world.story) return { ok: false, reason: "剧本尚未加载" };
    if (typeof raw !== "object" || raw === null) return { ok: false, reason: "存档不是对象" };

    const data = raw as Partial<SaveData>;
    if (data.version !== SAVE_VERSION) {
        return { ok: false, reason: `存档版本 ${String(data.version)} 与当前 ${SAVE_VERSION} 不符` };
    }
    if (typeof data.nodeId !== "string" || !world.story.nodes[data.nodeId]) {
        return { ok: false, reason: "存档指向的节点已不在当前剧本里（剧本被改过）" };
    }

    // 先重置（保证变量表与标记是干净的），再把存档里的合法部分覆盖上去。
    resetRun(world);

    const vars: Record<string, number> = {};
    for (const [name, def] of Object.entries(world.story.variables)) {
        const saved = data.vars?.[name];
        const value = typeof saved === "number" && Number.isFinite(saved) ? saved : def.initial;
        vars[name] = Math.max(def.min, Math.min(def.max, value));
    }
    world.vars = vars;

    world.flags = Array.isArray(data.flags) ? data.flags.filter((flag): flag is string => typeof flag === "string") : [];
    world.history = Array.isArray(data.history)
        ? data.history
              .filter((entry): entry is { nodeId: string; speaker: string; text: string } => typeof entry?.text === "string")
              .map((entry) => ({ nodeId: String(entry.nodeId ?? ""), speaker: String(entry.speaker ?? ""), text: entry.text }))
        : [];

    world.nodeId = data.nodeId;
    world.revealed = 0;
    world.time = Number(data.time) || 0;
    world.phase = world.story.nodes[data.nodeId]?.ending ? "ending" : "playing";
    world.saveDirty = false;

    return { ok: true };
}

export { applyStory };
