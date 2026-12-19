/**
 * client · 输入采集
 *
 * 定位：把设备事件翻译成"意图原料"，再由 main 转成 kernel 的 Intent。
 *       这一层可以读 DOM、可以拿 canvas 坐标，但不做任何规则判断。
 *
 * 操作：
 *   WASD / 方向键   屏幕方向移动（按 45° 相机换算成世界方向）
 *   左键点击地面    一次性的点击落点，由 main 判定点到怪物还是点空地
 *   1 / 2 / 3       三个功法槽
 *   E               采集附近灵机
 *   Tab             轮换附近目标
 *
 * 45° 相机的方向换算：
 *   屏幕上方向 = 世界 (-1, 0, -1) 归一化
 *   屏幕右方向 = 世界 (+1, 0, -1) 归一化
 */
import type { Vec2 } from "../kernel/index.ts";

/** 一帧的输入原料。main 负责把它转成 Intent。 */
export interface InputFrame {
    /** 方向键合成的世界方向（未归一化，长度 0..√2）。 */
    steer: { x: number; z: number };
    /** 本帧左键点击地面的世界落点；没有点击为 null。 */
    clickPoint: Vec2 | null;
    /** 本帧按下的功法槽位；没按为 null。 */
    cast: 0 | 1 | 2 | null;
    /** 本帧是否按下 E 采集。 */
    interact: boolean;
    /** 本帧是否按下 Tab 轮换目标。 */
    cycleTarget: boolean;
}

export interface InputHandle {
    read(): InputFrame;
    dispose(): void;
}

/** 屏幕方向 → 世界方向的两个基向量。 */
const SCREEN_UP = { x: -Math.SQRT1_2, z: -Math.SQRT1_2 };
const SCREEN_RIGHT = { x: Math.SQRT1_2, z: -Math.SQRT1_2 };

/**
 * @param canvas     接收指针事件的元素
 * @param pickGround 屏幕坐标 → 地面世界点；由 render 层提供（client 不自己算射线）
 */
export function createInput(canvas: HTMLCanvasElement, pickGround: (clientX: number, clientY: number) => Vec2 | null): InputHandle {
    const pressed = new Set<string>();
    let clickPending: Vec2 | null = null;
    let castPending: 0 | 1 | 2 | null = null;
    let interactPending = false;
    let cyclePending = false;

    const onKeyDown = (event: KeyboardEvent): void => {
        const key = event.key.toLowerCase();
        pressed.add(key);

        if (!event.repeat) {
            if (key === "1") castPending = 0;
            else if (key === "2") castPending = 1;
            else if (key === "3") castPending = 2;
            else if (key === "e") interactPending = true;
            else if (key === "tab") cyclePending = true;
        }

        if (key.startsWith("arrow") || key === "tab") event.preventDefault();
    };

    const onKeyUp = (event: KeyboardEvent): void => {
        pressed.delete(event.key.toLowerCase());
    };

    // 切走标签页时收不到 keyup，不清空会让主角回来时一直朝一个方向跑。
    const onBlur = (): void => {
        pressed.clear();
        clickPending = null;
        castPending = null;
        interactPending = false;
        cyclePending = false;
    };

    const onPointerDown = (event: PointerEvent): void => {
        if (event.button !== 0) return;
        const point = pickGround(event.clientX, event.clientY);
        if (point) clickPending = point;
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    canvas.addEventListener("pointerdown", onPointerDown);

    function read(): InputFrame {
        const up = (pressed.has("w") || pressed.has("arrowup") ? 1 : 0) - (pressed.has("s") || pressed.has("arrowdown") ? 1 : 0);
        const right = (pressed.has("d") || pressed.has("arrowright") ? 1 : 0) - (pressed.has("a") || pressed.has("arrowleft") ? 1 : 0);

        const steer = {
            x: SCREEN_RIGHT.x * right + SCREEN_UP.x * up,
            z: SCREEN_RIGHT.z * right + SCREEN_UP.z * up,
        };

        const frame: InputFrame = {
            steer,
            clickPoint: clickPending,
            cast: castPending,
            interact: interactPending,
            cycleTarget: cyclePending,
        };

        // 一次性的输入读一次就清，避免"按过一次之后每帧都触发"。
        clickPending = null;
        castPending = null;
        interactPending = false;
        cyclePending = false;
        return frame;
    }

    function dispose(): void {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", onBlur);
        canvas.removeEventListener("pointerdown", onPointerDown);
    }

    return { read, dispose };
}
