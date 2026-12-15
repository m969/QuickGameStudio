/**
 * kernel · 规则推进
 *
 * 定位：五层架构里唯一"世界会变化"的地方。入口分工：
 *   applyStory   注入剧本（校验后调用）
 *   applyIntent  外部意图（advance / choose / restart）
 *   step         固定步长：推进打字机
 *   drainEvents  取走本帧产出的一次性事件
 *   snapshot     给表现层的浅视图
 *   hashState    逐 tick 摘要
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three / DOM / Math.random / Date / async。
 */
import { DT } from "./config.ts";
import { parseStory, type Choice, type Condition, type Effect, type Story } from "./script.ts";
import {
    advanceTyping,
    completeTyping,
    currentNode,
    createWorld,
    fullyRevealed,
    interpolate,
    pushHistory,
    type GameEvent,
    type World,
} from "./world.ts";

/** 外部意图。 */
export type Intent = { type: "advance" } | { type: "choose"; index: number } | { type: "restart" };

/** 注入剧本：校验通过后重置到开局的变量与起始节点。 */
export function applyStory(world: World, raw: unknown): void {
    world.story = parseStory(raw);
    resetRun(world);
}

/** 回到起始节点，变量按 VarDef.initial 重置，历史清空。 */
export function resetRun(world: World): void {
    const story = world.story;
    if (!story) return;

    world.vars = {};
    for (const [name, def] of Object.entries(story.variables)) {
        world.vars[name] = clampVar(def.initial, def.min, def.max);
    }
    world.flags = [];
    world.history = [];
    world.phase = "playing";
    world.time = 0;
    world.ticks = 0;
    world.events = [];
    world.saveDirty = true;
    enterNode(world, story.start);
}

/** 跳到一个节点：重置打字进度、记历史、判断是不是结局。 */
function enterNode(world: World, nodeId: string): void {
    const node = world.story?.nodes[nodeId];
    if (!node) return;

    world.nodeId = nodeId;
    world.revealed = 0;

    const speaker = node.speaker ?? "";
    pushHistory(world, { nodeId, speaker, text: interpolate(node.text, world) });

    if (node.ending) {
        world.phase = "ending";
        world.events.push({ type: "ending", nodeId });
    }
}

/** 应用一条意图。这是**唯一**允许从外部改世界的入口。 */
export function applyIntent(world: World, intent: Intent): void {
    const node = currentNode(world);
    if (!node || !world.story) return;

    switch (intent.type) {
        case "advance": {
            if (world.phase === "ending") return;
            // 先补完打字；已经显示完才往下一个节点走。
            if (!fullyRevealed(world)) {
                completeTyping(world);
                return;
            }
            if (node.next) {
                world.saveDirty = true;
                enterNode(world, node.next);
            }
            return;
        }

        case "choose": {
            if (world.phase === "ending" || !node.choices) return;
            const choice = node.choices[intent.index];
            if (!choice) return;
            if (!isChoiceEnabled(world, choice)) return;

            world.events.push({ type: "choiceTaken", index: intent.index });
            applyEffects(world, choice.effects ?? []);
            world.saveDirty = true;
            enterNode(world, choice.next);
            return;
        }

        case "restart":
            resetRun(world);
            return;
    }
}

/** 条件求值（纯函数）。缺省字段按 true；all 全部为真、any 任一为真。 */
export function evalCondition(world: World, cond: Condition | undefined): boolean {
    if (!cond) return true;

    if (cond.all && !cond.all.every((child) => evalCondition(world, child))) return false;
    if (cond.any && !cond.any.some((child) => evalCondition(world, child))) return false;

    if (cond.var !== undefined) {
        const value = world.vars[cond.var] ?? 0;
        if (typeof cond.gte === "number" && !(value >= cond.gte)) return false;
        if (typeof cond.lte === "number" && !(value <= cond.lte)) return false;
        if (typeof cond.eq === "number" && value !== cond.eq) return false;
    }
    if (cond.flag !== undefined && !world.flags.includes(cond.flag)) return false;
    if (cond.notFlag !== undefined && world.flags.includes(cond.notFlag)) return false;

    return true;
}

/** 选项能不能选。 */
export function isChoiceEnabled(world: World, choice: Choice): boolean {
    return evalCondition(world, choice.if);
}

/** 条件不满足时的原因文案：作者写了 req 就用它，否则按条件自动拼一句。 */
export function requirementText(world: World, choice: Choice): string {
    if (choice.req) return choice.req;
    const cond = choice.if;
    if (!cond) return "";
    return describeCondition(cond, world);
}

/** 把条件翻成"需 道心 ≥ 6"这样的短句（界面显示用，纯函数）。 */
export function describeCondition(cond: Condition, world: World): string {
    const story = world.story;
    const parts: string[] = [];

    if (cond.var !== undefined) {
        const label = story?.variables[cond.var]?.label ?? cond.var;
        if (typeof cond.gte === "number") parts.push(`${label} ≥ ${cond.gte}`);
        if (typeof cond.lte === "number") parts.push(`${label} ≤ ${cond.lte}`);
        if (typeof cond.eq === "number") parts.push(`${label} = ${cond.eq}`);
    }
    if (cond.flag !== undefined) parts.push(`需要「${cond.flag}」`);
    if (cond.notFlag !== undefined) parts.push(`不能是「${cond.notFlag}」`);
    for (const child of cond.all ?? []) parts.push(describeCondition(child, world));
    for (const child of cond.any ?? []) parts.push(`(${describeCondition(child, world)})`);

    return `需 ${parts.join("、")}`;
}

/** 应用一组效果；变量夹在 [min, max] 内并记事件。 */
export function applyEffects(world: World, effects: Effect[]): void {
    const story = world.story;
    if (!story) return;

    for (const effect of effects) {
        if (effect.var) {
            const def = story.variables[effect.var];
            if (!def) continue;
            const from = world.vars[effect.var] ?? def.initial;
            const to = clampVar(from + (effect.add ?? 0), def.min, def.max);
            if (to !== from) {
                world.vars[effect.var] = to;
                world.events.push({ type: "variableChanged", name: effect.var, from, to });
            }
        }
        if (effect.flag && !world.flags.includes(effect.flag)) {
            world.flags.push(effect.flag);
            world.events.push({ type: "flagSet", flag: effect.flag });
        }
    }
}

function clampVar(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}

/** 推进一个固定步：只推进打字机（剧情没有物理）。 */
export function step(world: World, dt: number): void {
    world.time += dt;
    world.ticks += 1;
    advanceTyping(world, dt);
}

/** 取走本帧产出的一次性事件。 */
export function drainEvents(world: World): GameEvent[] {
    if (world.events.length === 0) return [];
    const events = world.events;
    world.events = [];
    return events;
}

/** 交给表现层的浅视图。 */
export interface Snapshot {
    nodeId: string;
    phase: World["phase"];
    vars: Record<string, number>;
    flags: string[];
    history: Array<{ nodeId: string; speaker: string; text: string }>;
    revealed: number;
    time: number;
}

export function snapshot(world: World): Snapshot {
    return {
        nodeId: world.nodeId,
        phase: world.phase,
        vars: { ...world.vars },
        flags: [...world.flags],
        history: world.history.map((entry) => ({ ...entry })),
        revealed: world.revealed,
        time: world.time,
    };
}

/** 逐 tick 摘要（复现对拍用）。 */
export function hashState(world: World): string {
    const text = JSON.stringify({ t: world.ticks, n: world.nodeId, v: world.vars, f: world.flags, r: Math.floor(world.revealed) });
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

/** 新建一个带剧本的世界（测试/重置用；client 读 JSON 后用 applyStory 注入）。 */
export function createStoryWorld(raw: unknown): World {
    const world = createWorld();
    applyStory(world, raw);
    return world;
}

export { DT };
export type { Story };
