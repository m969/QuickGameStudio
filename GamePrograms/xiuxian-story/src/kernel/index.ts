/**
 * kernel · 层入口
 *
 * 定位：下层对上层的唯一出口。client / present / server 以及剧本编辑器（走 @game-kernel 别名）只 import 本文件。
 */
export { DT, HISTORY_MAX, MAX_FRAME_DT, SAVE_VERSION, STORY_URL, TICK_HZ, TYPE_SPEED } from "./config.ts";
export {
    StoryError,
    parseStory,
    validateStory,
    type Chapter,
    type Choice,
    type Condition,
    type Effect,
    type Story,
    type StoryNode,
    type StoryReport,
    type VarDef,
} from "./script.ts";
export {
    currentNode,
    createWorld,
    fullText,
    fullyRevealed,
    interpolate,
    revealedText,
    varValue,
    type GameEvent,
    type HistoryEntry,
    type Phase,
    type World,
} from "./world.ts";
export {
    applyEffects,
    applyIntent,
    applyStory,
    createStoryWorld,
    describeCondition,
    drainEvents,
    evalCondition,
    hashState,
    isChoiceEnabled,
    requirementText,
    resetRun,
    snapshot,
    step,
    type Intent,
    type Snapshot,
} from "./rules.ts";
export { captureSave, restoreSave, type RestoreResult, type SaveData } from "./save.ts";
