/**
 * kernel · 层入口
 *
 * 定位：五层架构里下层对上层的唯一出口。上层只 import 本文件，不深入层内具体模块，
 *       这样层内换文件（拆 rules、换数据结构）不会牵动上层。
 *
 * 契约（TEMPLATE-SPEC §4）：至少导出 createWorld / applyIntent / step / drainEvents /
 *       snapshot / hashState，以及公开类型与配置。
 */
export {
    createWorld,
    resetWorld,
    addPlayer,
    removePlayer,
    findPlayer,
    spawnGrass,
    clampToArena,
    chooseSpawnPoint,
} from "./world.ts";
export { applyIntent, parseIntent, step, drainEvents, snapshot, hashState } from "./rules.ts";

export type {
    World,
    GameEvent,
    Phase,
    PlayerState,
    PlayerInput,
    ProjectileState,
    ProjectileKind,
    ZoneState,
    ZoneKind,
    GrassState,
    Vec2,
} from "./world.ts";
export type { Intent, Snapshot, SnapshotPlayer, SnapshotProjectile, SnapshotZone } from "./rules.ts";
export * from "./config.ts";
