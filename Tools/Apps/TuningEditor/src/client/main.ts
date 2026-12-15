/**
 * client · 入口
 *
 * 定位：把四层粘起来。kernel 推进编辑状态 → present 生成视图 → render 写 DOM。
 *       与游戏工程同构：固定步长累加器、快照驱动、输入转 intent；区别只在于
 *       渲染层没有 3D 场景（游戏是 scene + hud，这里只有 hud）。
 */
import {
    applyIntent,
    createWorld,
    loadTuning,
    snapshot,
    step,
    toTuning,
} from "../kernel/index.ts";
import { DT, MAX_FRAME_DT, type Tuning } from "@game-kernel/config";
import { Presenter } from "../present/presenter.ts";
import { createUi } from "../render/hud.ts";
import { createInput, nextFieldId } from "./input.ts";
import "../render/hud.css";

const world = createWorld();
const presenter = new Presenter();

/** 悬停字段（由 DOM 行的 pointerenter/leave 提供）。 */
let hovered: string | null = null;

const ui = createUi({
    onSelect: (id) => applyIntent(world, { type: "select", id }),
    onAdjust: (id, steps) => applyIntent(world, { type: "adjust", id, delta: steps }),
    onHover: (id) => {
        hovered = id;
    },
    onSave: () => {
        void save();
    },
    onReload: () => {
        void load();
    },
    onReset: () => {
        resetToDefaults();
    },
});

const input = createInput(
    () => world.fields,
    () => world.selected
);

/** 读目标工程的 tuning.json；读不到就保持内核默认值。 */
async function load(): Promise<void> {
    try {
        const response = await fetch("/api/tuning", { cache: "no-store" });
        const data = (await response.json()) as Tuning | null;
        if (!data) {
            ui.setStatus("文件不存在，显示内核默认值");
            return;
        }
        loadTuning(world, data);
        ui.setStatus("已读取 tuning.json");
    } catch (error) {
        ui.setStatus(`读取失败：${(error as Error).message}`);
    }
}

/** 保存：世界导出成 Tuning，交给 server 层写盘。 */
async function save(): Promise<void> {
    ui.setStatus("保存中…");
    try {
        const response = await fetch("/api/tuning", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(toTuning(world), null, 2),
        });
        const result = (await response.json()) as { ok?: boolean; file?: string; error?: string };
        if (!response.ok || !result.ok) throw new Error(result.error ?? String(response.status));

        applyIntent(world, { type: "markSaved" });
        ui.setStatus(`已写入 ${result.file}`);
    } catch (error) {
        ui.setStatus(`保存失败：${(error as Error).message}`);
    }
}

/** 恢复游戏内核的默认值（重建世界，字段表不变）。 */
function resetToDefaults(): void {
    const fresh = createWorld();
    world.fields = fresh.fields;
    world.selected = fresh.selected;
    world.dirty = true;
    ui.setStatus("已恢复内核默认值（未保存）");
}

/** 主循环：固定步长推进编辑世界，渲染与界面每帧刷新。 */
let last = performance.now();
let acc = 0;

function loop(now: number): void {
    const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
    last = now;

    const frame = input.read();

    if (frame.cycle) {
        const next = nextFieldId(world.fields, world.selected, frame.cycle.direction);
        if (next) applyIntent(world, { type: "select", id: next });
    }
    if (frame.adjust !== null && world.selected) {
        applyIntent(world, { type: "adjust", id: world.selected, delta: frame.adjust });
    }
    if (frame.clear) applyIntent(world, { type: "select", id: null });

    acc += dt;
    while (acc >= DT) {
        step(world, DT);
        acc -= DT;
    }

    ui.update(presenter.frame(snapshot(world), { hovered }));

    requestAnimationFrame(loop);
}

void load().then(() => {
    requestAnimationFrame(loop);
});
