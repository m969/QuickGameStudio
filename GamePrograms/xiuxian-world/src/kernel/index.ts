/**
 * kernel · 层入口
 *
 * 定位：五层架构里下层对上层的唯一出口。上层只 import 本文件，不深入层内具体模块，
 *       这样层内换文件（拆规则、换数据结构）不会牵动上层。
 *
 * 契约（TEMPLATE-SPEC §4）：本文件导出六个核心函数：
 *   createWorld / applyIntent / step / drainEvents / snapshot / hashState
 * 另有：snapshotFor（按观察者裁剪快照）、parseIntent（网络意图校验）、内容校验与各类型。
 */
export { createWorld, addPlayer, removePlayer, respawnMonster } from "./world.ts";
export { applyIntent, step, drainEvents, snapshot, snapshotFor, hashState, parseIntent } from "./rules.ts";
export { parseContent, validateContent } from "./content.ts";
export { serializePlayer, parseSavedPlayer, restorePlayer, SAVE_VERSION } from "./save.ts";

export {
    getMonsterDef,
    getItemDef,
    getQuestDef,
    getSkillDef,
    getNpcDef,
    getRealmDef,
} from "./content.ts";

export type {
    Content,
    ZoneDef,
    NpcDef,
    ObstacleDef,
    SpawnDef,
    ProgressionDef,
    RealmDef,
    SkillDef,
    SkillsDef,
    MonsterDef,
    MonstersDef,
    LootDef,
    ItemDef,
    ItemType,
    ItemsDef,
    QuestDef,
    QuestsDef,
    ObjectiveDef,
    RewardDef,
    Vec2,
} from "./content.ts";

export type {
    World,
    GameEvent,
    PlayerState,
    MonsterState,
    DropState,
    InputState,
    InventoryStack,
    EquipmentState,
    ActiveQuestState,
    QuestState,
} from "./world.ts";

export type { Intent, Snapshot, SelfView, PlayerPublicView, MonsterView, DropView } from "./rules.ts";

export type { SavedPlayer } from "./save.ts";

export * from "./config.ts";
export * from "./rng.ts";
export * from "./collision.ts";
export * from "./stats.ts";
export * from "./inventory.ts";
export * from "./rewards.ts";
export * from "./quests.ts";
