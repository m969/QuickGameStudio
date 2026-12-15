/**
 * kernel · 层入口
 *
 * 定位：五层架构里下层对上层的唯一出口。上层只 import 本文件，不深入层内具体模块。
 *
 * 契约（TEMPLATE-SPEC §4）：必须导出 createWorld / applyIntent / step /
 * drainEvents / snapshot / hashState 六个函数。
 */
export { createWorld, resetWorld, createPlayer, addPlayer, removePlayer, clampToArena, distance, inCone, canBeHit, ARENA } from "./world.ts";
export { applyIntent, step, drainEvents, snapshot, hashState, stopPlayer, moveTo, ROUND_LIMIT, SKILLS } from "./rules.ts";

export type { World, PlayerState, BossState, BossAction, HazardState, GameEvent, Phase, Vec2 } from "./world.ts";
export type { Intent, Snapshot } from "./rules.ts";
export * from "./config.ts";
