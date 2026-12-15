/**
 * kernel · 层入口
 *
 * 定位：下层对上层的唯一出口。client / present / server 只 import 本文件。
 */
export {
    AUTOSAVE_SECONDS,
    BAG_SLOTS,
    DEATH,
    DROP,
    DT,
    ENEMIES,
    ENEMY,
    EQUIP_SLOT_LABELS,
    ITEMS,
    LOG_MAX,
    MAP_SIZE,
    MAX_FRAME_DT,
    MEDITATE,
    PLAYER,
    QUESTS,
    REALMS,
    TICK_HZ,
    enemyDef,
    itemDef,
    type EnemyDef,
    type EquipSlot,
    type ItemDef,
    type ItemKind,
    type QuestDef,
    type QuestGoal,
    type RealmDef,
    type Reward,
    type Stats,
} from "./config.ts";
export {
    addLog,
    clampToMap,
    createPlayer,
    createWorld,
    emptyInventory,
    emptyQuests,
    nextId,
    respawn,
    spawnEnemy,
    type DropState,
    type EnemyState,
    type GameEvent,
    type InputState,
    type ItemStack,
    type LogEntry,
    type PlayerState,
    type QuestState,
    type Vec2,
    type World,
} from "./world.ts";
export { addItem, countItem, isBagFull, takeFromSlot, unequipToBag } from "./items.ts";
export { baseStats, damageAgainst, recomputeStats, statsBreakdown, type StatsBreakdown } from "./stats.ts";
export {
    applyEventToQuests,
    currentProgress,
    goalCount,
    goalText,
    isUnlocked,
    questDef,
    questStatus,
    refreshRealmQuests,
    type QuestStatus,
} from "./quests.ts";
export { grantRewards, type GrantResult } from "./rewards.ts";
export { applyIntent, drainEvents, hashState, snapshot, step, type Intent, type Snapshot } from "./rules.ts";
export { SAVE_VERSION, captureSave, restoreSave, type RestoreResult, type SaveData } from "./save.ts";
export { makeRng, rngNext, rngRange, type Rng } from "./rng.ts";
