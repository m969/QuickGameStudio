/**
 * client · 入口（StoryStudio）
 *
 * 定位：把内核、表现层、界面接起来，处理 HTTP（读/存剧本）。
 *   kernel 状态 → Presenter → hud 写 DOM；界面回调翻成 intent。
 *
 * 保存走 PUT /api/story（Vite 中间件）：写盘前由中间件用游戏内核校验，
 * 不通过的剧本不会写进游戏工程。
 */
import { applyIntent, createEditorState, nodeFromForm } from "../kernel/index.ts";
import type { NodeForm } from "../kernel/index.ts";
import { Presenter } from "../present/presenter.ts";
import { createHud } from "../render/hud.ts";
import "../render/hud.css";

const state = createEditorState();
const presenter = new Presenter();

function say(kind: "ok" | "error", text: string): void {
    applyIntent(state, { type: "status", status: { kind, text } });
}

/** 表单 → 节点：在 client 解析迷你语法（解析在 kernel/syntax.ts）。 */
function submitForm(form: NodeForm): void {
    const parsed = nodeFromForm(form);
    if (!parsed.ok) {
        hud.setError(parsed.error);
        return;
    }
    applyIntent(state, { type: "setNode", id: form.id, node: parsed.value });
}

let hud = createHud({
    onSelect(id) {
        applyIntent(state, { type: "select", id });
    },
    onAddNode() {
        applyIntent(state, { type: "addNode" });
    },
    onRemoveNode(id) {
        applyIntent(state, { type: "removeNode", id });
    },
    onFormChange(form) {
        submitForm(form);
    },
    onFormError(message) {
        say("error", message);
    },
    onPreviewChoose(index) {
        applyIntent(state, { type: "preview", intent: { type: "choose", index } });
    },
    onPreviewAdvance() {
        applyIntent(state, { type: "preview", intent: { type: "advance" } });
    },
    onPreviewReset() {
        applyIntent(state, { type: "resetPreview" });
    },
    onSave() {
        void save();
    },
    onReload() {
        void load();
    },
});

/** 读剧本文件。 */
async function load(): Promise<void> {
    applyIntent(state, { type: "busy", busy: "load" });
    try {
        const response = await fetch("/api/story", { headers: { Accept: "application/json" } });
        const body: unknown = await response.json();
        if (!response.ok) throw new Error(readError(body, response.status));
        applyIntent(state, { type: "loaded", story: body as never });
        say("ok", "已读取游戏工程的剧本");
    } catch (error) {
        say("error", `读取失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
        applyIntent(state, { type: "busy", busy: null });
    }
}

/** 保存剧本：PUT 给中间件，由它校验 + 写盘。 */
async function save(): Promise<void> {
    if (!state.story) return;
    applyIntent(state, { type: "busy", busy: "save" });
    try {
        const response = await fetch("/api/story", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(state.story),
        });
        const body: unknown = await response.json();
        if (!response.ok) throw new Error(readError(body, response.status));
        applyIntent(state, { type: "saved", story: state.story });
        say("ok", "已保存到游戏工程 public/data/story.json");
    } catch (error) {
        say("error", `保存失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
        applyIntent(state, { type: "busy", busy: null });
    }
}

function readError(body: unknown, status: number): string {
    if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") {
        return body.error;
    }
    return `HTTP ${status}`;
}

/** 主循环：状态 → 视图 → 界面。编辑器没有固定步长需求，用 rAF 驱动渲染即可。 */
function loop(): void {
    const vm = presenter.frame(state);
    hud.update(vm);
    state.time += 1 / 60;
    requestAnimationFrame(loop);
}

void load();
requestAnimationFrame(loop);
