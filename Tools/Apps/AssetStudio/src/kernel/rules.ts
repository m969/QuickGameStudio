/**
 * kernel · 编辑规则
 *
 * 定位：唯一允许改世界的入口。界面把用户操作翻成意图，这里统一处理：
 *   选中 / 搜索 / 筛选 / 改 draft 的某个字段 / 加载完成 / 标记已保存 / 设置状态。
 *
 * 规则很薄（编辑器不是游戏），复杂的是渲染层怎么把这些状态画成三栏界面。
 */
import { cloneDocument, type AssetDocument, type Vector3 } from "./model.ts";
import { replaceAsset, selectAsset, setCatalog, type AssetFilter, type StatusMessage, type World } from "./world.ts";

/** 外部意图。 */
export type Intent =
    | { type: "select"; id: string | null }
    | { type: "filter"; filter: AssetFilter }
    | { type: "search"; keyword: string }
    | { type: "catalogLoaded"; assets: AssetDocument[] }
    | { type: "editName"; name: string }
    | { type: "editTags"; tags: string[] }
    | { type: "editPose"; pose: string }
    | { type: "editVector"; field: keyof AssetDocument["preview"]["displayTransform"]; axis: keyof Vector3; value: number }
    | { type: "modelBound"; model: string | null }
    | { type: "modelUploaded"; document: AssetDocument }
    | { type: "saved"; document: AssetDocument }
    | { type: "busy"; busy: World["busy"] }
    | { type: "status"; status: StatusMessage | null };

/** 应用一条意图。改 draft 的意图在 draft 为空时静默忽略（界面不会在未选中时发这些）。 */
export function applyIntent(world: World, intent: Intent): void {
    switch (intent.type) {
        case "select":
            selectAsset(world, intent.id);
            return;
        case "filter":
            world.filter = intent.filter;
            return;
        case "search":
            world.search = intent.keyword;
            return;
        case "catalogLoaded":
            setCatalog(world, intent.assets);
            return;
        case "editName":
            if (!world.draft) return;
            world.draft.name = intent.name;
            world.dirty = true;
            return;
        case "editTags":
            if (!world.draft) return;
            world.draft.tags = intent.tags;
            world.dirty = true;
            return;
        case "editPose":
            if (!world.draft) return;
            world.draft.preview.pose = intent.pose;
            world.dirty = true;
            return;
        case "editVector":
            if (!world.draft) return;
            world.draft.preview.displayTransform[intent.field][intent.axis] = intent.value;
            world.dirty = true;
            return;
        case "modelBound":
            if (!world.draft) return;
            world.draft.model = intent.model;
            world.modelUrl = intent.model ? `/api/models/${encodeURIComponent(world.draft.id)}?v=${Date.now()}` : null;
            world.dirty = true;
            return;
        case "saved": {
            // 模型字段变了才换预览地址；只改名字时不必重新下载 GLB。
            const previous = world.assets.find((asset) => asset.id === intent.document.id)?.model ?? null;
            replaceAsset(world, intent.document);
            world.draft = cloneDocument(intent.document);
            world.dirty = false;
            if (previous !== intent.document.model) world.modelUrl = modelUrlOf(intent.document);
            return;
        }
        case "modelUploaded":
            // 服务端已经写盘（模型 + JSON 一起），本地直接同步，强制刷新预览地址。
            replaceAsset(world, intent.document);
            world.draft = cloneDocument(intent.document);
            world.modelUrl = modelUrlOf(intent.document);
            world.dirty = false;
            return;
        case "busy":
            world.busy = intent.busy;
            return;
        case "status":
            world.status = intent.status;
            return;
    }
}

/** 预览地址：带时间戳，确保重新上传同名文件时不会被浏览器缓存。 */
function modelUrlOf(document: AssetDocument): string | null {
    return document.model ? `/api/models/${encodeURIComponent(document.id)}?v=${Date.now()}` : null;
}

/** 推进表现时钟（编辑逻辑本身不依赖时间）。 */
export function step(world: World, dt: number): void {
    world.time += dt;
    world.ticks += 1;
}

/** 浅视图：列表与 draft 都拷贝，避免表现层持有内部引用。 */
export function snapshot(world: World) {
    return {
        assets: world.assets.map((asset) => ({ ...asset })),
        selectedId: world.selectedId,
        draft: world.draft ? cloneDocument(world.draft) : null,
        filter: world.filter,
        search: world.search,
        loaded: world.loaded,
        dirty: world.dirty,
        busy: world.busy,
        status: world.status,
        modelUrl: world.modelUrl,
        time: world.time,
    };
}

/** 摘要：用于调试"这一帧有没有变化"。 */
export function hashState(world: World): string {
    const text = JSON.stringify({
        s: world.selectedId,
        d: world.dirty,
        n: world.draft?.name,
        v: world.draft?.preview.displayTransform,
        c: world.assets.length,
    });

    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}
