/**
 * render · 剧本工作台界面（三栏：节点列表 / 节点表单 / 校验 + 试玩）
 *
 * 定位：DOM 部分的唯一落点。只把 ViewModel 里的值写进元素——
 *       表单里的"条件/效果"是迷你语法文本，解析在 kernel/syntax.ts，界面不解析。
 *
 * 关键实现：表单只在"结构变了"（换节点、增减选项、切换是否结局）时重建，
 *          普通打字只回写值——否则每敲一个字就会重建输入框、光标被踢走。
 */
import type { NodeForm } from "../kernel/index.ts";
import type { ViewModel } from "../present/presenter.ts";

export interface HudCallbacks {
    onSelect(id: string): void;
    onAddNode(): void;
    onRemoveNode(id: string): void;
    /** 表单变了：交出表单数据，由 client 转成 StoryNode 后发 intent。 */
    onFormChange(form: NodeForm): void;
    onFormError(message: string): void;
    onSave(): void;
    onReload(): void;
    onPreviewChoose(index: number): void;
    onPreviewAdvance(): void;
    onPreviewReset(): void;
}

export interface HudHandle {
    update(vm: ViewModel): void;
    /** client 在校验/语法出错时把提示显示在右上角。 */
    setError(message: string): void;
}

export function createHud(callbacks: HudCallbacks, doc: Document = document): HudHandle {
    const storyTitle = must(doc, "#story-title");
    const storyMeta = must(doc, "#story-meta");
    const status = must(doc, "#status");
    const saveButton = must<HTMLButtonElement>(doc, "#save");
    const reloadButton = must<HTMLButtonElement>(doc, "#reload");
    const addNodeButton = must<HTMLButtonElement>(doc, "#add-node");
    const removeNodeButton = must<HTMLButtonElement>(doc, "#remove-node");
    const nodeList = must(doc, "#node-list");
    const varList = must(doc, "#var-list");
    const formTitle = must(doc, "#form-title");
    const formBody = must(doc, "#form-body");
    const report = must(doc, "#report");
    const preview = must(doc, "#preview");
    const previewReset = must<HTMLButtonElement>(doc, "#preview-reset");

    saveButton.addEventListener("click", () => callbacks.onSave());
    reloadButton.addEventListener("click", () => callbacks.onReload());
    addNodeButton.addEventListener("click", () => callbacks.onAddNode());
    previewReset.addEventListener("click", () => callbacks.onPreviewReset());
    removeNodeButton.addEventListener("click", () => {
        const id = currentForm?.id;
        if (id) callbacks.onRemoveNode(id);
    });

    /** 当前表单数据（从 DOM 收集）与结构指纹。 */
    let currentForm: NodeForm | null = null;
    let structureKey = "";
    let shownSections = "";
    let shownVars = "";
    let shownReport = "";
    let shownPreview = "";
    let shownMeta = "";
    let shownDirty: boolean | null = null;
    let shownBusy: string | null = null;

    /** 表单控件的引用（重建时重建，打字时只读写值）。 */
    const inputs: {
        chapter?: HTMLSelectElement;
        speaker?: HTMLInputElement;
        text?: HTMLTextAreaElement;
        ending?: HTMLInputElement;
        endingTitle?: HTMLInputElement;
        next?: HTMLInputElement;
        choices: Array<{
            text: HTMLInputElement;
            ifText: HTMLInputElement;
            req: HTMLInputElement;
            effectsText: HTMLTextAreaElement;
            next: HTMLInputElement;
        }>;
    } = { choices: [] };

    function collectForm(): NodeForm | null {
        if (!currentForm) return null;
        const form: NodeForm = {
            id: currentForm.id,
            chapter: inputs.chapter?.value ?? currentForm.chapter,
            speaker: inputs.speaker?.value ?? "",
            text: inputs.text?.value ?? "",
            next: inputs.next?.value ?? "",
            ending: inputs.ending?.checked ?? false,
            endingTitle: inputs.endingTitle?.value ?? "",
            choices: inputs.choices.map((choice) => ({
                text: choice.text.value,
                ifText: choice.ifText.value,
                req: choice.req.value,
                effectsText: choice.effectsText.value,
                next: choice.next.value,
            })),
        };
        currentForm = form;
        return form;
    }

    /** 表单里任何控件变了：收集 → 回调（client 会解析并派发）。 */
    function emitChange(): void {
        const form = collectForm();
        if (form) callbacks.onFormChange(form);
    }

    function update(vm: ViewModel): void {
        // 顶栏
        const meta = `${vm.storyTitle || "（未读取）"} · 起始 ${vm.startId || "—"}`;
        if (meta !== shownMeta) {
            shownMeta = meta;
            storyMeta.textContent = meta;
        }
        if (vm.dirty !== shownDirty) {
            shownDirty = vm.dirty;
            storyTitle.textContent = `剧本工作台${vm.dirty ? " · 未保存" : ""}`;
            saveButton.disabled = !vm.dirty || vm.busy !== null;
        }
        if (shownBusy !== vm.busy) {
            shownBusy = vm.busy;
            saveButton.textContent = vm.busy === "save" ? "保存中…" : "保存到游戏工程";
        }
        status.textContent = vm.status?.text ?? "";
        status.className = vm.status ? `status ${vm.status.kind}` : "status";

        syncNodeList(vm);
        syncVars(vm);
        syncForm(vm);
        syncReport(vm);
        syncPreview(vm);
    }

    function syncNodeList(vm: ViewModel): void {
        const key = vm.sections.map((s) => `${s.id}:${s.nodes.map((n) => `${n.id}${n.selected ? "*" : ""}${n.reachable ? "" : "!"}`).join(",")}`).join("|");
        if (key === shownSections) return;
        shownSections = key;

        nodeList.textContent = "";
        for (const section of vm.sections) {
            const head = doc.createElement("div");
            head.className = "node-section";
            head.textContent = section.title;
            nodeList.append(head);

            for (const node of section.nodes) {
                const row = doc.createElement("button");
                row.type = "button";
                row.className = `node-row${node.selected ? " selected" : ""}${node.reachable ? "" : " unreachable"}`;
                const type = doc.createElement("span");
                type.className = `node-type type-${node.type}`;
                type.textContent = node.type === "ending" ? "终" : node.type === "choice" ? "选" : "文";
                const id = doc.createElement("span");
                id.className = "node-id";
                id.textContent = node.id;
                row.append(type, id);
                if (!node.reachable) {
                    const warn = doc.createElement("span");
                    warn.className = "node-warn";
                    warn.textContent = "不可达";
                    row.append(warn);
                }
                row.addEventListener("click", () => callbacks.onSelect(node.id));
                nodeList.append(row);
            }
        }
    }

    function syncVars(vm: ViewModel): void {
        const key = vm.vars.map((v) => `${v.name}:${v.label}:${v.initial}:${v.min}:${v.max}`).join("|");
        if (key === shownVars) return;
        shownVars = key;

        varList.textContent = "";
        for (const item of vm.vars) {
            const row = doc.createElement("div");
            row.className = "var-row";
            row.textContent = `${item.label}（${item.name}）初始 ${item.initial}，范围 ${item.min}~${item.max}`;
            varList.append(row);
        }
    }

    function syncForm(vm: ViewModel): void {
        const form = vm.form;
        removeNodeButton.disabled = !form || form.id === vm.startId;
        if (!form) {
            if (structureKey !== "") {
                structureKey = "";
                formTitle.textContent = "节点编辑";
                formBody.textContent = "在左侧选一个节点";
                inputs.chapter = undefined;
                inputs.speaker = undefined;
                inputs.text = undefined;
                inputs.ending = undefined;
                inputs.endingTitle = undefined;
                inputs.next = undefined;
                inputs.choices = [];
                currentForm = null;
            }
            return;
        }

        const key = `${form.id}|${form.ending}|${form.choices.length}|${vm.sections.map((s) => s.id).join(",")}`;
        if (key !== structureKey) {
            structureKey = key;
            buildForm(form, vm);
        } else {
            patchForm(form);
        }
        currentForm = form;
        formTitle.textContent = `节点 ${form.id}`;
    }

    /** 结构变了：整块重建。 */
    function buildForm(form: NodeForm, vm: ViewModel): void {
        formBody.textContent = "";
        inputs.choices = [];

        inputs.chapter = fieldSelect(formBody, "章节", vm.sections.map((s) => ({ value: s.id, label: s.title })), form.chapter, emitChange);
        inputs.speaker = fieldInput(formBody, "说话人", form.speaker, emitChange);
        inputs.text = fieldTextarea(formBody, "正文", form.text, emitChange);
        inputs.ending = fieldCheckbox(formBody, "这是结局节点", form.ending, emitChange);
        inputs.endingTitle = fieldInput(formBody, "结局标题", form.endingTitle, emitChange);
        inputs.next = fieldInput(formBody, "下一节点（无选项时生效）", form.next, emitChange);

        const choicesBox = doc.createElement("div");
        choicesBox.className = "choices-box";
        const head = doc.createElement("div");
        head.className = "choices-head";
        const title = doc.createElement("span");
        title.textContent = "选项（留空则不作为选择节点）";
        const addChoice = doc.createElement("button");
        addChoice.type = "button";
        addChoice.textContent = "+ 选项";
        addChoice.addEventListener("click", () => {
            const current = collectForm();
            if (!current) return;
            current.choices.push({ text: "新选项", ifText: "", req: "", effectsText: "", next: "" });
            callbacks.onFormChange(current);
        });
        head.append(title, addChoice);
        choicesBox.append(head);

        form.choices.forEach((choice, index) => choicesBox.append(buildChoiceBlock(choice, index)));
        formBody.append(choicesBox);
    }

    function buildChoiceBlock(choice: NodeForm["choices"][number], index: number): HTMLElement {
        const box = doc.createElement("div");
        box.className = "choice-block";

        const head = doc.createElement("div");
        head.className = "choice-head";
        const title = doc.createElement("span");
        title.textContent = `选项 ${index + 1}`;
        const remove = doc.createElement("button");
        remove.type = "button";
        remove.textContent = "移除";
        remove.addEventListener("click", () => {
            const current = collectForm();
            if (!current) return;
            current.choices.splice(index, 1);
            callbacks.onFormChange(current);
        });
        head.append(title, remove);
        box.append(head);

        const text = fieldInput(box, "文本", choice.text, emitChange);
        const ifText = fieldInput(box, "条件（如 dao >= 7 / flag greed / !flag greed）", choice.ifText, emitChange);
        const req = fieldInput(box, "条件不满足时的提示（可空，自动生成）", choice.req, emitChange);
        const effectsText = fieldTextarea(box, "效果（每行一条：dao +2 / flag greed）", choice.effectsText, emitChange, 2);
        const next = fieldInput(box, "去向节点", choice.next, emitChange);

        inputs.choices.push({ text, ifText, req, effectsText, next });
        return box;
    }

    /** 结构没变：只回写值（正在编辑的输入框不碰，避免光标被踢走）。 */
    function patchForm(form: NodeForm): void {
        const setValue = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | undefined, value: string): void => {
            if (!el) return;
            if (doc.activeElement === el) return;
            if (el.value !== value) el.value = value;
        };
        setValue(inputs.chapter, form.chapter);
        setValue(inputs.speaker, form.speaker);
        setValue(inputs.text, form.text);
        setValue(inputs.next, form.next);
        setValue(inputs.endingTitle, form.endingTitle);
        if (inputs.ending && doc.activeElement !== inputs.ending) inputs.ending.checked = form.ending;
        form.choices.forEach((choice, index) => {
            const node = inputs.choices[index];
            if (!node) return;
            setValue(node.text, choice.text);
            setValue(node.ifText, choice.ifText);
            setValue(node.req, choice.req);
            setValue(node.effectsText, choice.effectsText);
            setValue(node.next, choice.next);
        });
    }

    function syncReport(vm: ViewModel): void {
        const key = JSON.stringify(vm.report);
        if (key === shownReport) return;
        shownReport = key;

        report.textContent = "";
        if (vm.report.errors.length === 0 && vm.report.warnings.length === 0) {
            const ok = doc.createElement("p");
            ok.className = "report-ok";
            ok.textContent = "✔ 校验通过";
            report.append(ok);
            return;
        }
        for (const error of vm.report.errors) {
            const row = doc.createElement("p");
            row.className = "report-error";
            row.textContent = `✘ ${error}`;
            report.append(row);
        }
        for (const warning of vm.report.warnings) {
            const row = doc.createElement("p");
            row.className = "report-warn";
            row.textContent = `! ${warning}`;
            report.append(row);
        }
    }

    function syncPreview(vm: ViewModel): void {
        const view = vm.preview;
        if (!view) {
            if (shownPreview !== "none") {
                shownPreview = "none";
                preview.textContent = "";
                const hint = doc.createElement("p");
                hint.className = "preview-hint";
                hint.textContent = vm.report.errors.length > 0 ? "校验通过后才能试玩" : "还没有可试玩的剧本";
                preview.append(hint);
            }
            return;
        }

        const key = JSON.stringify(view);
        if (key === shownPreview) return;
        shownPreview = key;

        preview.textContent = "";

        const vars = doc.createElement("div");
        vars.className = "preview-vars";
        for (const item of view.vars) {
            const chip = doc.createElement("span");
            chip.className = "preview-var";
            chip.textContent = `${item.label} ${item.value}`;
            vars.append(chip);
        }
        preview.append(vars);

        const speaker = doc.createElement("div");
        speaker.className = "preview-speaker";
        speaker.textContent = view.speaker || "旁白";
        preview.append(speaker);

        const text = doc.createElement("p");
        text.className = "preview-text";
        text.textContent = view.ending ? view.ending.text : view.text;
        preview.append(text);

        if (view.ending) {
            const ending = doc.createElement("div");
            ending.className = "preview-ending";
            ending.textContent = `结局 · ${view.ending.title}`;
            preview.append(ending);
            return;
        }

        if (view.choices.length > 0) {
            for (const choice of view.choices) {
                const button = doc.createElement("button");
                button.type = "button";
                button.className = `preview-choice${choice.enabled ? "" : " disabled"}`;
                button.disabled = !choice.enabled;
                button.textContent = choice.req && !choice.enabled ? `${choice.text}（${choice.req}）` : choice.text;
                button.addEventListener("click", () => callbacks.onPreviewChoose(choice.index));
                preview.append(button);
            }
        } else {
            const next = doc.createElement("button");
            next.type = "button";
            next.className = "preview-choice";
            next.textContent = "继续 →";
            next.addEventListener("click", () => callbacks.onPreviewAdvance());
            preview.append(next);
        }
    }

    return {
        update,
        setError(message: string) {
            status.textContent = message;
            status.className = "status error";
        },
    };
}

/** 表单小控件：标签 + 单行输入。 */
function fieldInput(parent: HTMLElement, label: string, value: string, onChange: () => void): HTMLInputElement {
    const wrap = document.createElement("label");
    wrap.className = "field";
    const span = document.createElement("span");
    span.textContent = label;
    const input = document.createElement("input");
    input.value = value;
    input.addEventListener("input", onChange);
    wrap.append(span, input);
    parent.append(wrap);
    return input;
}

function fieldTextarea(parent: HTMLElement, label: string, value: string, onChange: () => void, rows = 3): HTMLTextAreaElement {
    const wrap = document.createElement("label");
    wrap.className = "field";
    const span = document.createElement("span");
    span.textContent = label;
    const area = document.createElement("textarea");
    area.rows = rows;
    area.value = value;
    area.addEventListener("input", onChange);
    wrap.append(span, area);
    parent.append(wrap);
    return area;
}

function fieldCheckbox(parent: HTMLElement, label: string, checked: boolean, onChange: () => void): HTMLInputElement {
    const wrap = document.createElement("label");
    wrap.className = "field field-check";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = checked;
    input.addEventListener("change", onChange);
    const span = document.createElement("span");
    span.textContent = label;
    wrap.append(input, span);
    parent.append(wrap);
    return input;
}

function fieldSelect(
    parent: HTMLElement,
    label: string,
    options: Array<{ value: string; label: string }>,
    value: string,
    onChange: () => void
): HTMLSelectElement {
    const wrap = document.createElement("label");
    wrap.className = "field";
    const span = document.createElement("span");
    span.textContent = label;
    const select = document.createElement("select");
    for (const option of options) {
        const el = document.createElement("option");
        el.value = option.value;
        el.textContent = option.label;
        select.append(el);
    }
    select.value = value;
    select.addEventListener("change", onChange);
    wrap.append(span, select);
    parent.append(wrap);
    return select;
}

function must<T extends HTMLElement>(doc: Document, selector: string): T {
    const element = doc.querySelector<T>(selector);
    if (!element) throw new Error(`界面缺少元素：${selector}`);
    return element;
}
