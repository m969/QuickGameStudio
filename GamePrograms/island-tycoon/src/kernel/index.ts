/**
 * kernel · 层入口
 *
 * 定位：五层架构里下层对上层的唯一出口。上层只 import 本文件，不深入层内具体模块。
 *
 * 契约（TEMPLATE-SPEC §4）：本文件必须导出 createWorld / applyIntent / step /
 * drainEvents / snapshot / hashState 六个函数。
 */
export { createWorld, resetWorld, recomputeStats, buildingAt, buildingBeds, isFree, inBounds } from "./world.ts";
export { applyIntent, step, drainEvents, snapshot, hashState, buildingAtCell } from "./rules.ts";
export { SAVE_VERSION, toSave, fromSave } from "./save.ts";

export type { World, Building, BuildingPhase, GameEvent } from "./world.ts";
export type { Intent, Snapshot } from "./rules.ts";
export type { SaveData } from "./save.ts";
export * from "./config.ts";
