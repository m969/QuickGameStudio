/**
 * kernel · 层入口
 *
 * 定位：五层架构里下层对上层的唯一出口。上层只 import 本文件，不深入层内具体模块，
 *       这样层内换文件（拆 rules、换数据结构）不会牵动上层。
 *
 * 契约（TEMPLATE-SPEC §4）：本文件必须导出下面六个函数。
 */
export { createWorld, addPlayer, removePlayer, resetRound, chooseSpawn, clampToArena } from "./world.ts";
export { applyIntent, parseIntent, step, drainEvents, snapshot, hashState, hasLineOfSight } from "./rules.ts";

export type {
    World,
    GameEvent,
    Phase,
    PlayerState,
    BulletState,
    InputState,
    AimRay,
    ProjectileKind,
    ZoneKind,
    ZoneState,
    Vec2,
} from "./world.ts";
export type { Intent, Snapshot, SnapshotPlayer, SnapshotBullet } from "./rules.ts";
export * from "./config.ts";
