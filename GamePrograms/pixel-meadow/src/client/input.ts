/**
 * client · 输入采集
 *
 * 定位：把设备事件翻译成"意图原料"，再由 main 转成 kernel 的 Intent。
 *       这一层可以读 DOM、可以拿 canvas 坐标，但不做任何规则判断。
 *
 * 桌面端：
 *   - WASD / 方向键移动；鼠标在画布上移动更新瞄准世界点；
 *   - 左键按住普攻；右键 / 1 术法；空格 / Shift / 3 位移；Q / 2 奥义；R 重开。
 * 触屏端：
 *   - 画布上单指拖拽当虚拟摇杆移动；右下 DOM 按钮分别控制普攻（按住）、术法、位移、奥义；
 *   - 不输出指针瞄准点，main 会按快照里最近的敌人自动生成瞄准点。
 *
 * 方向映射：2D 模板是正交俯视，屏幕上 = 世界 -Z、屏幕右 = 世界 +X，直接对应，不做旋转。
 */
import type { Vec2 } from "../kernel/index.ts";

/** 一帧的输入原料。main 负责把它转成 Intent。 */
export interface InputFrame {
    /** 移动方向（未归一化，长度 0..√2，或触屏摇杆的 -1..1 向量）。 */
    steer: { x: number; z: number };
    /** 鼠标在画布上的地面落点；触屏尚未产生指针瞄准时为 null。 */
    aim: Vec2 | null;
    /** 鼠标指针当前是否在画布上瞄准（控制准星与玩家→准星距离线是否显示）。 */
    aimActive: boolean;
    /** 是否按住普攻（鼠标左键或触屏灵矢按钮）。 */
    fire: boolean;
    /** 本帧按下的术法边沿（右键 / 1 / 触屏按钮），读一次即清。 */
    skill: boolean;
    /** 本帧按下的位移边沿（空格 / Shift / 3 / 触屏按钮），读一次即清。 */
    dash: boolean;
    /** 本帧按下的奥义边沿（Q / 2 / 触屏按钮），读一次即清。 */
    ultimate: boolean;
    /** 本帧的 R 键 / 结算层点击重开边沿（由 main 决定是否在 over 阶段生效）。 */
    restart: boolean;
}

/** 触屏按钮集合：由 main 从 index.html 查好传入，避免 input 层到处 querySelector。 */
export interface TouchButtons {
    fire: HTMLElement;
    skill: HTMLElement;
    dash: HTMLElement;
    ultimate: HTMLElement;
}

export interface InputHandle {
    read(): InputFrame;
    dispose(): void;
}

/** 虚拟摇杆最大拖拽半径（CSS 像素）；超过按满幅计算。 */
const JOYSTICK_RADIUS = 40;

/**
 * @param canvas       接收指针事件的元素
 * @param pickGround   屏幕坐标 → 地面世界点；由 render 层提供（client 不自己算射线）
 * @param touchButtons 触屏按钮（index.html 中的四个按钮）
 * @param crosshair    鼠标准星 DOM（桌面指针在画布上时跟随鼠标显示；触屏 / 离开画布时隐藏）
 */
export function createInput(
    canvas: HTMLCanvasElement,
    pickGround: (clientX: number, clientY: number) => Vec2 | null,
    touchButtons: TouchButtons,
    crosshair: HTMLElement
): InputHandle {
    const pressed = new Set<string>();
    let aim: Vec2 | null = null;
    let aimActive = false;
    let fireMouse = false;
    let touchFire = false;
    let fireTouchId: number | null = null;
    let skillPending = false;
    let dashPending = false;
    let ultimatePending = false;
    let restartPending = false;

    let joystickId: number | null = null;
    let joystickOriginX = 0;
    let joystickOriginY = 0;
    let joystickX = 0;
    let joystickZ = 0;

    const onKeyDown = (event: KeyboardEvent): void => {
        const key = event.key.toLowerCase();
        pressed.add(key);
        if (!event.repeat) {
            if (key === "r") restartPending = true;
            if (key === "1") skillPending = true;
            if (key === " " || key === "shift" || key === "3") dashPending = true;
            if (key === "q" || key === "2") ultimatePending = true;
        }
        // 方向键与空格会滚动页面，吃掉默认行为。
        if (key.startsWith("arrow") || key === " ") event.preventDefault();
    };

    const onKeyUp = (event: KeyboardEvent): void => {
        pressed.delete(event.key.toLowerCase());
    };

    /** 把准星移到指针位置并显示；使用整数像素坐标，保证 32px 像素图标落在整数像素上。 */
    const showCrosshair = (clientX: number, clientY: number): void => {
        crosshair.style.left = `${Math.round(clientX)}px`;
        crosshair.style.top = `${Math.round(clientY)}px`;
        crosshair.hidden = false;
        aimActive = true;
        canvas.classList.add("crosshair-active");
    };

    const hideCrosshair = (): void => {
        crosshair.hidden = true;
        aimActive = false;
        canvas.classList.remove("crosshair-active");
    };

    /** 指针是否仍在画布矩形内（按住左键捕获期间 pointermove 仍会派发给画布，需要按坐标判断）。 */
    const isInsideCanvas = (clientX: number, clientY: number): boolean => {
        const rect = canvas.getBoundingClientRect();
        return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
    };

    /** 切走标签页时收不到 keyup / pointerup；统一清空持续输入，避免回来后一直朝一个方向跑。 */
    const clearHeld = (): void => {
        pressed.clear();
        aim = null;
        fireMouse = false;
        touchFire = false;
        fireTouchId = null;
        joystickId = null;
        joystickX = 0;
        joystickZ = 0;
        hideCrosshair();
    };

    /** 进入触屏操作：显示触屏按钮，并清掉鼠标遗留的瞄准点（交给 main 的自动瞄准）。 */
    const markTouch = (): void => {
        document.body.classList.add("touch");
        aim = null;
        hideCrosshair();
    };

    const onPointerDown = (event: PointerEvent): void => {
        if (event.pointerType === "touch") {
            markTouch();
            if (joystickId === null) {
                joystickId = event.pointerId;
                joystickOriginX = event.clientX;
                joystickOriginY = event.clientY;
                joystickX = 0;
                joystickZ = 0;
                canvas.setPointerCapture(event.pointerId);
            }
            event.preventDefault();
            return;
        }

        aim = pickGround(event.clientX, event.clientY);
        showCrosshair(event.clientX, event.clientY);
        if (event.button === 0) {
            fireMouse = true;
            canvas.setPointerCapture(event.pointerId);
            event.preventDefault();
        } else if (event.button === 2) {
            skillPending = true;
            event.preventDefault();
        }
    };

    const onPointerMove = (event: PointerEvent): void => {
        if (event.pointerId === joystickId) {
            const dx = event.clientX - joystickOriginX;
            const dy = event.clientY - joystickOriginY;
            const length = Math.hypot(dx, dy);
            if (length < JOYSTICK_RADIUS * 0.15) {
                joystickX = 0;
                joystickZ = 0;
            } else {
                const magnitude = Math.min(1, length / JOYSTICK_RADIUS);
                joystickX = (dx / length) * magnitude;
                joystickZ = (dy / length) * magnitude;
            }
            return;
        }
        if (event.pointerType === "mouse" || event.pointerType === "pen") {
            aim = pickGround(event.clientX, event.clientY);
            if (isInsideCanvas(event.clientX, event.clientY)) {
                showCrosshair(event.clientX, event.clientY);
            } else {
                hideCrosshair();
            }
        }
    };

    /** 指针离开画布（进入开始 / 结算层、触屏按钮或画布外）时隐藏准星。 */
    const onPointerLeave = (): void => {
        hideCrosshair();
    };

    const onPointerUp = (event: PointerEvent): void => {
        if (event.pointerId === joystickId) {
            joystickId = null;
            joystickX = 0;
            joystickZ = 0;
        }
        if (event.pointerId === fireTouchId) {
            fireTouchId = null;
            touchFire = false;
        }
        if (event.pointerType === "mouse" && event.button === 0) {
            fireMouse = false;
        }
    };

    const onContextMenu = (event: MouseEvent): void => {
        event.preventDefault();
    };

    const onFireDown = (event: PointerEvent): void => {
        event.preventDefault();
        markTouch();
        if (fireTouchId === null) {
            fireTouchId = event.pointerId;
            touchFire = true;
            touchButtons.fire.setPointerCapture(event.pointerId);
        }
    };

    const onSkillDown = (event: PointerEvent): void => {
        event.preventDefault();
        markTouch();
        skillPending = true;
    };

    const onDashDown = (event: PointerEvent): void => {
        event.preventDefault();
        markTouch();
        dashPending = true;
    };

    const onUltimateDown = (event: PointerEvent): void => {
        event.preventDefault();
        markTouch();
        ultimatePending = true;
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", clearHeld);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerleave", onPointerLeave);
    canvas.addEventListener("contextmenu", onContextMenu);
    touchButtons.fire.addEventListener("pointerdown", onFireDown);
    touchButtons.skill.addEventListener("pointerdown", onSkillDown);
    touchButtons.dash.addEventListener("pointerdown", onDashDown);
    touchButtons.ultimate.addEventListener("pointerdown", onUltimateDown);

    function read(): InputFrame {
        const up = (pressed.has("w") || pressed.has("arrowup") ? 1 : 0) - (pressed.has("s") || pressed.has("arrowdown") ? 1 : 0);
        const right = (pressed.has("d") || pressed.has("arrowright") ? 1 : 0) - (pressed.has("a") || pressed.has("arrowleft") ? 1 : 0);

        // 俯视图：按上键 = 世界 z 减小（画面上方），按右键 = 世界 x 增大。
        let steer = { x: right, z: -up };
        if (right === 0 && up === 0 && joystickId !== null) {
            steer = { x: joystickX, z: joystickZ };
        }

        const frame: InputFrame = {
            steer,
            aim,
            aimActive,
            fire: fireMouse || touchFire,
            skill: skillPending,
            dash: dashPending,
            ultimate: ultimatePending,
            restart: restartPending,
        };
        // 边沿标记是一次性的：读一次就清，避免"按过一次之后每帧都放技能"。
        skillPending = false;
        dashPending = false;
        ultimatePending = false;
        restartPending = false;
        return frame;
    }

    function dispose(): void {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", clearHeld);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
        canvas.removeEventListener("pointerdown", onPointerDown);
        canvas.removeEventListener("pointermove", onPointerMove);
        canvas.removeEventListener("pointerleave", onPointerLeave);
        canvas.removeEventListener("contextmenu", onContextMenu);
        touchButtons.fire.removeEventListener("pointerdown", onFireDown);
        touchButtons.skill.removeEventListener("pointerdown", onSkillDown);
        touchButtons.dash.removeEventListener("pointerdown", onDashDown);
        touchButtons.ultimate.removeEventListener("pointerdown", onUltimateDown);
    }

    return { read, dispose };
}
