/**
 * client · 输入采集
 *
 * 定位：把设备事件翻译成"意图原料"，再由 main 转成 kernel 的 Intent。
 *       这一层可以读 DOM、可以拿 canvas 坐标，但不做任何规则判断。
 *
 * 45° 相机的方向换算在这里做：
 *   屏幕上方向 = 相机水平朝向 = 世界 (-1, 0, -1) 归一化
 *   屏幕右方向 = 世界 (+1, 0, -1) 归一化
 * 所以按 W 时主角朝屏幕上方走，而不是朝世界 -Z 走——否则视角一转操作就错位。
 */
import type { Vec2 } from "../kernel/index.ts";

/** 一帧的输入原料。main 负责把它转成 Intent。 */
export interface InputFrame {
    /** 方向键合成的世界方向（未归一化，长度 0..√2）。 */
    steer: { x: number; z: number };
    /** 按住指针时，指针在地面上的世界落点；否则 null。 */
    aim: Vec2 | null;
    /** 本帧是否发生了 R 键或指针按下（由 main 决定在结算画面才当重开）。 */
    restart: boolean;
}

export interface InputHandle {
    read(): InputFrame;
    dispose(): void;
}

/** 屏幕方向 → 世界方向的两个基向量（见文件头推导）。 */
const SCREEN_UP = { x: -Math.SQRT1_2, z: -Math.SQRT1_2 };
const SCREEN_RIGHT = { x: Math.SQRT1_2, z: -Math.SQRT1_2 };

/**
 * @param canvas     接收指针事件的元素
 * @param pickGround 屏幕坐标 → 地面世界点；由 render 层提供（client 不自己算射线）
 */
export function createInput(canvas: HTMLCanvasElement, pickGround: (clientX: number, clientY: number) => Vec2 | null): InputHandle {
    const pressed = new Set<string>();
    let aim: Vec2 | null = null;
    let restartPending = false;

    const onKeyDown = (event: KeyboardEvent): void => {
        const key = event.key.toLowerCase();
        pressed.add(key);
        if (key === "r") restartPending = true;
        // 方向键会滚动页面，吃掉默认行为。
        if (key.startsWith("arrow")) event.preventDefault();
    };

    const onKeyUp = (event: KeyboardEvent): void => {
        pressed.delete(event.key.toLowerCase());
    };

    // 切走标签页时收不到 keyup，不清空会让主角回来时一直朝一个方向跑。
    const onBlur = (): void => {
        pressed.clear();
        aim = null;
    };

    const onPointerDown = (event: PointerEvent): void => {
        restartPending = true;
        aim = pickGround(event.clientX, event.clientY);
        // 捕获指针：拖出画布后仍能继续收到 move，跟随不会断。
        canvas.setPointerCapture(event.pointerId);
    };

    const onPointerMove = (event: PointerEvent): void => {
        // 只有按着指针时才更新落点，纯粹移动鼠标不该把主角吸过去。
        if (aim) aim = pickGround(event.clientX, event.clientY);
    };

    const onPointerUp = (): void => {
        aim = null;
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);

    function read(): InputFrame {
        const up = (pressed.has("w") || pressed.has("arrowup") ? 1 : 0) - (pressed.has("s") || pressed.has("arrowdown") ? 1 : 0);
        const right = (pressed.has("d") || pressed.has("arrowright") ? 1 : 0) - (pressed.has("a") || pressed.has("arrowleft") ? 1 : 0);

        const steer = {
            x: SCREEN_RIGHT.x * right + SCREEN_UP.x * up,
            z: SCREEN_RIGHT.z * right + SCREEN_UP.z * up,
        };

        const frame: InputFrame = { steer, aim, restart: restartPending };
        // 标记是一次性的：读一次就清，避免"按过一次之后每帧都重开"。
        restartPending = false;
        return frame;
    }

    function dispose(): void {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", onBlur);
        canvas.removeEventListener("pointerdown", onPointerDown);
        canvas.removeEventListener("pointermove", onPointerMove);
        canvas.removeEventListener("pointerup", onPointerUp);
        canvas.removeEventListener("pointercancel", onPointerUp);
    }

    return { read, dispose };
}
