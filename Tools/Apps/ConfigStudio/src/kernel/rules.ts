/**
 * kernel · 编辑规则
 *
 * 定位：唯一允许改世界的入口。所有界面操作翻成意图，这里统一处理。
 *       字段编辑走 schema 的点路径，所以"改哪个字段"这件事只在一个地方发生。
 */
import { cloneConfig, type WorldConfigDocument } from "./model.ts";
import { writePath } from "./schema.ts";
import { commit, setConfig, type StatusMessage, type World } from "./world.ts";

/** 外部意图。 */
export type Intent =
    | { type: "loaded"; config: WorldConfigDocument }
    | { type: "setField"; path: string; value: number | string }
    | { type: "section"; id: string }
    | { type: "saved"; config: WorldConfigDocument }
    | { type: "busy"; busy: World["busy"] }
    | { type: "status"; status: StatusMessage | null };

/** 应用一条意图。没有 draft 时字段编辑静默忽略（界面不会在加载前发这些）。 */
export function applyIntent(world: World, intent: Intent): void {
    switch (intent.type) {
        case "loaded":
            setConfig(world, intent.config);
            return;
        case "setField":
            if (!world.draft) return;
            writePath(world.draft, intent.path, intent.value);
            world.dirty = true;
            // 新的编辑动作让旧提示过期，避免误读成"刚保存过"。
            world.status = null;
            return;
        case "section":
            world.activeSection = intent.id;
            return;
        case "saved":
            commit(world, intent.config);
            return;
        case "busy":
            world.busy = intent.busy;
            return;
        case "status":
            world.status = intent.status;
            return;
    }
}

/** 推进表现时钟。 */
export function step(world: World, dt: number): void {
    world.time += dt;
    world.ticks += 1;
}

/** 浅视图：draft 深拷贝，避免表现层持有内部引用。 */
export function snapshot(world: World) {
    return {
        config: world.config ? cloneConfig(world.config) : null,
        draft: world.draft ? cloneConfig(world.draft) : null,
        loaded: world.loaded,
        dirty: world.dirty,
        busy: world.busy,
        status: world.status,
        activeSection: world.activeSection,
        time: world.time,
    };
}

/** 摘要：调试用（这一帧到底变没变）。 */
export function hashState(world: World): string {
    const text = JSON.stringify({ d: world.dirty, c: world.draft, s: world.activeSection });

    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}
