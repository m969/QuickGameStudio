/**
 * client · 输入采集（WASD + 虚拟摇杆 + 长按蓄势）
 *
 * 定位：把设备事件翻译成"意图原料"与语义动作，再由 main 转成 kernel 的 Intent。
 *       这一层可以读 DOM、可以拿 canvas 坐标，但不做任何规则判断。
 *
 * 操作：
 *   WASD / 方向键        移动（屏幕方向换算成 45° 相机的世界方向）
 *   左下虚拟摇杆          按住拖动移动（触屏 / 鼠标皆可）
 *   画布长按左键          开始蓄势并瞄准指针地面点，拖动改方向，松开放出一剑斩
 *   右下「一剑斩」按钮     长按蓄势（方向跟随移动朝向），松开放出
 *   R                    结算后重开
 */
import type { Vec2 } from "../kernel/index.ts";

/** 一帧的输入原料。 */
export interface InputFrame {
    /** 移动方向（未归一化，长度 0..√2）。 */
    steer: { x: number; z: number };
    /** 本帧是否按了 R（由 main 决定在结算画面才当重开）。 */
    restart: boolean;
}

/** 蓄势相关的语义动作，由 main 转成 Intent。 */
export interface InputActions {
    /** 开始蓄势；aim 为指针指向的地面点（按钮蓄势时为 null）。 */
    chargeStart(aim: Vec2 | null): void;
    /** 蓄势中拖动指针更新瞄准点。 */
    aimMove(point: Vec2): void;
    /** 松开蓄势：释放一剑斩。 */
    chargeEnd(): void;
}

/** 屏幕上的控制元素句柄。 */
export interface InputControls {
    attackButton: HTMLElement;
    joystickBase: HTMLElement;
    joystickKnob: HTMLElement;
}

export interface InputHandle {
    read(): InputFrame;
    dispose(): void;
}

/** 屏幕方向 → 世界方向的两个基向量（45° 相机推导，与模板一致）。 */
const SCREEN_UP = { x: -Math.SQRT1_2, z: -Math.SQRT1_2 };
const SCREEN_RIGHT = { x: Math.SQRT1_2, z: -Math.SQRT1_2 };

export function createInput(
    canvas: HTMLCanvasElement,
    pickGround: (clientX: number, clientY: number) => Vec2 | null,
    controls: InputControls,
    actions: InputActions
): InputHandle {
    const pressed = new Set<string>();
    let restartPending = false;

    // ---------- 虚拟摇杆状态 ----------
    let joystickPointerId: number | null = null;
    let joystickRight = 0;
    let joystickUp = 0;
    let joystickCenterX = 0;
    let joystickCenterY = 0;
    let joystickRadius = 42;

    function setKnob(dx: number, dy: number): void {
        controls.joystickKnob.style.transform = `translate(${dx}px, ${dy}px)`;
    }

    function updateJoystick(clientX: number, clientY: number): void {
        let dx = clientX - joystickCenterX;
        let dy = clientY - joystickCenterY;
        const length = Math.hypot(dx, dy);
        if (length > joystickRadius) {
            dx = (dx / length) * joystickRadius;
            dy = (dy / length) * joystickRadius;
        }
        joystickRight = dx / joystickRadius;
        joystickUp = -dy / joystickRadius;
        setKnob(dx, dy);
    }

    const onJoystickDown = (event: PointerEvent): void => {
        if (joystickPointerId !== null) return;
        event.preventDefault();
        joystickPointerId = event.pointerId;
        const rect = controls.joystickBase.getBoundingClientRect();
        joystickCenterX = rect.left + rect.width / 2;
        joystickCenterY = rect.top + rect.height / 2;
        joystickRadius = rect.width * 0.34;
        controls.joystickBase.setPointerCapture(event.pointerId);
        controls.joystickBase.classList.add("active");
        updateJoystick(event.clientX, event.clientY);
    };

    const onJoystickMove = (event: PointerEvent): void => {
        if (event.pointerId !== joystickPointerId) return;
        updateJoystick(event.clientX, event.clientY);
    };

    const onJoystickUp = (event: PointerEvent): void => {
        if (event.pointerId !== joystickPointerId) return;
        joystickPointerId = null;
        joystickRight = 0;
        joystickUp = 0;
        setKnob(0, 0);
        controls.joystickBase.classList.remove("active");
    };

    // ---------- 右下攻击按钮蓄势 ----------
    let buttonPointerId: number | null = null;

    const onButtonDown = (event: PointerEvent): void => {
        if (buttonPointerId !== null) return;
        event.preventDefault();
        buttonPointerId = event.pointerId;
        controls.attackButton.setPointerCapture(event.pointerId);
        controls.attackButton.classList.add("charging");
        actions.chargeStart(null);
    };

    const onButtonUp = (event: PointerEvent): void => {
        if (event.pointerId !== buttonPointerId) return;
        buttonPointerId = null;
        controls.attackButton.classList.remove("charging");
        actions.chargeEnd();
    };

    // ---------- 画布长按：蓄势 + 指针瞄准 ----------
    let canvasPointerId: number | null = null;

    const onCanvasDown = (event: PointerEvent): void => {
        if (event.pointerType === "mouse" && event.button !== 0) return;
        if (canvasPointerId !== null) return;
        const point = pickGround(event.clientX, event.clientY);
        if (!point) return;
        canvasPointerId = event.pointerId;
        canvas.setPointerCapture(event.pointerId);
        actions.chargeStart(point);
    };

    const onCanvasMove = (event: PointerEvent): void => {
        if (event.pointerId !== canvasPointerId) return;
        const point = pickGround(event.clientX, event.clientY);
        if (point) actions.aimMove(point);
    };

    const onCanvasUp = (event: PointerEvent): void => {
        if (event.pointerId !== canvasPointerId) return;
        canvasPointerId = null;
        actions.chargeEnd();
    };

    // ---------- 键盘 ----------
    const onKeyDown = (event: KeyboardEvent): void => {
        const key = event.key.toLowerCase();
        pressed.add(key);
        if (key === "r" && !event.repeat) restartPending = true;
        if (key.startsWith("arrow")) event.preventDefault();
    };

    const onKeyUp = (event: KeyboardEvent): void => {
        pressed.delete(event.key.toLowerCase());
    };

    const onBlur = (): void => {
        pressed.clear();
        // 失焦时把进行中的蓄势松开，避免回来一直举着
        if (canvasPointerId !== null) {
            canvasPointerId = null;
            actions.chargeEnd();
        }
        if (buttonPointerId !== null) {
            buttonPointerId = null;
            controls.attackButton.classList.remove("charging");
            actions.chargeEnd();
        }
        if (joystickPointerId !== null) {
            joystickPointerId = null;
            joystickRight = 0;
            joystickUp = 0;
            setKnob(0, 0);
            controls.joystickBase.classList.remove("active");
        }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    controls.joystickBase.addEventListener("pointerdown", onJoystickDown);
    controls.joystickBase.addEventListener("pointermove", onJoystickMove);
    controls.joystickBase.addEventListener("pointerup", onJoystickUp);
    controls.joystickBase.addEventListener("pointercancel", onJoystickUp);
    controls.attackButton.addEventListener("pointerdown", onButtonDown);
    controls.attackButton.addEventListener("pointerup", onButtonUp);
    controls.attackButton.addEventListener("pointercancel", onButtonUp);
    canvas.addEventListener("pointerdown", onCanvasDown);
    canvas.addEventListener("pointermove", onCanvasMove);
    canvas.addEventListener("pointerup", onCanvasUp);
    canvas.addEventListener("pointercancel", onCanvasUp);

    function read(): InputFrame {
        const keyUp =
            (pressed.has("w") || pressed.has("arrowup") ? 1 : 0) - (pressed.has("s") || pressed.has("arrowdown") ? 1 : 0);
        const keyRight =
            (pressed.has("d") || pressed.has("arrowright") ? 1 : 0) - (pressed.has("a") || pressed.has("arrowleft") ? 1 : 0);

        const right = keyRight + joystickRight;
        const up = keyUp + joystickUp;
        const steer = {
            x: SCREEN_RIGHT.x * right + SCREEN_UP.x * up,
            z: SCREEN_RIGHT.z * right + SCREEN_UP.z * up,
        };
        const frame: InputFrame = { steer, restart: restartPending };
        restartPending = false;
        return frame;
    }

    function dispose(): void {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", onBlur);
        controls.joystickBase.removeEventListener("pointerdown", onJoystickDown);
        controls.joystickBase.removeEventListener("pointermove", onJoystickMove);
        controls.joystickBase.removeEventListener("pointerup", onJoystickUp);
        controls.joystickBase.removeEventListener("pointercancel", onJoystickUp);
        controls.attackButton.removeEventListener("pointerdown", onButtonDown);
        controls.attackButton.removeEventListener("pointerup", onButtonUp);
        controls.attackButton.removeEventListener("pointercancel", onButtonUp);
        canvas.removeEventListener("pointerdown", onCanvasDown);
        canvas.removeEventListener("pointermove", onCanvasMove);
        canvas.removeEventListener("pointerup", onCanvasUp);
        canvas.removeEventListener("pointercancel", onCanvasUp);
    }

    return { read, dispose };
}
