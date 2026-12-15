/**
 * render · 界面（左侧分类导航 + 地图预览 + 参数表单）
 *
 * 定位：DOM 部分的唯一落点（另一半是 map.ts 画 3D）。
 *       表单**由字段表生成**：每一帧只同步值与合法性，不重建 DOM——
 *       所以改字段不会打断正在输入的光标。
 *
 * 沿用原工具的 class 名，样式直接复用 App.css（改名为 hud.css）。
 */
import type { ViewModel } from "../present/presenter.ts";

export interface HudCallbacks {
    onField(path: string, value: number | string): void;
    onSection(id: string): void;
    onSave(): void;
    onExport(): void;
    onDismissStatus(): void;
}

export interface HudHandle {
    update(vm: ViewModel): void;
    /** 3D 画布由 client 创建后挂进来。 */
    mapHost(): HTMLElement;
}

/** 一个输入框及其元数据。 */
interface FieldNode {
    input: HTMLInputElement;
    kind: "number" | "text" | "code";
}

export function createHud(callbacks: HudCallbacks, doc: Document = document): HudHandle {
    const settingsHost = doc.querySelector("#settings-body") as HTMLElement;
    const emptyState = doc.querySelector("#empty-state") as HTMLElement;
    const settingsPanel = doc.querySelector("#settings-panel") as HTMLElement;
    const previewPanel = doc.querySelector("#preview-panel") as HTMLElement;
    const mapHost = doc.querySelector("#map-canvas") as HTMLElement;
    const previewError = doc.querySelector("#preview-error") as HTMLElement;
    const previewName = doc.querySelector("#preview-name") as HTMLElement;
    const sizeText = doc.querySelector("#size-text") as HTMLElement;
    const configId = doc.querySelector("#config-id") as HTMLElement;
    const saveState = doc.querySelector("#save-state") as HTMLElement;
    const saveDot = doc.querySelector("#save-dot") as HTMLElement;
    const saveButton = doc.querySelector("#save") as HTMLButtonElement;
    const exportButton = doc.querySelector("#export") as HTMLButtonElement;
    const statusHost = doc.querySelector("#status-line") as HTMLElement;
    const statusText = statusHost.querySelector("span") as HTMLElement;

    statusHost.querySelector("button")!.addEventListener("click", () => callbacks.onDismissStatus());

    saveButton.addEventListener("click", () => callbacks.onSave());
    exportButton.addEventListener("click", () => callbacks.onExport());

    for (const link of Array.from(doc.querySelectorAll<HTMLAnchorElement>("[data-section]"))) {
        link.addEventListener("click", (event) => {
            event.preventDefault();
            const id = link.dataset.section!;
            callbacks.onSection(id);
            // 用瞬时滚动：平滑滚动在低帧率环境会半途停住，跳转类操作不需要动画。
            doc.getElementById(id)?.scrollIntoView({ block: "start" });
        });
    }

    /** 字段节点：path → 输入框。首次拿到 sections 时建好。 */
    const nodes = new Map<string, FieldNode>();
    let built = false;

    /** 上一次写进 DOM 的值，避免每帧覆盖用户的输入。 */
    const shown = new Map<string, string>();

    function build(sections: ViewModel["sections"]): void {
        settingsHost.textContent = "";

        for (const section of sections) {
            const wrap = doc.createElement("section");
            wrap.className = "config-section";
            wrap.id = section.id;

            const title = doc.createElement("h2");
            title.textContent = section.title;
            wrap.append(title);

            const fields = doc.createElement("div");
            fields.className = "fields";

            for (const field of section.fields) {
                const label = doc.createElement("label");
                label.className = "field";

                const caption = doc.createElement("span");
                caption.textContent = field.label;

                const input = doc.createElement("input");
                if (field.kind === "number") {
                    input.type = "number";
                    input.step = String(field.step);
                    input.min = String(field.min);
                    input.max = String(field.max);
                }
                input.addEventListener("input", () => {
                    if (field.kind === "number") {
                        // 清空即 NaN：present 会把它标成不合法，保存按钮随之禁用。
                        const raw = input.value.trim();
                        callbacks.onField(field.path, raw === "" ? Number.NaN : input.valueAsNumber);
                    } else {
                        callbacks.onField(field.path, input.value);
                    }
                });

                label.append(caption, input);
                fields.append(label);
                nodes.set(field.path, { input, kind: field.kind });
            }

            wrap.append(fields);
            settingsHost.append(wrap);
        }

        built = true;
    }

    function update(vm: ViewModel): void {
        if (!vm.loaded) {
            emptyState.hidden = false;
            emptyState.textContent = "正在读取配置…";
            settingsPanel.hidden = true;
            previewPanel.hidden = true;
            return;
        }

        if (!vm.sections.length) {
            emptyState.hidden = false;
            emptyState.textContent = "配置不可用";
            settingsPanel.hidden = true;
            previewPanel.hidden = true;
            return;
        }

        emptyState.hidden = true;
        settingsPanel.hidden = false;
        previewPanel.hidden = false;

        if (!built) build(vm.sections);

        // 值同步：只有外部值真的变了才写，避免打断输入。
        let invalid = false;
        for (const section of vm.sections) {
            for (const field of section.fields) {
                const node = nodes.get(field.path);
                if (!node) continue;

                const text = String(field.value);
                if (shown.get(field.path) !== text && node.input.value !== text) {
                    node.input.value = text;
                }
                shown.set(field.path, text);

                node.input.classList.toggle("invalid", field.invalid);
                if (field.invalid) invalid = true;
            }
        }

        previewName.textContent = vm.previewName;
        sizeText.textContent = vm.sizeText;
        configId.textContent = vm.id;

        // 地图不可用时盖一层提示（3D 层会保留上一帧画面）。
        const mapBroken = !vm.map || !vm.map.valid;
        previewError.hidden = !mapBroken;
        previewError.textContent = mapBroken ? "请先输入有效的地图尺寸和坐标" : "";

        // 导航高亮
        for (const link of Array.from(doc.querySelectorAll<HTMLElement>("[data-section]"))) {
            link.classList.toggle("active", link.dataset.section === vm.activeSection);
        }

        // 保存态：不合法就锁住保存，别把 NaN 写进磁盘。
        saveState.textContent = vm.dirty ? "未保存" : "已同步";
        saveDot.classList.toggle("unsaved", vm.dirty);
        saveButton.disabled = !vm.dirty || vm.busy !== null || invalid;
        saveButton.textContent = vm.busy === "save" ? "保存中…" : "保存配置";
        exportButton.disabled = vm.busy !== null;
        exportButton.textContent = vm.busy === "export" ? "导出中…" : "导出运行时配置";

        const text = vm.status?.text ?? "";
        statusText.textContent = text;
        statusHost.className = text ? (vm.status?.kind === "error" ? "toast error-toast" : "toast success-toast") : "toast";
        statusHost.hidden = !text;
    }

    return { update, mapHost: () => mapHost };
}
