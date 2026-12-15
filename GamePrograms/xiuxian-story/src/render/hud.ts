/**
 * render · HUD（对话界面）
 *
 * 定位：DOM 部分的唯一落点（TEMPLATE-SPEC §3）。只把 ViewModel 里的显示值写进元素，
 *       不做规则判断——"可选不可选 / 为什么不可选"都是 present 算好的。
 *
 * 本作刻意用 DOM 而不是 FairyGUI：对话是大段文本 + 选项数量随剧本变化，
 * DOM 的文本排版与可访问性比 canvas UI 省事得多（xiuxian-path 已验证 FairyGUI 管线，
 * 但那边是固定布局的 HUD，这里是内容驱动的）。
 */
import type { ViewModel } from "../present/presenter.ts";

export interface HudCallbacks {
    onAdvance(): void;
    onChoose(index: number): void;
    onRestart(): void;
}

export interface HudHandle {
    update(vm: ViewModel): void;
}

export function createHud(callbacks: HudCallbacks, doc: Document = document): HudHandle {
    const title = must(doc, "#title");
    const chapter = must(doc, "#chapter");
    const varsHost = must(doc, "#vars");
    const speaker = must(doc, "#speaker");
    const text = must(doc, "#text");
    const hint = must(doc, "#hint");
    const choicesHost = must(doc, "#choices");
    const endingHost = must(doc, "#ending");
    const endingTitle = must(doc, "#ending-title");
    const endingText = must(doc, "#ending-text");
    const historyHost = must(doc, "#history");
    const historyToggle = must(doc, "#history-toggle") as HTMLButtonElement;
    const restartButton = must(doc, "#restart") as HTMLButtonElement;

    restartButton.addEventListener("click", () => callbacks.onRestart());
    // 回看面板开合是纯界面状态，不惊动内核。
    historyToggle.addEventListener("click", () => {
        historyOpen = !historyOpen;
    });

    /** 数值条节点：名字 → 元素（首次建一次）。 */
    const varNodes = new Map<string, { root: HTMLElement; fill: HTMLElement; value: HTMLElement }>();
    /** 上一帧的选择列表指纹：变了才重建 DOM，避免点击被重建打断。 */
    let shownChoices = "";
    let shownVars = "";
    let shownHistory = "";
    let historyOpen = false;

    function update(vm: ViewModel): void {
        if (title.textContent !== vm.title) title.textContent = vm.title;
        if (chapter.textContent !== vm.chapterTitle) chapter.textContent = vm.chapterTitle;

        syncVars(vm);
        syncText(vm);
        syncChoices(vm);
        syncEnding(vm);
        syncHistory(vm);

        const canClick = vm.canAdvance || !vm.complete;
        hint.textContent = vm.ending
            ? "已到结局"
            : vm.complete
              ? vm.choices.length > 0
                  ? "选择一个"
                  : "点击 / 空格 继续"
              : "点击 / 空格 跳过";
        hint.classList.toggle("dim", !canClick);
    }

    function syncVars(vm: ViewModel): void {
        const key = vm.vars.map((item) => `${item.name}:${item.value}`).join("|");
        if (key === shownVars) return;
        shownVars = key;

        for (const item of vm.vars) {
            let node = varNodes.get(item.name);
            if (!node) {
                const root = doc.createElement("div");
                root.className = "var";
                const label = doc.createElement("span");
                label.className = "var-label";
                label.textContent = item.label;
                const track = doc.createElement("div");
                track.className = "var-track";
                const fill = doc.createElement("span");
                fill.className = "var-fill";
                track.append(fill);
                const value = doc.createElement("span");
                value.className = "var-value";
                root.append(label, track, value);
                varsHost.append(root);
                node = { root, fill, value };
                varNodes.set(item.name, node);
            }
            node.value.textContent = String(item.value);
            node.fill.style.width = `${Math.round(Math.max(0, Math.min(1, item.ratio)) * 100)}%`;
            node.root.title = item.axis
                ? `${item.label}：${item.lowLabel} ⇄ ${item.highLabel}（${item.min}~${item.max}）`
                : `${item.label}（${item.min}~${item.max}）`;
        }
    }

    function syncText(vm: ViewModel): void {
        const speakerText = vm.speaker || "旁白";
        if (speaker.textContent !== speakerText) speaker.textContent = speakerText;
        speaker.classList.toggle("narrator", vm.speaker === "");

        const shown = vm.ending ? vm.ending.text : vm.text;
        if (text.textContent !== shown) text.textContent = shown;
    }

    function syncChoices(vm: ViewModel): void {
        if (vm.ending) {
            if (shownChoices !== "") {
                shownChoices = "";
                choicesHost.textContent = "";
            }
            return;
        }

        const key = vm.choices.map((choice) => `${choice.index}:${choice.enabled ? 1 : 0}:${choice.text}:${choice.req}`).join("\n");
        if (key === shownChoices) return;
        shownChoices = key;

        choicesHost.textContent = "";
        for (const choice of vm.choices) {
            const button = doc.createElement("button");
            button.type = "button";
            button.className = `choice${choice.enabled ? "" : " disabled"}`;
            button.disabled = !choice.enabled;

            const index = doc.createElement("span");
            index.className = "choice-index";
            index.textContent = String(choice.index + 1);

            const label = doc.createElement("span");
            label.className = "choice-text";
            label.textContent = choice.text;

            button.append(index, label);
            if (!choice.enabled && choice.req) {
                const req = doc.createElement("span");
                req.className = "choice-req";
                req.textContent = choice.req;
                button.append(req);
            }

            button.addEventListener("click", () => callbacks.onChoose(choice.index));
            choicesHost.append(button);
        }
    }

    function syncEnding(vm: ViewModel): void {
        // 结局时把对话框收起，避免同一段话在对话框和结局面板里各显示一次。
        const dialogue = doc.querySelector<HTMLElement>(".dialogue");
        if (dialogue) dialogue.hidden = vm.ending !== null;
        if (vm.ending) {
            endingHost.hidden = false;
            endingTitle.textContent = `结局 · ${vm.ending.title}`;
            endingText.textContent = vm.ending.text;
        } else {
            endingHost.hidden = true;
        }
    }

    function syncHistory(vm: ViewModel): void {
        historyHost.hidden = !historyOpen;
        if (!historyOpen) return;

        const key = vm.history.map((entry) => `${entry.speaker}:${entry.text}`).join("\n");
        if (key === shownHistory) return;
        shownHistory = key;

        historyHost.textContent = "";
        for (const entry of vm.history) {
            const row = doc.createElement("p");
            const who = doc.createElement("strong");
            who.textContent = entry.speaker || "旁白";
            const body = doc.createElement("span");
            body.textContent = entry.text;
            row.append(who, body);
            historyHost.append(row);
        }
        historyHost.scrollTop = historyHost.scrollHeight;
    }

    return {
        update(vm) {
            update(vm);
        },
    };
}

/** 查元素：缺了立刻报错，而不是静默什么都不显示。 */
function must<T extends HTMLElement>(doc: Document, selector: string): T {
    const element = doc.querySelector<T>(selector);
    if (!element) throw new Error(`HUD 缺少元素：${selector}`);
    return element;
}
