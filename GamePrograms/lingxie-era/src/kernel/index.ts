/**
 * kernel · 层入口
 *
 * 定位：五层架构里下层对上层的唯一出口。上层只 import 本文件，不深入层内具体模块，
 *       这样层内换文件（拆规则、换数据结构）不会牵动上层。
 *
 * 契约（TEMPLATE-SPEC §4）：本文件必须导出六个核心函数：
 *   createWorld / applyIntent / step / drainEvents / snapshot / hashState
 * 多人变体：applyIntent(world, playerId, intent) 多带一个玩家 id；parseIntent 负责服务端校验请求体。
 */
export { createWorld, addPlayer, removePlayer, resetMonster, sanitizeName } from "./world.ts";
export { applyIntent, step, drainEvents, snapshot, snapshotFor, hashState, parseIntent } from "./rules.ts";
export {
    resolveSkill,
    playerMaxHp,
    playerAttack,
    realmFor,
    grantExp,
    expRatio,
    hasModule,
} from "./skills.ts";
export { serializePlayer, parseSavedPlayer, restorePlayer } from "./save.ts";

export type {
    World,
    GameEvent,
    PlayerState,
    MonsterState,
    NodeState,
    ProjectileState,
    TideState,
    Vec2,
} from "./world.ts";
export type { Intent, Snapshot } from "./rules.ts";
export type { SkillSpec } from "./skills.ts";
export type { SavedPlayer } from "./save.ts";
export * from "./config.ts";
