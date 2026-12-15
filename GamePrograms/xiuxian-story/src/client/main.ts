/**
 * client · 入口
 *
 * 定位：把四层粘起来，不含规则也不碰渲染细节。
 *   kernel 推进世界 → present 生成视图数据 → canvas 画背景、hud 写对话界面。
 *
 * 剧本来自 `public/data/story.json`（由剧本编辑器写）：启动时 fetch → applyStory。
 * 存档走 server（`/api/save`），与 xiuxian-path 同一套约定。
 */
import {
    DT,
    MAX_FRAME_DT,
    STORY_URL,
    applyIntent,
    applyStory,
    captureSave,
    createWorld,
    drainEvents,
    restoreSave,
    snapshot,
    step,
} from "../kernel/index.ts";
import type { SaveData } from "../kernel/index.ts";
import { Presenter } from "../present/presenter.ts";
import { createScene } from "../render/canvas.ts";
import { createHud } from "../render/hud.ts";
import { createInput } from "./input.ts";
import "../render/hud.css";

const canvas = document.querySelector<HTMLCanvasElement>("#bg");
if (!canvas) throw new Error("缺少背景画布 #bg");

const scene = createScene(canvas);
const presenter = new Presenter();

let width = 0;
let height = 0;

function resize(): void {
    width = window.innerWidth;
    height = window.innerHeight;
    scene.resize(width, height);
}

window.addEventListener("resize", resize);
resize();

// ---- 世界与界面 ----
const world = createWorld();

const hud = createHud({
    onAdvance() {
        applyIntent(world, { type: "advance" });
    },
    onChoose(index) {
        applyIntent(world, { type: "choose", index });
    },
    onRestart() {
        applyIntent(world, { type: "restart" });
    },
});

const input = createInput({
    onAdvance: () => applyIntent(world, { type: "advance" }),
    onChoose: (index) => applyIntent(world, { type: "choose", index }),
});

// 点对话框 = 继续（选项自己有点击事件，不会冒泡到这里）。
document.querySelector("#stage")?.addEventListener("pointerdown", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest(".choice") || target.closest(".ending")) return;
    applyIntent(world, { type: "advance" });
});

/** 存档节流与提示。 */
let lastSaveAt = 0;
let saving = false;

async function load(): Promise<void> {
    try {
        const story = await readJson<unknown>(STORY_URL);
        applyStory(world, story);
    } catch (error) {
        showFatal(`剧本加载失败：${error instanceof Error ? error.message : String(error)}`);
        return;
    }

    // 尝试读档：读不到/不兼容就从头开始（不拦着玩）。
    try {
        const saved = await readJson<SaveData | null>("/api/save", true);
        if (saved) {
            const result = restoreSave(world, saved);
            if (!result.ok) console.warn("[存档]", result.reason);
        }
    } catch (error) {
        console.warn("[存档] 读取失败，从头开始", error);
    }

    requestAnimationFrame(loop);
}

async function readJson<T>(url: string, allow404 = false): Promise<T> {
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (allow404 && response.status === 404) return null as T;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
}

/** 自动存档：有改动且过了间隔就写。 */
function maybeSave(): void {
    if (saving || !world.saveDirty) return;
    if (world.time - lastSaveAt < 2.5) return;

    lastSaveAt = world.time;
    saving = true;
    world.saveDirty = false;
    const data: SaveData = captureSave(world, Date.now());

    void fetch("/api/save", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
    })
        .then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
        })
        .catch((error: unknown) => {
            world.saveDirty = true;
            console.warn("[存档] 保存失败", error);
        })
        .finally(() => {
            saving = false;
        });
}

/** 加载失败时把错误直接放到页面上（而不是只留控制台）。 */
function showFatal(message: string): void {
    const host = document.querySelector<HTMLElement>("#ending");
    const title = document.querySelector<HTMLElement>("#ending-title");
    const text = document.querySelector<HTMLElement>("#ending-text");
    if (!host || !title || !text) return;
    host.hidden = false;
    title.textContent = "剧本加载失败";
    text.textContent = message;
}

/** 主循环：固定步长推进打字机，渲染一帧。 */
let accumulator = 0;
let previous = performance.now();

function loop(now: number): void {
    const dt = Math.min((now - previous) / 1000, MAX_FRAME_DT);
    previous = now;

    input.read();
    accumulator += dt;
    while (accumulator >= DT) {
        step(world, DT);
        accumulator -= DT;
    }

    drainEvents(world);
    const vm = presenter.frame(snapshot(world), world);
    scene.render(vm);
    hud.update(vm);
    maybeSave();

    requestAnimationFrame(loop);
}

void load();
