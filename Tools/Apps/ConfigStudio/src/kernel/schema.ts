/**
 * kernel · 字段表（schema）
 *
 * 定位：**一份声明同时驱动三件事** —— 界面建出哪些输入框、改哪个字段、
 *       输入框的步进与上下限。少了这份表，改成 React 之前那种"每个字段手写一遍 JSX"
 *       必然出现界面允许、校验拒绝的两套规则。
 *
 * 约定：path 是 `世界对象.子对象.字段` 的点路径；number 字段的 min/max 必须与
 *       model.ts 里的校验边界一致（改边界请两处一起改，紧挨着写便于对照）。
 */

/** 一个可编辑字段。 */
export interface FieldSpec {
    /** 点路径，例如 `monster.killReward.amount`。 */
    path: string;
    label: string;
    kind: "number" | "text" | "code";
    /** number 专用：步进。 */
    step?: number;
    /** number 专用：上下限。 */
    min?: number;
    max?: number;
}

/** 一组字段（界面上一个「配置小节」）。 */
export interface SectionSpec {
    /** 锚点 id，侧栏导航按它跳转。 */
    id: string;
    title: string;
    fields: FieldSpec[];
}

/**
 * 可编辑字段表。
 * 与 model.ts 的校验对照：number 区间就是 validateWorldConfig 里的 [min, max]。
 */
export const SECTIONS: SectionSpec[] = [
    {
        id: "world",
        title: "世界与地图",
        fields: [
            { path: "name", label: "配置名称", kind: "text" },
            { path: "world.mapWidth", label: "地图宽度（米）", kind: "number", min: 1, max: 10000, step: 1 },
            { path: "world.mapDepth", label: "地图深度（米）", kind: "number", min: 1, max: 10000, step: 1 },
            { path: "world.respawnPoint.x", label: "复活点 X", kind: "number", min: 0, max: 10000, step: 0.5 },
            { path: "world.respawnPoint.z", label: "复活点 Z", kind: "number", min: 0, max: 10000, step: 0.5 },
        ],
    },
    {
        id: "character",
        title: "角色",
        fields: [
            { path: "character.moveSpeedPerSecond", label: "移动速度（米/秒）", kind: "number", min: 0.01, max: 1000, step: 0.1 },
            { path: "character.initialHealth", label: "初始生命", kind: "number", min: 1, max: 1000000, step: 1 },
            { path: "character.maxHealth", label: "最大生命", kind: "number", min: 1, max: 1000000, step: 1 },
            { path: "character.respawnDelaySeconds", label: "复活等待（秒）", kind: "number", min: 0, max: 86400, step: 1 },
        ],
    },
    {
        id: "monster",
        title: "魔魂刷新点",
        fields: [
            { path: "monster.name", label: "魔物名称", kind: "text" },
            { path: "monster.type", label: "魔物类型", kind: "code" },
            { path: "monster.position.x", label: "刷新点 X", kind: "number", min: 0, max: 10000, step: 0.5 },
            { path: "monster.position.z", label: "刷新点 Z", kind: "number", min: 0, max: 10000, step: 0.5 },
            { path: "monster.maxHealth", label: "生命值", kind: "number", min: 1, max: 1000000, step: 1 },
            { path: "monster.attackDamage", label: "攻击力", kind: "number", min: 1, max: 1000000, step: 1 },
            { path: "monster.attackIntervalSeconds", label: "攻击间隔（秒）", kind: "number", min: 0.01, max: 86400, step: 0.1 },
            { path: "monster.respawnDelaySeconds", label: "重生等待（秒）", kind: "number", min: 0, max: 86400, step: 1 },
            { path: "monster.killReward.resourceCode", label: "击杀奖励资源代码", kind: "code" },
            { path: "monster.killReward.amount", label: "击杀奖励数量", kind: "number", min: 1, max: 1000000, step: 1 },
        ],
    },
    {
        id: "alchemy",
        title: "炼丹房",
        fields: [
            { path: "alchemyRoom.buildCost.resourceCode", label: "建造消耗资源代码", kind: "code" },
            { path: "alchemyRoom.buildCost.amount", label: "建造消耗数量", kind: "number", min: 1, max: 1000000, step: 1 },
            { path: "alchemyRoom.buildDurationSeconds", label: "建造耗时（秒）", kind: "number", min: 1, max: 86400, step: 1 },
            { path: "alchemyRoom.productionCost.resourceCode", label: "生产消耗资源代码", kind: "code" },
            { path: "alchemyRoom.productionCost.amount", label: "生产消耗数量", kind: "number", min: 1, max: 1000000, step: 1 },
            { path: "alchemyRoom.productionDurationSeconds", label: "生产耗时（秒）", kind: "number", min: 1, max: 86400, step: 1 },
            { path: "alchemyRoom.output.itemCode", label: "产出物品代码", kind: "code" },
            { path: "alchemyRoom.output.amount", label: "产出数量", kind: "number", min: 1, max: 1000000, step: 1 },
            { path: "alchemyRoom.output.healAmount", label: "恢复生命值", kind: "number", min: 1, max: 1000000, step: 1 },
        ],
    },
];

/** 按点路径读值（路径来自本文件的 schema，不会出现越界访问）。 */
export function readPath(config: unknown, path: string): number | string {
    let node = config as Record<string, unknown>;
    for (const key of path.split(".")) {
        node = node[key] as Record<string, unknown>;
    }
    return node as unknown as number | string;
}

/** 按点路径写值（在 draft 副本上原地写，调用方负责先拷贝）。 */
export function writePath(config: unknown, path: string, value: number | string): void {
    const keys = path.split(".");
    let node = config as Record<string, unknown>;
    for (const key of keys.slice(0, -1)) {
        node = node[key] as Record<string, unknown>;
    }
    node[keys[keys.length - 1]] = value;
}
