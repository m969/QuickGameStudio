/**
 * client · 装配层
 *
 * 定位：把内核、表现层、渲染层接起来，处理唯一的外部副作用（HTTP）。
 *       与 AssetStudio 同构：固定步长循环 → 意图 → 快照 → 视图数据 → 渲染。
 */
import * as kernel from "../kernel/index.ts";
import { Presenter } from "../present/presenter.ts";
import { createHud } from "../render/hud.ts";
import { createMapScene } from "../render/map.ts";
import "../render/hud.css";

/** 固定步长：编辑器只推进表现时钟，取 60Hz 与游戏一致。 */
const DT = 1 / 60;

async function request<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    const body: unknown = await response.json();

    if (!response.ok) {
        const message =
            typeof body === "object" && body !== null && "error" in body && typeof body.error === "string"
                ? body.error
                : `本地服务返回 HTTP ${response.status}`;
        throw new Error(message);
    }

    return body as T;
}

const world = kernel.createWorld();
const presenter = new Presenter();

function say(kind: "ok" | "error", text: string): void {
    kernel.applyIntent(world, { type: "status", status: { kind, text } });
}

function describe(error: unknown): string {
    return error instanceof Error ? error.message : "发生未知错误";
}

const hud = createHud({
    onField(path, value) {
        kernel.applyIntent(world, { type: "setField", path, value });
    },
    onSection(id) {
        kernel.applyIntent(world, { type: "section", id });
    },
    onSave() {
        void save();
    },
    onExport() {
        void exportConfig();
    },
    onDismissStatus() {
        kernel.applyIntent(world, { type: "status", status: null });
    },
});

// 3D 地图：hud 提供容器，这里建画布并交给 map 层。
const canvas = document.createElement("canvas");
hud.mapHost().append(canvas);
const scene = createMapScene(canvas);

function fitMap(): void {
    const host = hud.mapHost();
    scene.resize(Math.max(host.clientWidth, 1), Math.max(host.clientHeight, 1));
}

new ResizeObserver(fitMap).observe(hud.mapHost());
fitMap();

/** 读配置。 */
async function load(): Promise<void> {
    try {
        const config = await request<kernel.WorldConfigDocument>("/api/world-config");
        kernel.applyIntent(world, { type: "loaded", config });
    } catch (error) {
        world.loaded = true;
        say("error", `读取配置失败：${describe(error)}`);
    }
}

/** 保存当前 draft。 */
async function save(): Promise<void> {
    const draft = world.draft;
    if (!draft) return;

    kernel.applyIntent(world, { type: "busy", busy: "save" });
    try {
        const saved = await request<kernel.WorldConfigDocument>("/api/world-config", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(draft),
        });
        kernel.applyIntent(world, { type: "saved", config: saved });
        say("ok", "配置已保存到独立工程的数据目录");
    } catch (error) {
        say("error", `保存失败：${describe(error)}`);
    } finally {
        kernel.applyIntent(world, { type: "busy", busy: null });
    }
}

/**
 * 导出运行时配置。
 * 先保存再导出：导出读的是磁盘文件，不先落盘就会把旧值导出去。
 */
async function exportConfig(): Promise<void> {
    kernel.applyIntent(world, { type: "busy", busy: "export" });
    try {
        if (world.dirty && world.draft) {
            const saved = await request<kernel.WorldConfigDocument>("/api/world-config", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(world.draft),
            });
            kernel.applyIntent(world, { type: "saved", config: saved });
        }

        const result = await request<{ path: string }>("/api/world-config/export", { method: "POST" });
        say("ok", `已导出 ${result.path}`);
    } catch (error) {
        say("error", `导出失败：${describe(error)}`);
    } finally {
        kernel.applyIntent(world, { type: "busy", busy: null });
    }
}

// ---- 主循环 ----
let accumulator = 0;
let previous = performance.now();

function frame(now: number): void {
    const elapsed = Math.min((now - previous) / 1000, 0.25);
    previous = now;
    accumulator += elapsed;

    while (accumulator >= DT) {
        kernel.step(world, DT);
        accumulator -= DT;
    }

    try {
        const vm = presenter.frame(kernel.snapshot(world));
        hud.update(vm);
        scene.render(vm);
    } catch (error) {
        // 单帧出错不该冻住界面。
        console.error("[studio] 渲染出错", error);
    }

    requestAnimationFrame(frame);
}

void load();
requestAnimationFrame(frame);
