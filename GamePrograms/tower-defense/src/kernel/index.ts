/**
 * kernel · 层入口
 *
 * 定位：五层架构里下层对上层的唯一出口。上层只 import 本文件，不深入层内具体模块，
 *       这样层内换文件（拆 rules、换数据结构）不会牵动上层。
 */
export {
    createWorld,
    resetWorld,
    towerAt,
    isPathCell,
    cellCenter,
    pointAtDistance,
    headingAtDistance,
    buildWaveSchedule,
    PATH_POINTS,
    PATH_LENGTH,
} from "./world.ts";
export { applyIntent, step, drainEvents, snapshot, hashState } from "./rules.ts";

export type { World, GameEvent, Phase, Enemy, Tower, Vec2, SpawnPoint } from "./world.ts";
export type { Intent, Snapshot, EnemySnap } from "./rules.ts";
export * from "./config.ts";
