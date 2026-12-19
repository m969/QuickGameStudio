/**
 * client · 输入采集
 *
 * 定位：把画布上的指针事件与键盘事件转成回调，由 main 结合当前棋盘几何转成 Intent。
 *       本层不做规则判断，也不计算棋盘坐标（坐标拾取由 render 的 scene.pickCell 负责）。
 */
export interface InputCallbacks {
    /** 指针移动（用于悬停落子预览）。 */
    onMove(clientX: number, clientY: number): void;
    /** 指针离开画布。 */
    onLeave(): void;
    /** 左键 / 触摸点击画布。 */
    onClick(clientX: number, clientY: number): void;
    /** 键盘字符（小写，忽略重复触发）。 */
    onKey(key: string): void;
}

export interface InputHandle {
    dispose(): void;
}

export function createInput(canvas: HTMLCanvasElement, callbacks: InputCallbacks): InputHandle {
    const onPointerMove = (event: PointerEvent): void => {
        callbacks.onMove(event.clientX, event.clientY);
    };
    const onPointerLeave = (): void => {
        callbacks.onLeave();
    };
    const onPointerDown = (event: PointerEvent): void => {
        if (event.button !== 0) return;
        callbacks.onClick(event.clientX, event.clientY);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
        if (event.repeat) return;
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
        callbacks.onKey(event.key.toLowerCase());
    };

    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerleave", onPointerLeave);
    canvas.addEventListener("pointercancel", onPointerLeave);
    canvas.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);

    return {
        dispose(): void {
            canvas.removeEventListener("pointermove", onPointerMove);
            canvas.removeEventListener("pointerleave", onPointerLeave);
            canvas.removeEventListener("pointercancel", onPointerLeave);
            canvas.removeEventListener("pointerdown", onPointerDown);
            window.removeEventListener("keydown", onKeyDown);
        },
    };
}
