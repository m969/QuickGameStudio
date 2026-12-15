/**
 * kernel · 编辑规则
 *
 * 定位：编辑器玩法里"世界会变化"的唯一入口。
 *   applyIntent  选中 / 调值 / 重置 / 标记已保存
 *   step         只推进表现时钟（编辑逻辑不依赖时间）
 *   snapshot     给表现层的浅视图
 *   hashState    摘要，用于"是否改过"的判定与调试
 *
 * 规则本身很短：把值夹在字段区间内、按 step 吸附、改过就置 dirty。
 * 复杂的是表现层怎么把这些字段摆到 3D 场景里。
 */
import type { Intent, World } from "./world.ts";

/** 把值夹到区间并按 step 吸附到网格上，避免拖出 3.7000000000000006 这种数。 */
export function quantize(world: World, id: string, value: number): number {
    const field = world.fields.find((item) => item.def.id === id);
    if (!field) return value;

    const { min, max, step } = field.def;
    const clamped = Math.min(Math.max(value, min), max);
    const snapped = Math.round(clamped / step) * step;
    // 保留小数位数，消除浮点噪声（0.5 的倍数最多两位）。
    return Math.round(snapped * 1000) / 1000;
}

/** 应用一条意图。 */
export function applyIntent(world: World, intent: Intent): void {
    switch (intent.type) {
        case "select":
            world.selected = intent.id;
            return;
        case "adjust": {
            const field = world.fields.find((item) => item.def.id === intent.id);
            if (!field) return;
            const next = quantize(world, intent.id, field.value + intent.delta * field.def.step);
            if (next === field.value) return;
            field.value = next;
            world.dirty = true;
            world.selected = intent.id;
            return;
        }
        case "set": {
            const field = world.fields.find((item) => item.def.id === intent.id);
            if (!field) return;
            const next = quantize(world, intent.id, intent.value);
            if (next === field.value) return;
            field.value = next;
            world.dirty = true;
            return;
        }
        case "reset": {
            // 重置到游戏内核的默认值：由 client 重新 createWorld 后替换，这里只清标记。
            world.dirty = false;
            return;
        }
        case "markSaved":
            world.dirty = false;
            return;
    }
}

/** 推进表现时钟（编辑逻辑本身不需要时间）。 */
export function step(world: World, dt: number): void {
    world.time += dt;
    world.ticks += 1;
}

/** 浅视图：拷贝字段数组，避免表现层持有内部引用。 */
export function snapshot(world: World) {
    return {
        fields: world.fields.map((field) => ({ def: field.def, value: field.value })),
        selected: world.selected,
        dirty: world.dirty,
        time: world.time,
    };
}

/** 状态摘要：字段值 + 选中，用来判断"这一帧有没有变化"。 */
export function hashState(world: World): string {
    const text = JSON.stringify({
        v: world.fields.map((field) => field.value),
        s: world.selected,
        d: world.dirty,
    });

    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}
