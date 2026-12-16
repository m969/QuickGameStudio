/**
 * kernel · 层入口
 *
 * 定位：五层架构里下层对上层的唯一出口。上层只 import 本文件，不深入层内具体模块，
 *       这样层内换文件（拆 rules、换数据结构）不会牵动上层。
 *
 * 契约（TEMPLATE-SPEC §4）：本文件必须导出下面六个函数。
 */
export { createWorld, resetWorld } from "./world.ts";
export { clampToArena, resolveArenaPosition } from "./collision.ts";
export { applyIntent, step, drainEvents, snapshot, hashState, attackRangeFor, attackHalfAngleFor } from "./rules.ts";

export type { World, GameEvent, Phase, PlayerState, ChestState, DropState, Vec2, InputState } from "./world.ts";
export type { Intent, Snapshot, PlayerView, ChestView, DropView } from "./rules.ts";
export * from "./config.ts";
export * from "./rng.ts";
