/**
 * client · 输入采集（键盘）
 *
 * 定位：鼠标的点选与拖动由 DOM 行自己处理（事件源就在 render 层），
 *       这里只收**键盘**这类全局输入，翻译成编辑意图的原料。
 *
 * 键位：↑/↓ 微调 1 个 step；Tab / Shift+Tab 切字段；Esc 取消选中。
 */
import type { FieldState } from "../kernel/index.ts";

export interface InputFrame {
    /** Tab 要切到哪个字段（id）；undefined 表示本帧没按 Tab。 */
    cycle: { direction: 1 | -1 } | undefined;
    /** ↑/↓ 的步数。 */
    adjust: number | null;
    /** Esc：取消选中。 */
    clear: boolean;
}

export interface InputHandle {
    read(): InputFrame;
    dispose(): void;
}

/**
 * @param fields   当前字段表（Tab 顺序要用）
 * @param selected 当前选中 id
 */
export function createInput(fields: () => FieldState[], selected: () => string | null): InputHandle {
    let cycle: { direction: 1 | -1 } | undefined;
    let adjust: number | null = null;
    let clear = false;

    const onKeyDown = (event: KeyboardEvent): void => {
        // 焦点在输入框里时不抢键（将来加文本框时也安全）。
        const tag = (event.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;

        switch (event.key) {
            case "ArrowUp":
                event.preventDefault();
                if (selected()) adjust = 1;
                return;
            case "ArrowDown":
                event.preventDefault();
                if (selected()) adjust = -1;
                return;
            case "Tab": {
                event.preventDefault();
                if (fields().length === 0) return;
                cycle = { direction: event.shiftKey ? -1 : 1 };
                return;
            }
            case "Escape":
                clear = true;
                return;
        }
    };

    window.addEventListener("keydown", onKeyDown);

    function read(): InputFrame {
        const frame: InputFrame = { cycle, adjust, clear };
        cycle = undefined;
        adjust = null;
        clear = false;
        return frame;
    }

    function dispose(): void {
        window.removeEventListener("keydown", onKeyDown);
    }

    return { read, dispose };
}

/** Tab 循环的落点：从当前选中往后（或往前）走一格，没选中就从头开始。 */
export function nextFieldId(fields: FieldState[], selected: string | null, direction: 1 | -1): string | null {
    if (fields.length === 0) return null;
    const at = fields.findIndex((field) => field.def.id === selected);
    const index = at < 0 ? (direction === 1 ? 0 : fields.length - 1) : (at + direction + fields.length) % fields.length;
    return fields[index].def.id;
}
