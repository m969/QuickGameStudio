/**
 * kernel · 层入口
 *
 * 定位：五层架构里下层对上层的唯一出口。上层只 import 本文件，不深入层内具体模块。
 * 契约（TEMPLATE-SPEC §4）：导出 createWorld / applyIntent / step / drainEvents / snapshot / hashState。
 */
export { createWorld, resetWorld } from "./world.ts";
export { applyIntent, step, drainEvents, snapshot, hashState, parseIntent, isLegalPlace } from "./rules.ts";
export { chooseAiAction, connectionDistance, TARGET_EDGES } from "./ai.ts";
export {
    findWinningPath,
    hasWon,
    shortestPathCost,
    neighborsFor,
    rowOf,
    colOf,
    indexOf,
    centerDistance,
    countEmpty,
    INFINITE_COST,
} from "./hex.ts";

export type { World, GameEvent, Phase } from "./world.ts";
export type { Intent, Snapshot } from "./rules.ts";
export * from "./config.ts";
