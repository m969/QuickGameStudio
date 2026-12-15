/**
 * client · 装配层
 *
 * 定位：把内核、表现层、渲染层接起来，处理唯一的外部副作用（HTTP）。
 *       结构上与游戏工程同构：一个固定步长的循环 → 意图 → 快照 → 视图数据 → 渲染。
 *
 * 与游戏的差别：编辑器的"步进"只推进表现时钟，真正的状态变化全来自用户意图；
 * 3D 预览是视口，不是玩法世界。
 */
import * as kernel from "../kernel/index.ts";
import { Presenter } from "../present/presenter.ts";
import { createHud } from "../render/hud.ts";
import { createScene } from "../render/scene.ts";
import "../render/hud.css";

/** 固定步长：编辑器的步进只用于表现时钟，取 60Hz 与游戏保持一致。 */
const DT = 1 / 60;

/** 本地资源服务的请求封装（开发时经 vite proxy，生产由同一进程托管）。 */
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

/** 出错只走一条通道：写进 world.status，由界面统一显示。 */
function say(kind: "ok" | "error", text: string): void {
    kernel.applyIntent(world, { type: "status", status: { kind, text } });
}

function describe(error: unknown): string {
    return error instanceof Error ? error.message : "发生未知错误";
}

const hud = createHud({
    onSelect(id) {
        kernel.applyIntent(world, { type: "select", id });
    },
    onSearch(keyword) {
        kernel.applyIntent(world, { type: "search", keyword });
    },
    onFilter(filter) {
        kernel.applyIntent(world, { type: "filter", filter });
    },
    onName(value) {
        kernel.applyIntent(world, { type: "editName", name: value });
    },
    onTags(value) {
        // 输入框里是逗号分隔的原始文本；空项直接丢掉，避免产生空标签。
        const tags = value
            .split(",")
            .map((tag) => tag.trim())
            .filter(Boolean);
        kernel.applyIntent(world, { type: "editTags", tags });
    },
    onPose(value) {
        kernel.applyIntent(world, { type: "editPose", pose: value });
    },
    onVector(field, axis, value) {
        kernel.applyIntent(world, {
            type: "editVector",
            field: field as keyof kernel.AssetDocument["preview"]["displayTransform"],
            axis: axis as keyof kernel.Vector3,
            value,
        });
    },
    onUpload(file) {
        void upload(file);
    },
    onSave() {
        void save();
    },
    onExport() {
        void exportManifest();
    },
    onDismissStatus() {
        kernel.applyIntent(world, { type: "status", status: null });
    },
});

// 3D 预览：hud 提供容器，这里建画布并交给 scene 层。
const canvas = document.createElement("canvas");
hud.previewHost().append(canvas);
const scene = createScene(canvas);

function fitPreview(): void {
    const host = hud.previewHost();
    const width = Math.max(host.clientWidth, 1);
    const height = Math.max(host.clientHeight, 1);
    scene.resize(width, height);
}

new ResizeObserver(fitPreview).observe(hud.previewHost());
fitPreview();

/** 读全量资源列表。 */
async function load(): Promise<void> {
    try {
        const assets = await request<kernel.AssetDocument[]>("/api/catalog");
        kernel.applyIntent(world, { type: "catalogLoaded", assets });

        // 首次加载默认选中第一个，省一次点击。
        if (!world.selectedId && assets.length > 0) {
            kernel.applyIntent(world, { type: "select", id: assets[0].id });
        }
    } catch (error) {
        world.loaded = true;
        say("error", `读取资源失败：${describe(error)}`);
    }
}

/** 保存当前 draft。 */
async function save(): Promise<void> {
    const draft = world.draft;
    if (!draft) return;

    kernel.applyIntent(world, { type: "busy", busy: "save" });
    try {
        const saved = await request<kernel.AssetDocument>(`/api/items/${encodeURIComponent(draft.id)}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(draft),
        });
        kernel.applyIntent(world, { type: "saved", document: saved });
        say("ok", `已保存 ${saved.name}`);
    } catch (error) {
        say("error", `保存失败：${describe(error)}`);
    } finally {
        kernel.applyIntent(world, { type: "busy", busy: null });
    }
}

/**
 * 上传 GLB。
 * 顺序很关键：先保存 draft（否则服务端用磁盘旧文档 + 新模型，会吃掉未保存的改动），
 * 再上传模型；上传成功后服务端已把 model 字段写进 JSON，所以本地直接标记为已同步。
 */
async function upload(file: File): Promise<void> {
    const draft = world.draft;
    if (!draft) return;

    kernel.applyIntent(world, { type: "busy", busy: "upload" });
    try {
        if (world.dirty) {
            await request<kernel.AssetDocument>(`/api/items/${encodeURIComponent(draft.id)}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(draft),
            });
        }

        const response = await fetch(`/api/models/${encodeURIComponent(draft.id)}`, {
            method: "PUT",
            headers: { "Content-Type": "model/gltf-binary" },
            body: file,
        });
        const body: unknown = await response.json();
        if (!response.ok) {
            const message =
                typeof body === "object" && body !== null && "error" in body && typeof body.error === "string"
                    ? body.error
                    : `本地服务返回 HTTP ${response.status}`;
            throw new Error(message);
        }

        kernel.applyIntent(world, { type: "modelUploaded", document: body as kernel.AssetDocument });
        say("ok", `已导入 ${file.name}`);
    } catch (error) {
        say("error", `导入失败：${describe(error)}`);
    } finally {
        kernel.applyIntent(world, { type: "busy", busy: null });
    }
}

/** 生成运行清单（导出给运行时读取的那份汇总）。 */
async function exportManifest(): Promise<void> {
    kernel.applyIntent(world, { type: "busy", busy: "export" });
    try {
        const result = await request<{ path: string; warnings: string[] }>("/api/export", { method: "POST" });
        const warn = result.warnings.length > 0 ? `；${result.warnings.length} 条提醒` : "";
        say("ok", `已生成 ${result.path}${warn}`);
    } catch (error) {
        say("error", `生成失败：${describe(error)}`);
    } finally {
        kernel.applyIntent(world, { type: "busy", busy: null });
    }
}

// ---- 主循环：固定步长推进，渲染每帧一次 ----
let accumulator = 0;
let previous = performance.now();

function frame(now: number): void {
    // 切后台回来时 dt 会很大，夹住避免一次推进一大截。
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
        // 单帧出错不应该把整个界面冻住：记一次、继续排下一帧。
        console.error("[studio] 渲染出错", error);
    }

    requestAnimationFrame(frame);
}

void load();
requestAnimationFrame(frame);
