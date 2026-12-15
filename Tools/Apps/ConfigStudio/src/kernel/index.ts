/**
 * kernel · 层入口
 *
 * 定位：下层对上层的唯一出口。上层只 import 本文件。
 */
export {
    ValidationError,
    cloneConfig,
    isRecord,
    numberInRange,
    validateWorldConfig,
    type Cost,
    type Point2,
    type WorldConfigDocument,
} from "./model.ts";
export { SECTIONS, readPath, writePath, type FieldSpec, type SectionSpec } from "./schema.ts";
export { commit, createWorld, setConfig, type StatusMessage, type World } from "./world.ts";
export { applyIntent, hashState, snapshot, step, type Intent } from "./rules.ts";
