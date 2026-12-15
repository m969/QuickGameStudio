/**
 * client · 输入采集（虚拟摇杆 + 键盘 + 技能快捷键）
 *
 * 定位：把设备事件翻译成"移动意图 + 技能序号"，交给 main 转成内核 Intent。
 *       这一层可以读 DOM 与屏幕坐标，但不做任何战斗判定。
 *
 * 摇杆：左半个屏幕按下即出现，拖动方向 = 移动方向（松手归零）。
 *       屏幕方向到世界方向要按 45° 相机换算：屏幕右 = (1,-1)/√2、屏幕下 = (1,1)/√2。
 */

/** 摇杆死区（像素）：小于它视为没动，避免手指微抖导致角色乱走。 */
const DEAD_ZONE = 6;

export interface InputFrame {
    /** 本帧的移动方向（世界坐标，长度 0..1）；没输入时为 null。 */
    move: { x: number; z: number } | null;
    /** 本帧按下的技能序号（0..2）；没按为 null。 */
    skill: number | null;
    /** 本帧是否请求重开。 */
    restart: boolean;
    /** 当前朝向（弧度，atan2(x, z) 口径），给渲染层转身体。 */
    facing: number;
}

export interface InputHandle {
    read(): InputFrame;
    dispose(): void;
}

export function createInput(canvas: HTMLCanvasElement, stage: HTMLElement): InputHandle {
    /** 摇杆原点的屏幕坐标；null = 没按着。 */
    let origin: { x: number; y: number } | null = null;
    /** 当前摇杆偏移（没有输入时是 0,0）。 */
    let stick = { x: 0, y: 0 };
    /** 由摇杆方向推出的世界朝向。 */
    let facing = Math.PI;

    let skill: number | null = null;
    let restart = false;
    const pressed = new Set<string>();

    const stickDot = stage.querySelector("#stick") as HTMLElement | null;

    const onPointerDown = (event: PointerEvent): void => {
        // 只有左半屏起手才算摇杆，右半屏留给技能钮。
        const rect = stage.getBoundingClientRect();
        if (event.clientX - rect.left > rect.width / 2) return;

        origin = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        stick = { x: 0, y: 0 };
        if (stickDot) {
            stickDot.style.transform = `translate(${origin.x}px, ${origin.y}px)`;
            stickDot.dataset.on = "1";
        }
        canvas.setPointerCapture(event.pointerId);
    };

    const onPointerMove = (event: PointerEvent): void => {
        if (!origin) return;
        const rect = stage.getBoundingClientRect();
        const dx = event.clientX - rect.left - origin.x;
        const dy = event.clientY - rect.top - origin.y;
        const length = Math.hypot(dx, dy);

        if (length < DEAD_ZONE) {
            stick = { x: 0, y: 0 };
            return;
        }
        // 摇杆幅度封顶（到 1 就不再变大），方向保留。
        const scale = Math.min(length, 60) / length / 60;
        stick = { x: dx * scale, y: dy * scale };
    };

    const onPointerUp = (): void => {
        origin = null;
        stick = { x: 0, y: 0 };
        if (stickDot) stickDot.dataset.on = "0";
    };

    const onKeyDown = (event: KeyboardEvent): void => {
        const key = event.key.toLowerCase();
        pressed.add(key);
        if (key === "1" || key === "2" || key === "3") skill = Number(key) - 1;
        if (key === "r") restart = true;
    };

    const onKeyUp = (event: KeyboardEvent): void => {
        pressed.delete(event.key.toLowerCase());
    };

    const onBlur = (): void => {
        pressed.clear();
        onPointerUp();
    };

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);

    function read(): InputFrame {
        // 摇杆优先；没有摇杆时读键盘（WASD / 方向键）。
        let dx = stick.x;
        let dy = stick.y;

        if (dx === 0 && dy === 0) {
            const up = pressed.has("w") || pressed.has("arrowup");
            const down = pressed.has("s") || pressed.has("arrowdown");
            const left = pressed.has("a") || pressed.has("arrowleft");
            const right = pressed.has("d") || pressed.has("arrowright");
            dx = (right ? 1 : 0) - (left ? 1 : 0);
            dy = (down ? 1 : 0) - (up ? 1 : 0);
        }

        let move: { x: number; z: number } | null = null;
        if (dx !== 0 || dy !== 0) {
            // 屏幕方向 → 世界方向（45° 相机：屏幕右=(1,-1)/√2、屏幕下=(1,1)/√2）。
            const worldX = (dx + dy) * Math.SQRT1_2;
            const worldZ = (-dx + dy) * Math.SQRT1_2;
            const length = Math.hypot(worldX, worldZ) || 1;
            move = { x: worldX / length, z: worldZ / length };
            facing = Math.atan2(move.x, move.z);
        }

        const frame: InputFrame = { move, skill, restart, facing };
        skill = null;
        restart = false;
        return frame;
    }

    function dispose(): void {
        canvas.removeEventListener("pointerdown", onPointerDown);
        canvas.removeEventListener("pointermove", onPointerMove);
        canvas.removeEventListener("pointerup", onPointerUp);
        canvas.removeEventListener("pointercancel", onPointerUp);
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", onBlur);
    }

    return { read, dispose };
}
