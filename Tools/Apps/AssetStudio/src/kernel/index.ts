/**
 * kernel · 层入口
 *
 * 定位：下层对上层的唯一出口。上层只 import 本文件。
 */
export {
    ASSET_ID_PATTERN,
    KIND_LABELS,
    ValidationError,
    cloneDocument,
    emptyDocument,
    validateAssetDocument,
    type AssetDocument,
    type AssetKind,
    type Vector3,
} from "./model.ts";
export { createWorld, visibleAssets, selectAsset, setCatalog, replaceAsset, draftEmpty, type AssetFilter, type StatusMessage, type World } from "./world.ts";
export { applyIntent, step, snapshot, hashState, type Intent } from "./rules.ts";
