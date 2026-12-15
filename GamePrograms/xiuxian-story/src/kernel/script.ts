/**
 * kernel · 剧本数据模型与校验
 *
 * 定位：`public/data/story.json` 的**唯一规格**。纯数据 + 纯函数，
 *       游戏内核与剧本编辑器（Tools/Apps/StoryStudio）共用同一份校验，
 *       不存在"编辑器能存、游戏读不出"的两套规则。
 *
 * 剧本是"节点图 + 条件 + 效果"：
 *   节点 → 线性（next）或选择（choices）
 *   选择 → 条件（能不能选） + 效果（选了之后改什么） + 去向（next）
 *   变量/标记是玩家的状态；一切判定都走本文件的纯函数。
 */

/** 一条数值变量（道心、修为、灵石……）。 */
export interface VarDef {
    label: string;
    initial: number;
    min: number;
    max: number;
    /** 数轴上低端与高端的语义，界面用它显示"无情 / 有情"。 */
    lowLabel?: string;
    highLabel?: string;
}

/** 条件：全部满足才是 true。简单条件用 var/flag，组合用 all/any。 */
export interface Condition {
    /** 全部子条件为真。 */
    all?: Condition[];
    /** 任一子条件为真。 */
    any?: Condition[];
    /** 变量名。 */
    var?: string;
    /** 变量 >= 值。 */
    gte?: number;
    /** 变量 <= 值。 */
    lte?: number;
    /** 变量 == 值。 */
    eq?: number;
    /** 具备标记。 */
    flag?: string;
    /** 不具备标记。 */
    notFlag?: string;
}

/** 效果：选了某个选项后对玩家状态做的事。 */
export interface Effect {
    /** 改变量（与 var 二选一）。 */
    var?: string;
    /** 变量增量。 */
    add?: number;
    /** 置位标记（与 flag 二选一）。 */
    flag?: string;
}

/** 一个选项。 */
export interface Choice {
    text: string;
    /** 不满足时灰显并给出 req 文案；缺省永远可选。 */
    if?: Condition;
    /** 不给 req 时，界面根据条件自动生成"需 XX ≥ N"。 */
    req?: string;
    effects?: Effect[];
    /** 去向节点 id。 */
    next: string;
}

/** 一个节点。有 choices 就是选择节点，有 next 是线性节点，ending 是结局。 */
export interface StoryNode {
    chapter: string;
    /** 说话人；空串表示旁白。 */
    speaker?: string;
    text: string;
    next?: string;
    choices?: Choice[];
    /** 结局节点：到达即终局。 */
    ending?: boolean;
    /** 结局标题（只有结局节点用）。 */
    endingTitle?: string;
}

/** 一章。 */
export interface Chapter {
    id: string;
    title: string;
}

/** 整本剧本。 */
export interface Story {
    version: number;
    title: string;
    /** 起始节点 id。 */
    start: string;
    variables: Record<string, VarDef>;
    chapters: Chapter[];
    nodes: Record<string, StoryNode>;
}

/** 校验失败（编辑器保存、游戏读剧本都用它）。 */
export class StoryError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "StoryError";
    }
}

/** 校验结果：errors 阻止保存/加载，warnings 只提示。 */
export interface StoryReport {
    errors: string[];
    warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCondition(value: unknown): value is Condition {
    if (!isRecord(value)) return false;
    const keys = ["all", "any", "var", "flag", "notFlag"];
    return keys.some((key) => key in value);
}

/**
 * 校验一本剧本。
 * 除了字段合法性，还做**静态检查**：引用完整性、可达性、死路、空文本。
 * 这些正是剧本编辑器最该帮作者挡住的错。
 */
export function validateStory(value: unknown): StoryReport {
    const errors: string[] = [];
    const warnings: string[] = [];

    if (!isRecord(value)) return { errors: ["剧本必须是 JSON 对象"], warnings };

    const story = value as Partial<Story>;

    if (story.version !== 1) errors.push(`version 必须是 1（当前 ${String(story.version)}）`);
    if (typeof story.title !== "string" || story.title.trim() === "") errors.push("title 不能为空");
    if (!isRecord(story.variables)) errors.push("variables 缺失");
    if (!Array.isArray(story.chapters) || story.chapters.length === 0) errors.push("chapters 至少要有一章");
    if (!isRecord(story.nodes) || Object.keys(story.nodes).length === 0) errors.push("nodes 至少要有一个节点");

    if (errors.length > 0) return { errors, warnings };

    const variables = story.variables as Record<string, VarDef>;
    const nodes = story.nodes as Record<string, StoryNode>;
    const chapterIds = new Set((story.chapters as Chapter[]).map((chapter) => chapter.id));

    // 变量定义
    for (const [name, def] of Object.entries(variables)) {
        if (!isRecord(def)) {
            errors.push(`变量 ${name} 定义无效`);
            continue;
        }
        if (typeof def.label !== "string" || def.label === "") errors.push(`变量 ${name} 缺少 label`);
        if (!Number.isFinite(def.initial) || !Number.isFinite(def.min) || !Number.isFinite(def.max)) {
            errors.push(`变量 ${name} 的 initial/min/max 必须是数字`);
        } else if (def.min > def.max) {
            errors.push(`变量 ${name} 的 min 不能大于 max`);
        } else if (def.initial < def.min || def.initial > def.max) {
            errors.push(`变量 ${name} 的 initial 超出 [min, max]`);
        }
    }

    if (!nodes[story.start as string]) errors.push(`起始节点 ${String(story.start)} 不存在`);

    // 节点逐项
    for (const [id, node] of Object.entries(nodes)) {
        if (!isRecord(node)) {
            errors.push(`节点 ${id} 不是对象`);
            continue;
        }
        if (typeof node.text !== "string" || node.text.trim() === "") errors.push(`节点 ${id} 的 text 为空`);
        if (typeof node.chapter !== "string" || !chapterIds.has(node.chapter)) {
            errors.push(`节点 ${id} 的 chapter "${String(node.chapter)}" 不在 chapters 里`);
        }
        if (node.ending) {
            if (!node.endingTitle) warnings.push(`结局节点 ${id} 没有 endingTitle`);
            continue;
        }
        if (node.choices) {
            if (node.choices.length === 0) errors.push(`节点 ${id} 的 choices 为空`);
            node.choices.forEach((choice, index) => {
                const where = `${id} 的选项 ${index + 1}`;
                if (typeof choice.text !== "string" || choice.text.trim() === "") errors.push(`${where} 没有文本`);
                if (!choice.next || !nodes[choice.next]) errors.push(`${where} 指向不存在的节点 ${String(choice.next)}`);
                if (choice.if !== undefined && !isCondition(choice.if)) errors.push(`${where} 的 if 结构无效`);
                for (const effect of choice.effects ?? []) {
                    if (effect.var && !variables[effect.var]) errors.push(`${where} 引用了不存在的变量 ${effect.var}`);
                    if (effect.var && typeof effect.add !== "number") errors.push(`${where} 对 ${effect.var} 缺少 add`);
                }
                checkConditionRefs(choice.if, `${where} 的 if`);
            });
        } else if (!node.next) {
            errors.push(`节点 ${id} 既没有 next 也没有 choices（也不是 ending）`);
        } else if (!nodes[node.next]) {
            errors.push(`节点 ${id} 指向不存在的节点 ${node.next}`);
        }
    }

    function checkConditionRefs(cond: Condition | undefined, where: string): void {
        if (!cond) return;
        for (const child of cond.all ?? []) checkConditionRefs(child, where);
        for (const child of cond.any ?? []) checkConditionRefs(child, where);
        if (cond.var && !variables[cond.var]) errors.push(`${where} 引用了不存在的变量 ${cond.var}`);
        if (cond.var && typeof cond.gte !== "number" && typeof cond.lte !== "number" && typeof cond.eq !== "number") {
            errors.push(`${where} 对变量 ${cond.var} 没有给 gte/lte/eq`);
        }
    }

    // 可达性：从 start 出发走一遍，没走到的节点提示"不可达"。
    if (errors.length === 0) {
        const seen = new Set<string>();
        const queue: string[] = [story.start as string];
        while (queue.length > 0) {
            const id = queue.shift() as string;
            if (seen.has(id)) continue;
            seen.add(id);
            const node = nodes[id];
            if (!node || node.ending) continue;
            if (node.next) queue.push(node.next);
            for (const choice of node.choices ?? []) queue.push(choice.next);
        }
        for (const id of Object.keys(nodes)) {
            if (!seen.has(id)) warnings.push(`节点 ${id} 从起始节点不可达`);
        }
    }

    return { errors, warnings };
}

/**
 * 校验并规整一本剧本（给游戏加载用）。
 * 通过校验后返回深拷贝的 Story，避免调用方改到原对象。
 */
export function parseStory(value: unknown): Story {
    const report = validateStory(value);
    if (report.errors.length > 0) throw new StoryError(report.errors.join("；"));
    return JSON.parse(JSON.stringify(value)) as Story;
}
