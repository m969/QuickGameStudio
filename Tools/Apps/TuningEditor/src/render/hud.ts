/**
 * render · 界面
 *
 * 定位：DOM 部分的唯一落点（模板里 render 层有两半：scene 画 3D、hud 写 DOM）。
 *       编辑器没有 3D 内容，所以只保留 hud 这一半——**同一层，同一套 update(vm) 写法**。
 *
 * 布局：顶部读数 / 中间分组列表（每行一条数值条）/ 底部操作条。
 * 数值条宽度 = 数值在区间里的占比，替代 3D 柱高：一眼看出哪个参数被调高了。
 *
 * 输入：createUi(callbacks) —— 点行、拖动调值、按钮都回调给 client
 * 输出：ui.update(vm) 每帧同步
 */
import type { GroupView, RowView, ViewModel } from "../present/presenter.ts";

/** 拖多少像素算一个 step。 */
const PIXELS_PER_STEP = 8;

export interface UiCallbacks {
    /** 点中某一行（选中它）。 */
    onSelect(id: string): void;
    /** 在某行上拖动：正数加、负数减（单位是 step）。 */
    onAdjust(id: string, steps: number): void;
    /** 指针移动（用于悬停高亮），null 表示离开列表。 */
    onHover(id: string | null): void;
    onSave(): void;
    onReload(): void;
    onReset(): void;
}

export interface UiHandle {
    update(vm: ViewModel): void;
    setStatus(text: string): void;
}

export function createUi(callbacks: UiCallbacks, doc: Document = document): UiHandle {
    const list = doc.querySelector("#list") as HTMLElement;
    const nameEl = doc.querySelector("#hud-name") as HTMLElement;
    const valueEl = doc.querySelector("#hud-value") as HTMLElement;
    const rangeEl = doc.querySelector("#hud-range") as HTMLElement;
    const dirtyEl = doc.querySelector("#hud-dirty") as HTMLElement;
    const statusEl = doc.querySelector("#status") as HTMLElement;

    (doc.querySelector("#save") as HTMLButtonElement).addEventListener("click", () => callbacks.onSave());
    (doc.querySelector("#reload") as HTMLButtonElement).addEventListener("click", () => callbacks.onReload());
    (doc.querySelector("#reset") as HTMLButtonElement).addEventListener("click", () => callbacks.onReset());

    /**
     * 行节点池：按字段建一次，之后只改文本/宽度/类名。
     * key 是字段 id，分组标题单独建。
     */
    interface RowNode {
        root: HTMLElement;
        fill: HTMLElement;
        value: HTMLElement;
        label: HTMLElement;
    }
    const rowNodes = new Map<string, RowNode>();
    const groupNodes = new Map<string, HTMLElement>();

    /** 给一行绑定点选/拖动/悬停。 */
    function bindRow(node: RowNode, id: string): void {
        let pressed = false;
        let dragging = false;
        let anchor = 0;
        let lastPos = 0;

        const onPointerDown = (event: PointerEvent): void => {
            pressed = true;
            dragging = false;
            // 横向或纵向都能拖：取两者里位移更大的那个方向，手感更宽容。
            anchor = event.clientX + event.clientY;
            lastPos = anchor;
            node.root.setPointerCapture(event.pointerId);
            callbacks.onSelect(id);
        };

        const onPointerMove = (event: PointerEvent): void => {
            if (!pressed) return;
            const position = event.clientX + event.clientY;
            const delta = position - lastPos;
            const pixelsPerStep = PIXELS_PER_STEP * 2;

            if (!dragging && Math.abs(position - anchor) >= 4) dragging = true;
            if (!dragging) return;

            const steps = Math.trunc(delta / pixelsPerStep);
            if (steps !== 0) {
                callbacks.onAdjust(id, steps);
                lastPos += steps * pixelsPerStep;
            }
        };

        const onPointerUp = (): void => {
            pressed = false;
            dragging = false;
        };

        node.root.addEventListener("pointerdown", onPointerDown);
        node.root.addEventListener("pointermove", onPointerMove);
        node.root.addEventListener("pointerup", onPointerUp);
        node.root.addEventListener("pointercancel", onPointerUp);
        node.root.addEventListener("pointerenter", () => callbacks.onHover(id));
        node.root.addEventListener("pointerleave", () => callbacks.onHover(null));
    }

    /** 建一行（只在第一次见到这个字段时执行）。 */
    function ensureRow(field: RowView): RowNode {
        const existing = rowNodes.get(field.id);
        if (existing) return existing;

        const root = doc.createElement("button");
        root.type = "button";
        root.className = "row";
        root.dataset.id = field.id;

        const label = doc.createElement("span");
        label.className = "row-label";

        const track = doc.createElement("span");
        track.className = "row-track";
        const fill = doc.createElement("span");
        fill.className = "row-fill";
        track.append(fill);

        const value = doc.createElement("span");
        value.className = "row-value";

        root.append(label, track, value);
        const node: RowNode = { root, fill, value, label };
        bindRow(node, field.id);
        rowNodes.set(field.id, node);
        return node;
    }

    const shown = { name: "", value: "", range: "", dirty: null as boolean | null };

    function update(vm: ViewModel): void {
        // 分组标题与行：按视图数据的顺序摆放；已有节点复用，新字段才创建。
        for (const group of vm.groups) {
            let header = groupNodes.get(group.name);
            if (!header) {
                header = doc.createElement("h2");
                header.className = "group";
                header.textContent = group.name;
                groupNodes.set(group.name, header);
            }

            if (header.parentElement !== list) list.append(header);

            for (const field of group.rows) {
                const node = ensureRow(field);
                if (node.root.parentElement !== list) list.append(node.root);

                if (node.label.textContent !== field.label) node.label.textContent = field.label;
                if (node.value.textContent !== field.text) node.value.textContent = field.text;
                node.fill.style.width = `${Math.round(field.ratio * 100)}%`;
                node.root.classList.toggle("selected", field.selected);
                node.root.classList.toggle("hovered", field.hovered);
            }
        }

        if (shown.name !== vm.hud.selectedLabel) {
            shown.name = vm.hud.selectedLabel;
            nameEl.textContent = vm.hud.selectedLabel;
        }
        if (shown.value !== vm.hud.selectedValue) {
            shown.value = vm.hud.selectedValue;
            valueEl.textContent = vm.hud.selectedValue;
        }
        if (shown.range !== vm.hud.selectedRange) {
            shown.range = vm.hud.selectedRange;
            rangeEl.textContent = vm.hud.selectedRange;
        }
        if (shown.dirty !== vm.hud.dirty) {
            shown.dirty = vm.hud.dirty;
            dirtyEl.textContent = vm.hud.dirty ? "未保存" : "已同步";
            dirtyEl.classList.toggle("dirty", vm.hud.dirty);
        }
    }

    function setStatus(text: string): void {
        statusEl.textContent = text;
    }

    return { update, setStatus };
}

/** 分组顺序给测试/调试用（与 present 的分组名一致）。 */
export function groupOrder(vm: ViewModel): string[] {
    return vm.groups.map((group: GroupView) => group.name);
}
