/**
 * client · 输入采集（键鼠 + 触屏双摇杆 · 修仙法宝）
 *
 * 定位：把设备事件翻译成"意图原料"，再由 main 转成 kernel 的 Intent；
 *       这一层可以读 DOM、可以拿 pointer 坐标，但不做任何玩法规则判断。
 *
 * 操作：
 *   键鼠：WASD / 方向键移动，鼠标转向（点击画布自动请求指针锁；无法锁定时按住拖拽也可转向），
 *         左键剑气连发，右键 / 1 五行灵器主动，Q / 2 天雷诀，Shift / 空格 / 3 御风冲刺，R 重开
 *   触屏：左摇杆移动，右侧画布滑屏转向，右下「剑气 / 五行灵器 / 天雷 / 御风」按钮
 *
 * 输出：InputHandle.read() 返回本帧的移动轴、视角增量、按键状态与边沿触发标记。
 */
export interface InputFrame {
    /** 视角水平增量（弧度），正数向左转。 */
    lookYaw: number;
    /** 视角俯仰增量（弧度），正数抬头。 */
    lookPitch: number;
    /** 屏幕空间横向轴（-1..1，正数向右）。 */
    right: number;
    /** 屏幕空间纵向轴（-1..1，正数向前）。 */
    forward: number;
    fire: boolean;
    spirit: boolean;
    thunder: boolean;
    /** 本帧是否触发御风（边沿）。 */
    dash: boolean;
    /** 本帧是否按了 R（边沿）。 */
    restart: boolean;
}

/** 需要绑定的触屏控件元素。 */
export interface InputControls {
    joystickBase: HTMLElement;
    joystickKnob: HTMLElement;
    fireButton: HTMLElement;
    spiritButton: HTMLElement;
    thunderButton: HTMLElement;
    dashButton: HTMLElement;
}

export interface InputHandle {
    read(): InputFrame;
    /** 请求指针锁定（由开始按钮 / 画布点击触发）。失败时自动退回拖拽转向。 */
    requestLock(): void;
    dispose(): void;
}

/** 鼠标像素 → 弧度。 */
const MOUSE_YAW_PER_PX = 0.0022;
const MOUSE_PITCH_PER_PX = 0.002;
/** 触屏滑屏像素 → 弧度（比鼠标迟钝一点，便于点按）。 */
const TOUCH_YAW_PER_PX = 0.0042;
const TOUCH_PITCH_PER_PX = 0.0036;

export function createInput(canvas: HTMLCanvasElement, controls: InputControls): InputHandle {
    const pressed = new Set<string>();
    let restartPending = false;
    let dashPending = false;

    // 累积的视角增量（read 后清零）
    let lookYaw = 0;
    let lookPitch = 0;

    // ---------- 鼠标状态 ----------
    let mouseFire = false;
    let mouseSpirit = false;
    let draggingMouse = false;
    let lastMouseX = 0;
    let lastMouseY = 0;
    let lockUnavailable = false;

    // ---------- 触屏按钮状态 ----------
    let fireButton = false;
    let spiritButton = false;
    let thunderButton = false;
    // 边沿锁存：即使按下与松开发生在同一帧内，也保证至少上报一帧
    let firePending = false;
    let spiritPending = false;
    let thunderPending = false;

    // ---------- 虚拟摇杆状态 ----------
    let joystickPointerId: number | null = null;
    let joystickRight = 0;
    let joystickUp = 0;
    let joystickCenterX = 0;
    let joystickCenterY = 0;
    let joystickRadius = 42;

    // ---------- 右侧滑屏转向指针 ----------
    let lookPointerId: number | null = null;
    let lookLastX = 0;
    let lookLastY = 0;

    function isTouchMode(): boolean {
        return document.body.classList.contains("touch");
    }

    function setKnob(dx: number, dy: number): void {
        controls.joystickKnob.style.transform = `translate(${dx}px, ${dy}px)`;
    }

    function resetJoystick(): void {
        joystickPointerId = null;
        joystickRight = 0;
        joystickUp = 0;
        setKnob(0, 0);
        controls.joystickBase.classList.remove("active");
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
        event.stopPropagation();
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
        event.preventDefault();
        updateJoystick(event.clientX, event.clientY);
    };

    const onJoystickUp = (event: PointerEvent): void => {
        if (event.pointerId !== joystickPointerId) return;
        resetJoystick();
    };

    // ---------- 触屏按钮：剑气 / 五行灵器 / 天雷（按住） ----------
    function bindHoldButton(button: HTMLElement, onChange: (held: boolean) => void): void {
        let pointerId: number | null = null;
        const down = (event: PointerEvent): void => {
            if (pointerId !== null) return;
            event.preventDefault();
            event.stopPropagation();
            pointerId = event.pointerId;
            button.setPointerCapture(event.pointerId);
            button.classList.add("held");
            onChange(true);
        };
        const up = (event: PointerEvent): void => {
            if (event.pointerId !== pointerId) return;
            pointerId = null;
            button.classList.remove("held");
            onChange(false);
        };
        button.addEventListener("pointerdown", down);
        button.addEventListener("pointerup", up);
        button.addEventListener("pointercancel", up);
    }

    bindHoldButton(controls.fireButton, (held) => {
        fireButton = held;
        if (held) firePending = true;
    });
    bindHoldButton(controls.spiritButton, (held) => {
        spiritButton = held;
        if (held) spiritPending = true;
    });
    bindHoldButton(controls.thunderButton, (held) => {
        thunderButton = held;
        if (held) thunderPending = true;
    });

    // 御风是瞬发位移，按下即触发边沿
    let dashPointerId: number | null = null;
    const onDashDown = (event: PointerEvent): void => {
        if (dashPointerId !== null) return;
        event.preventDefault();
        event.stopPropagation();
        dashPointerId = event.pointerId;
        controls.dashButton.setPointerCapture(event.pointerId);
        controls.dashButton.classList.add("held");
        dashPending = true;
    };
    const onDashUp = (event: PointerEvent): void => {
        if (event.pointerId !== dashPointerId) return;
        dashPointerId = null;
        controls.dashButton.classList.remove("held");
    };
    controls.dashButton.addEventListener("pointerdown", onDashDown);
    controls.dashButton.addEventListener("pointerup", onDashUp);
    controls.dashButton.addEventListener("pointercancel", onDashUp);

    // ---------- 画布触屏滑屏转向 ----------
    const onCanvasPointerDown = (event: PointerEvent): void => {
        if (event.pointerType !== "touch") return;
        document.body.classList.add("touch");
        if (lookPointerId !== null) return;
        event.preventDefault();
        lookPointerId = event.pointerId;
        lookLastX = event.clientX;
        lookLastY = event.clientY;
        canvas.setPointerCapture(event.pointerId);
    };

    const onCanvasPointerMove = (event: PointerEvent): void => {
        if (event.pointerId !== lookPointerId) return;
        event.preventDefault();
        const dx = event.clientX - lookLastX;
        const dy = event.clientY - lookLastY;
        lookLastX = event.clientX;
        lookLastY = event.clientY;
        lookYaw -= dx * TOUCH_YAW_PER_PX;
        lookPitch -= dy * TOUCH_PITCH_PER_PX;
    };

    const onCanvasPointerUp = (event: PointerEvent): void => {
        if (event.pointerId !== lookPointerId) return;
        lookPointerId = null;
    };

    // ---------- 鼠标：点击画布锁定 / 拖拽兜底 ----------
    function tryRequestLock(): void {
        if (isTouchMode() || lockUnavailable) return;
        if (document.pointerLockElement === canvas) return;
        try {
            const maybe = canvas.requestPointerLock() as unknown;
            if (maybe && typeof (maybe as Promise<void>).catch === "function") {
                (maybe as Promise<void>).catch(() => {
                    lockUnavailable = true;
                });
            }
        } catch {
            lockUnavailable = true;
        }
    }

    const onCanvasMouseDown = (event: MouseEvent): void => {
        if (event.button === 0 || event.button === 2) {
            if (document.pointerLockElement !== canvas && !isTouchMode()) tryRequestLock();
            if (event.button === 0) {
                mouseFire = true;
                firePending = true;
            }
            if (event.button === 2) {
                // 右键是五行灵器主动：同时阻止 mousedown 默认行为，避免部分浏览器弹出右键菜单
                event.preventDefault();
                mouseSpirit = true;
                spiritPending = true;
            }
            draggingMouse = true;
            lastMouseX = event.clientX;
            lastMouseY = event.clientY;
        }
    };

    const onDocMouseMove = (event: MouseEvent): void => {
        if (document.pointerLockElement === canvas) {
            lookYaw -= event.movementX * MOUSE_YAW_PER_PX;
            lookPitch -= event.movementY * MOUSE_PITCH_PER_PX;
            return;
        }
        if (!draggingMouse) return;
        const dx = event.clientX - lastMouseX;
        const dy = event.clientY - lastMouseY;
        lastMouseX = event.clientX;
        lastMouseY = event.clientY;
        lookYaw -= dx * MOUSE_YAW_PER_PX;
        lookPitch -= dy * MOUSE_PITCH_PER_PX;
    };

    const onDocMouseUp = (event: MouseEvent): void => {
        if (event.button === 0) mouseFire = false;
        if (event.button === 2) mouseSpirit = false;
        if (event.buttons === 0) draggingMouse = false;
    };

    /**
     * 全局拦截右键菜单：右键是五行灵器主动键，且指针锁定时事件目标可能是 document / body
     * 而不一定是画布本身；用捕获阶段监听 window 保证整个游戏页面都不弹浏览器菜单。
     */
    const onContextMenu = (event: Event): void => {
        event.preventDefault();
    };

    // 画布上的 pointerdown 只负责触屏滑屏；鼠标逻辑走 mouse 事件
    canvas.addEventListener("pointerdown", onCanvasPointerDown);
    canvas.addEventListener("pointermove", onCanvasPointerMove);
    canvas.addEventListener("pointerup", onCanvasPointerUp);
    canvas.addEventListener("pointercancel", onCanvasPointerUp);
    canvas.addEventListener("mousedown", onCanvasMouseDown);
    window.addEventListener("contextmenu", onContextMenu, true);
    document.addEventListener("mousemove", onDocMouseMove);
    document.addEventListener("mouseup", onDocMouseUp);

    // ---------- 键盘 ----------
    const onKeyDown = (event: KeyboardEvent): void => {
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
        const key = event.key.toLowerCase();
        pressed.add(key);
        if (key === "r" && !event.repeat) restartPending = true;
        // 数字键 1 / 2 / 3 分别对应 五行灵器主动 / 技能·天雷诀 / 轻功·御风
        if (key === "1" && !event.repeat) spiritPending = true;
        if (key === "2" && !event.repeat) thunderPending = true;
        if (key === "3" && !event.repeat) dashPending = true;
        if (key === "q" && !event.repeat) thunderPending = true;
        if ((key === "shift" || key === " ") && !event.repeat) dashPending = true;
        if (key.startsWith("arrow") || key === " ") event.preventDefault();
    };

    const onKeyUp = (event: KeyboardEvent): void => {
        pressed.delete(event.key.toLowerCase());
    };

    const resetAll = (): void => {
        pressed.clear();
        mouseFire = false;
        mouseSpirit = false;
        draggingMouse = false;
        fireButton = false;
        spiritButton = false;
        thunderButton = false;
        controls.fireButton.classList.remove("held");
        controls.spiritButton.classList.remove("held");
        controls.thunderButton.classList.remove("held");
        controls.dashButton.classList.remove("held");
        dashPointerId = null;
        resetJoystick();
        lookPointerId = null;
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", resetAll);
    controls.joystickBase.addEventListener("pointerdown", onJoystickDown);
    controls.joystickBase.addEventListener("pointermove", onJoystickMove);
    controls.joystickBase.addEventListener("pointerup", onJoystickUp);
    controls.joystickBase.addEventListener("pointercancel", onJoystickUp);

    function read(): InputFrame {
        const keyUp =
            (pressed.has("w") || pressed.has("arrowup") ? 1 : 0) - (pressed.has("s") || pressed.has("arrowdown") ? 1 : 0);
        const keyRight =
            (pressed.has("d") || pressed.has("arrowright") ? 1 : 0) - (pressed.has("a") || pressed.has("arrowleft") ? 1 : 0);

        const right = clampAxis(keyRight + joystickRight);
        const forward = clampAxis(keyUp + joystickUp);
        const frame: InputFrame = {
            lookYaw,
            lookPitch,
            right,
            forward,
            fire: mouseFire || fireButton || firePending,
            spirit: mouseSpirit || spiritButton || spiritPending || pressed.has("1"),
            thunder: pressed.has("q") || pressed.has("2") || thunderButton || thunderPending,
            dash: dashPending,
            restart: restartPending,
        };
        lookYaw = 0;
        lookPitch = 0;
        firePending = false;
        spiritPending = false;
        thunderPending = false;
        dashPending = false;
        restartPending = false;
        return frame;
    }

    function dispose(): void {
        resetAll();
        canvas.removeEventListener("pointerdown", onCanvasPointerDown);
        canvas.removeEventListener("pointermove", onCanvasPointerMove);
        canvas.removeEventListener("pointerup", onCanvasPointerUp);
        canvas.removeEventListener("pointercancel", onCanvasPointerUp);
        canvas.removeEventListener("mousedown", onCanvasMouseDown);
        window.removeEventListener("contextmenu", onContextMenu, true);
        document.removeEventListener("mousemove", onDocMouseMove);
        document.removeEventListener("mouseup", onDocMouseUp);
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", resetAll);
        controls.joystickBase.removeEventListener("pointerdown", onJoystickDown);
        controls.joystickBase.removeEventListener("pointermove", onJoystickMove);
        controls.joystickBase.removeEventListener("pointerup", onJoystickUp);
        controls.joystickBase.removeEventListener("pointercancel", onJoystickUp);
        controls.dashButton.removeEventListener("pointerdown", onDashDown);
        controls.dashButton.removeEventListener("pointerup", onDashUp);
        controls.dashButton.removeEventListener("pointercancel", onDashUp);
    }

    return { read, requestLock: tryRequestLock, dispose };
}

/** 把合成后的轴值裁到 [-1, 1]。 */
function clampAxis(value: number): number {
    if (value > 1) return 1;
    if (value < -1) return -1;
    return value;
}
