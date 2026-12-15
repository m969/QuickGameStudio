/**
 * client · 输入采集
 *
 * 定位：把设备事件翻译成"意图原料"，由 main 决定变成什么 intent。
 *       这一层可以读 DOM 与屏幕坐标，但不做任何规则判断（能不能放、退多少钱都不归它管）。
 *
 * 交互模型（经营建造）：
 *   点一下（位移 < 阈值）= 点击：选建筑 / 放置 / 选中已有建筑
 *   按住拖（位移 ≥ 阈值）= 平移视野
 * 两者必须区分，否则想拖地图就会顺手盖一栋房子。
 */
/** 指针位移超过这个像素数就算拖动，不再当点击。 */
const DRAG_THRESHOLD = 8;

export interface InputFrame {
    /** 本帧完成的点击（屏幕坐标）；没点击为 null。 */
    tap: { x: number; y: number } | null;
    /** 本帧的拖动位移（CSS 像素）；没拖动为 null。 */
    drag: { dx: number; dy: number } | null;
    /** 当前按住的指针位置（用于放置预览）；没按住时为 null。 */
    pointer: { x: number; y: number } | null;
    /** 数字键 1..4 对应的建造栏序号（0 基）；没按为 null。 */
    pick: number | null;
    /** Esc / 右键：取消当前选择。 */
    cancel: boolean;
    /** R：重开。 */
    restart: boolean;
}

export interface InputHandle {
    read(): InputFrame;
    dispose(): void;
}

export function createInput(canvas: HTMLCanvasElement): InputHandle {
    /** 按下时的起点（判断是否越过阈值）。 */
    let startX = 0;
    let startY = 0;
    /** 上一个 move 事件的位置（算增量）。 */
    let lastX = 0;
    let lastY = 0;
    let pressed = false;
    let dragging = false;

    /** 待消费的一次性标记。 */
    let tap: { x: number; y: number } | null = null;
    let drag: { dx: number; dy: number } | null = null;
    let pick: number | null = null;
    let cancel = false;
    let restart = false;

    let pointer: { x: number; y: number } | null = null;

    const onPointerDown = (event: PointerEvent): void => {
        // 只处理主键（左键 / 单指）。
        if (event.button !== 0) return;

        pressed = true;
        dragging = false;
        startX = event.clientX;
        startY = event.clientY;
        lastX = event.clientX;
        lastY = event.clientY;
        pointer = { x: event.clientX, y: event.clientY };
        canvas.setPointerCapture(event.pointerId);
    };

    const onPointerMove = (event: PointerEvent): void => {
        if (!pressed) return;

        const totalX = event.clientX - startX;
        const totalY = event.clientY - startY;

        if (!dragging && Math.hypot(totalX, totalY) >= DRAG_THRESHOLD) dragging = true;

        pointer = { x: event.clientX, y: event.clientY };

        if (dragging) {
            // 累积"自上次 read 以来"的增量（一帧可能收到多个 move 事件），read 时清零。
            const dx = event.clientX - lastX;
            const dy = event.clientY - lastY;
            drag = { dx: (drag?.dx ?? 0) + dx, dy: (drag?.dy ?? 0) + dy };
        }

        lastX = event.clientX;
        lastY = event.clientY;
    };

    const onPointerUp = (event: PointerEvent): void => {
        if (!pressed) return;
        pressed = false;
        pointer = null;

        // 没超过阈值才算点击：拖完松手不该顺手放下建筑。
        if (!dragging) tap = { x: event.clientX, y: event.clientY };
        dragging = false;
    };

    const onContextMenu = (event: MouseEvent): void => {
        event.preventDefault();
        cancel = true;
    };

    const onKeyDown = (event: KeyboardEvent): void => {
        const key = event.key;

        if (key >= "1" && key <= "4") {
            pick = Number(key) - 1;
            return;
        }
        if (key === "Escape") {
            cancel = true;
            return;
        }
        if (key.toLowerCase() === "r") restart = true;
    };

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    canvas.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("keydown", onKeyDown);

    function read(): InputFrame {
        const frame: InputFrame = { tap, drag, pointer, pick, cancel, restart };
        // 所有一次性标记读一次即清，避免"按过一次之后每帧都触发"。
        tap = null;
        drag = null;
        pick = null;
        cancel = false;
        restart = false;
        return frame;
    }

    function dispose(): void {
        canvas.removeEventListener("pointerdown", onPointerDown);
        canvas.removeEventListener("pointermove", onPointerMove);
        canvas.removeEventListener("pointerup", onPointerUp);
        canvas.removeEventListener("pointercancel", onPointerUp);
        canvas.removeEventListener("contextmenu", onContextMenu);
        window.removeEventListener("keydown", onKeyDown);
    }

    return { read, dispose };
}
