/**
 * render · 界面（三栏：资源列表 / 3D 预览 / 检查器）
 *
 * 定位：DOM 部分的唯一落点（render 层的另一半是 scene.ts 画 3D）。
 *       沿用原工具的 class 名，样式直接复用 App.css（改名为 hud.css），
 *       这样"改造结构"不会顺手把视觉也推翻。
 *
 * 输入：createHud(callbacks) —— 选中、搜索、筛选、改字段、上传、保存、导出
 * 输出：hud.update(vm) 每帧同步；hud.setPreviewCanvas(canvas) 让 client 挂载 3D 视口
 */
import type { InspectorView, ListRowView, ViewModel } from "../present/presenter.ts";

export interface HudCallbacks {
    onSelect(id: string): void;
    onSearch(keyword: string): void;
    onFilter(filter: "all" | "character" | "weapon"): void;
    onName(value: string): void;
    onTags(value: string): void;
    onPose(value: string): void;
    onVector(field: string, axis: string, value: number): void;
    onUpload(file: File): void;
    onSave(): void;
    onExport(): void;
    onDismissStatus(): void;
}

export interface HudHandle {
    update(vm: ViewModel): void;
    /** 3D 预览的画布由 client 创建后挂进来，hud 只提供容器。 */
    previewHost(): HTMLElement;
}

/** 一组向量输入（位置/旋转/缩放）的 DOM。 */
interface VectorNode {
    field: string;
    axes: Map<string, HTMLInputElement>;
}

export function createHud(callbacks: HudCallbacks, doc: Document = document): HudHandle {
    const listHost = doc.querySelector("#asset-list-items") as HTMLElement;
    const searchInput = doc.querySelector("#search") as HTMLInputElement;
    const countLabel = doc.querySelector("#asset-count") as HTMLElement;
    const saveState = doc.querySelector("#save-state") as HTMLElement;
    const saveDot = doc.querySelector("#save-dot") as HTMLElement;
    const saveButton = doc.querySelector("#save") as HTMLButtonElement;
    const exportButton = doc.querySelector("#export") as HTMLButtonElement;
    const inspectorHost = doc.querySelector("#inspector-body") as HTMLElement;
    const inspectorEmpty = doc.querySelector("#inspector-empty") as HTMLElement;
    const typePill = doc.querySelector("#type-pill") as HTMLElement;
    const breadcrumbKind = doc.querySelector("#breadcrumb-kind") as HTMLElement;
    const breadcrumbName = doc.querySelector("#breadcrumb-name") as HTMLElement;
    const previewTitle = doc.querySelector("#preview-title") as HTMLElement;
    const previewHost = doc.querySelector("#preview-canvas") as HTMLElement;
    const statusHost = doc.querySelector("#status-line") as HTMLElement;
    const statusText = statusHost.querySelector("span") as HTMLElement;
    const modelName = doc.createElement("strong");
    const modelPath = doc.createElement("span");

    // 上传控件：按钮在检查器里，file input 隐藏在后面（选中文件后立刻清空 value）。
    const uploadLabel = doc.createElement("span");
    uploadLabel.textContent = "导入 GLB 模型";
    const uploadButton = doc.createElement("button");
    uploadButton.type = "button";
    uploadButton.className = "button button-upload";
    uploadButton.append(uploadLabel);
    const uploadInput = doc.createElement("input");
    uploadInput.type = "file";
    uploadInput.accept = ".glb,model/gltf-binary";
    uploadInput.hidden = true;
    uploadButton.append(uploadInput);

    // ---- 静态控件：搜索、筛选、上传、按钮 ----
    searchInput.addEventListener("input", () => callbacks.onSearch(searchInput.value));

    for (const button of Array.from(doc.querySelectorAll<HTMLButtonElement>("[data-filter]"))) {
        button.addEventListener("click", () => callbacks.onFilter(button.dataset.filter as "all" | "character" | "weapon"));
    }

    uploadButton.addEventListener("click", () => uploadInput.click());
    uploadInput.addEventListener("change", () => {
        const file = uploadInput.files?.[0];
        if (file) callbacks.onUpload(file);
        // 清空 value，否则连续选同一个文件不会再触发 change。
        uploadInput.value = "";
    });

    saveButton.addEventListener("click", () => callbacks.onSave());
    exportButton.addEventListener("click", () => callbacks.onExport());
    (doc.querySelector("#status-close") as HTMLButtonElement).addEventListener("click", () => callbacks.onDismissStatus());

    // ---- 检查器表单：一次性建好，之后只填值（字段结构是固定的） ----
    const nameInput = doc.createElement("input");
    nameInput.maxLength = 80;
    nameInput.addEventListener("input", () => callbacks.onName(nameInput.value));

    const tagsInput = doc.createElement("input");
    tagsInput.addEventListener("input", () => callbacks.onTags(tagsInput.value));

    const poseInput = doc.createElement("input");
    poseInput.addEventListener("input", () => callbacks.onPose(poseInput.value));

    const vectorNodes: VectorNode[] = [];
    const vectorHost = doc.createElement("div");
    vectorHost.className = "vector-groups";

    for (const meta of [
        { field: "position", label: "位置", step: 0.1 },
        { field: "rotationDeg", label: "旋转 °", step: 5 },
        { field: "scale", label: "缩放", step: 0.05 },
    ]) {
        const group = doc.createElement("div");
        group.className = "vector-field";

        const label = doc.createElement("span");
        label.className = "vector-label";
        label.textContent = meta.label;
        group.append(label);

        const axes = new Map<string, HTMLInputElement>();
        for (const axis of ["x", "y", "z"] as const) {
            const wrap = doc.createElement("label");
            wrap.className = `axis-input axis-${axis}`;
            const tag = doc.createElement("span");
            tag.textContent = axis.toUpperCase();
            const input = doc.createElement("input");
            input.type = "number";
            input.step = String(meta.step);
            input.ariaLabel = `${meta.label} ${axis.toUpperCase()}`;
            input.addEventListener("input", () => {
                const value = Number(input.value);
                if (Number.isFinite(value)) callbacks.onVector(meta.field, axis, value);
            });
            wrap.append(tag, input);
            group.append(wrap);
            axes.set(axis, input);
        }

        vectorHost.append(group);
        vectorNodes.push({ field: meta.field, axes });
    }

    // 组装检查器内容：基本信息 → 模型 → 展示变换
    const basic = section("基本信息", [
        field("显示名称", nameInput),
        field("资源 ID", readonlyInput()),
        field("标签（逗号分隔）", tagsInput),
    ]);

    const modelSection = section("模型资源", [
        makeModelRow(modelName, modelPath),
        uploadButton,
        hint("支持 100 MB 以内的单文件 GLB；原始源文件请另行归档。"),
        field("姿势标识", poseInput),
    ]);

    const transformSection = section("展示变换", [vectorHost]);

    inspectorHost.append(basic, modelSection, transformSection);

    /** 检查器里那个只读的资源 ID 输入框。 */
    const idInput = basic.querySelector(".readonly-field") as HTMLInputElement;

    // ---- 列表与提示 ----
    const rowNodes = new Map<string, HTMLButtonElement>();
    const shown = {
        dirty: null as boolean | null,
        busy: null as string | null,
        statusText: "",
        statusKind: "",
        selectedId: null as string | null,
        filter: "" as string,
        count: -1,
    };

    function update(vm: ViewModel): void {
        // 列表：按视图顺序摆放；行节点按 id 复用。
        for (const row of vm.rows) {
            let node = rowNodes.get(row.id);
            if (!node) {
                node = createRow(row, callbacks.onSelect);
                rowNodes.set(row.id, node);
            }
            node.classList.toggle("selected", row.selected);
            // 行里是文本快照，改名之后要同步（否则列表还显示旧名字）。
            const title = node.querySelector("strong");
            if (title && title.textContent !== row.name) title.textContent = row.name;
            const meta = node.querySelector(".asset-row-copy span");
            const metaText = `${row.typeLabel} · ${row.id}`;
            if (meta && meta.textContent !== metaText) meta.textContent = metaText;
            const ready = node.querySelector(".asset-ready, .asset-placeholder");
            if (ready) {
                ready.className = row.hasModel ? "asset-ready" : "asset-placeholder";
                ready.textContent = row.hasModel ? "●" : "◌";
            }
        }

        // 重新排一次顺序（filter/search 会让可见集合变化）。
        const order = vm.rows.map((row) => rowNodes.get(row.id)!).filter(Boolean);
        for (const node of order) listHost.append(node);
        for (const [id, node] of rowNodes) {
            if (!vm.rows.some((row) => row.id === id)) node.hidden = true;
            else node.hidden = false;
        }

        if (shown.count !== vm.rows.length) {
            shown.count = vm.rows.length;
            countLabel.textContent = `${vm.rows.length} 个资源`;
        }
        if (vm.search !== searchInput.value) searchInput.value = vm.search;
        if (shown.filter !== vm.filter) {
            shown.filter = vm.filter;
            for (const button of Array.from(doc.querySelectorAll<HTMLButtonElement>("[data-filter]"))) {
                button.classList.toggle("active", button.dataset.filter === vm.filter);
            }
        }

        // 检查器
        const inspector = vm.inspector;
        inspectorEmpty.hidden = inspector !== null;
        inspectorHost.hidden = inspector === null;
        if (inspector) syncInspector(inspector, idInput, nameInput, tagsInput, poseInput, vectorNodes);
        typePill.textContent = inspector?.typeLabel ?? "—";
        typePill.hidden = inspector === null;

        breadcrumbKind.textContent = inspector?.typeLabel ?? "工作台";
        breadcrumbName.textContent = inspector?.name ?? "";
        breadcrumbName.hidden = inspector === null;
        previewTitle.textContent = vm.previewName;

        // 模型行
        modelName.textContent = inspector?.modelPath ? "model.glb" : "尚未绑定模型";
        modelPath.textContent = inspector?.modelPath ?? "当前使用程序化预览";
        uploadLabel.textContent = vm.busy === "upload" ? "处理中…" : "导入 GLB 模型";

        // 保存态与按钮
        if (shown.dirty !== vm.dirty) {
            shown.dirty = vm.dirty;
            saveState.textContent = vm.dirty ? "未保存" : "已同步";
            saveDot.classList.toggle("unsaved", vm.dirty);
            saveButton.disabled = !vm.dirty || vm.busy !== null;
        }
        if (shown.busy !== vm.busy) {
            shown.busy = vm.busy;
            saveButton.textContent = vm.busy === "save" ? "保存中…" : "保存更改";
            exportButton.disabled = vm.busy !== null;
            uploadButton.disabled = vm.busy === "upload";
        }

        // 状态提示
        const text = vm.status?.text ?? "";
        const kind = vm.status?.kind ?? "";
        if (shown.statusText !== text || shown.statusKind !== kind) {
            shown.statusText = text;
            shown.statusKind = kind;
            statusText.textContent = text;
            statusHost.className = text ? (kind === "error" ? "toast error-toast" : "toast success-toast") : "toast";
            statusHost.hidden = !text;
        }
    }

    return { update, previewHost: () => previewHost };
}

/** 检查器里的一组"标题 + 控件"。 */
function section(title: string, children: HTMLElement[]): HTMLElement {
    const wrap = document.createElement("section");
    wrap.className = "property-section";

    const heading = document.createElement("div");
    heading.className = "section-title";
    heading.textContent = title;
    wrap.append(heading);

    for (const child of children) wrap.append(child);
    return wrap;
}

/** 一行灰色说明文字。 */
function hint(text: string): HTMLElement {
    const node = document.createElement("p");
    node.className = "field-hint";
    node.textContent = text;
    return node;
}

/** 一个带标签的表单字段。 */
function field(labelText: string, control: HTMLElement): HTMLElement {
    const label = document.createElement("label");
    label.className = "field";
    const span = document.createElement("span");
    span.textContent = labelText;
    label.append(span, control);
    return label;
}

function readonlyInput(): HTMLInputElement {
    const input = document.createElement("input");
    input.readOnly = true;
    input.className = "readonly-field";
    return input;
}

/** 模型文件那一行（不随每帧重建，所以单独建一次）。 */
function makeModelRow(name: HTMLElement, path: HTMLElement): HTMLElement {
    const row = document.createElement("div");
    row.className = "model-file-row";

    const indicator = document.createElement("div");
    indicator.className = "file-indicator";
    indicator.textContent = "3D";

    const copy = document.createElement("div");
    copy.className = "file-copy";
    name.id = "model-name";
    path.id = "model-path";
    copy.append(name, path);

    row.append(indicator, copy);
    return row;
}

/** 建一行资源（点击选中）。 */
function createRow(row: ListRowView, onSelect: (id: string) => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "asset-row";
    button.dataset.id = row.id;

    const thumb = document.createElement("span");
    thumb.className = `asset-thumb ${row.type}`;
    thumb.ariaHidden = "true";
    thumb.textContent = row.type === "character" ? "◉" : "✦";

    const copy = document.createElement("span");
    copy.className = "asset-row-copy";
    const name = document.createElement("strong");
    name.textContent = row.name;
    const meta = document.createElement("span");
    meta.textContent = `${row.typeLabel} · ${row.id}`;
    copy.append(name, meta);

    const ready = document.createElement("span");
    ready.className = row.hasModel ? "asset-ready" : "asset-placeholder";
    ready.textContent = row.hasModel ? "●" : "◌";

    button.append(thumb, copy, ready);
    button.addEventListener("click", () => onSelect(row.id));
    return button;
}

/** 把检查器的值同步进控件（值没变就不碰，否则会打断正在输入的光标）。 */
function syncInspector(
    inspector: InspectorView,
    idInput: HTMLInputElement,
    nameInput: HTMLInputElement,
    tagsInput: HTMLInputElement,
    poseInput: HTMLInputElement,
    vectorNodes: VectorNode[]
): void {
    if (idInput.value !== inspector.id) idInput.value = inspector.id;
    if (nameInput.value !== inspector.name) nameInput.value = inspector.name;
    if (tagsInput.value !== inspector.tagsText) tagsInput.value = inspector.tagsText;
    if (poseInput.value !== inspector.pose) poseInput.value = inspector.pose;

    for (const group of inspector.vectors) {
        const node = vectorNodes.find((item) => item.field === group.field);
        if (!node) continue;
        for (const axis of group.axes) {
            const input = node.axes.get(String(axis.axis));
            if (!input) continue;
            const text = String(axis.value);
            if (input.value !== text) input.value = text;
        }
    }
}
