/**
 * kernel · 表单文本语法
 *
 * 定位：选项的「条件」与「效果」在表单里是一行/多行文本，这里负责双向转换：
 *   "dao >= 7"  ⇄  { var: "dao", gte: 7 }
 *   "flag greed" ⇄  { flag: "greed" }
 *   效果每行一条："dao +2" / "flag greed"
 *
 * 为什么用迷你语法：写"dao >= 7"比手写 JSON 舒服得多，而且一眼能看出变量名；
 * 复杂条件（all/any 嵌套）表单放不下时退化成 JSON，不让作者被表单限制死。
 */
import type { Choice, Condition, Effect, StoryNode } from "@game-kernel/index.ts";

/** 条件文本 → Condition；空文本 = 无条件。解析失败返回错误。 */
export function parseConditionText(text: string): { ok: true; value: Condition | undefined } | { ok: false; error: string } {
    const line = text.trim();
    if (line === "") return { ok: true, value: undefined };

    // 以 { 开头当 JSON（复杂条件）
    if (line.startsWith("{")) {
        try {
            return { ok: true, value: JSON.parse(line) as Condition };
        } catch (error) {
            return { ok: false, error: `条件不是合法 JSON：${(error as Error).message}` };
        }
    }

    // flag xxx / !flag xxx
    const flagMatch = line.match(/^(!?)\s*flag\s+([A-Za-z0-9_.-]+)$/i);
    if (flagMatch) {
        return flagMatch[1]
            ? { ok: true, value: { notFlag: flagMatch[2] } }
            : { ok: true, value: { flag: flagMatch[2] } };
    }

    // var op number，例如 dao >= 7
    const varMatch = line.match(/^([A-Za-z0-9_]+)\s*(>=|<=|==|=|>|<)\s*(-?\d+(?:\.\d+)?)$/);
    if (!varMatch) {
        return { ok: false, error: `看不懂条件："${line}"。示例：dao >= 7 或 flag greed 或 !flag greed` };
    }

    const [, name, op, rawValue] = varMatch;
    const value = Number(rawValue);
    switch (op) {
        case ">=":
            return { ok: true, value: { var: name, gte: value } };
        case "<=":
            return { ok: true, value: { var: name, lte: value } };
        case "==":
        case "=":
            return { ok: true, value: { var: name, eq: value } };
        case ">":
            return { ok: true, value: { var: name, gte: value + 1 } };
        default:
            return { ok: true, value: { var: name, lte: value - 1 } };
    }
}

/** Condition → 文本（反向）。复杂条件用 JSON 原样输出。 */
export function formatConditionText(cond: Condition | undefined): string {
    if (!cond) return "";
    if (cond.var !== undefined) {
        if (typeof cond.gte === "number" && cond.lte === undefined && cond.eq === undefined) return `${cond.var} >= ${cond.gte}`;
        if (typeof cond.lte === "number" && cond.gte === undefined && cond.eq === undefined) return `${cond.var} <= ${cond.lte}`;
        if (typeof cond.eq === "number" && cond.gte === undefined && cond.lte === undefined) return `${cond.var} == ${cond.eq}`;
    }
    if (cond.flag !== undefined && cond.var === undefined) return `flag ${cond.flag}`;
    if (cond.notFlag !== undefined && cond.var === undefined) return `!flag ${cond.notFlag}`;
    return JSON.stringify(cond);
}

/** 效果文本（每行一条）→ Effect[]。 */
export function parseEffectsText(text: string): { ok: true; value: Effect[] } | { ok: false; error: string } {
    const effects: Effect[] = [];
    for (const raw of text.split("\n")) {
        const line = raw.trim();
        if (line === "") continue;

        const flagMatch = line.match(/^flag\s+([A-Za-z0-9_.-]+)$/i);
        if (flagMatch) {
            effects.push({ flag: flagMatch[1] });
            continue;
        }

        const varMatch = line.match(/^([A-Za-z0-9_]+)\s*([+-])\s*(\d+(?:\.\d+)?)$/);
        if (!varMatch) {
            return { ok: false, error: `看不懂效果："${line}"。示例：dao +2 或 dao -1 或 flag greed` };
        }
        const [, name, sign, rawAmount] = varMatch;
        const amount = Number(rawAmount) * (sign === "-" ? -1 : 1);
        effects.push({ var: name, add: amount });
    }
    return { ok: true, value: effects };
}

/** Effect[] → 文本（反向）。 */
export function formatEffectsText(effects: Effect[] | undefined): string {
    if (!effects || effects.length === 0) return "";
    return effects
        .map((effect) => {
            if (effect.flag) return `flag ${effect.flag}`;
            if (effect.var) return `${effect.var} ${(effect.add ?? 0) >= 0 ? "+" : ""}${effect.add ?? 0}`;
            return "";
        })
        .filter(Boolean)
        .join("\n");
}

/** 表单里一条选项的原始输入。 */
export interface ChoiceForm {
    text: string;
    ifText: string;
    req: string;
    effectsText: string;
    next: string;
}

/** 选项表单 → Choice。 */
export function choiceFromForm(form: ChoiceForm): { ok: true; value: Choice } | { ok: false; error: string } {
    const cond = parseConditionText(form.ifText);
    if (!cond.ok) return { ok: false, error: cond.error };

    const effects = parseEffectsText(form.effectsText);
    if (!effects.ok) return { ok: false, error: effects.error };

    const choice: Choice = { text: form.text, next: form.next };
    if (cond.value) choice.if = cond.value;
    if (form.req.trim() !== "") choice.req = form.req.trim();
    if (effects.value.length > 0) choice.effects = effects.value;
    return { ok: true, value: choice };
}

/** 节点编辑表单（present 产出、client 回传）。 */
export interface NodeForm {
    id: string;
    chapter: string;
    speaker: string;
    text: string;
    next: string;
    ending: boolean;
    endingTitle: string;
    choices: ChoiceForm[];
}

/** 节点表单 → StoryNode。结构错了就返回错误（界面据此提示，不把坏数据写进故事）。 */
export function nodeFromForm(form: NodeForm): { ok: true; value: StoryNode } | { ok: false; error: string } {
    const node: StoryNode = {
        chapter: form.chapter,
        text: form.text,
    } as StoryNode;
    if (form.speaker.trim() !== "") node.speaker = form.speaker;

    if (form.ending) {
        node.ending = true;
        node.endingTitle = form.endingTitle.trim() || "结局";
        return { ok: true, value: node };
    }

    if (form.choices.length > 0) {
        const built: Choice[] = [];
        for (const [index, choiceForm] of form.choices.entries()) {
            const result = choiceFromForm(choiceForm);
            if (!result.ok) return { ok: false, error: `选项 ${index + 1}：${result.error}` };
            built.push(result.value);
        }
        node.choices = built;
        return { ok: true, value: node };
    }

    node.next = form.next.trim();
    return { ok: true, value: node };
}
