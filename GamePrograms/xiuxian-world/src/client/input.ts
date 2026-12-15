/**
 * client · 输入采集
 *
 * 定位：把设备事件翻译成"意图原料"与语义动作，再由 main 转成 kernel 的 Intent。
 *       这一层可以读 DOM、可以拿 canvas 坐标，但不做任何规则判断。
 *
 * 操作映射（已定方案）：
 *   WASD / 方向键      持续移动（屏幕方向换算成 45° 相机的世界方向）
 *   左键点地           点地移动
 *   左键点妖物 / NPC   选中追击 / 交谈或走近后交谈
 *   1 2 / 技能按钮     施放技能
 *   F / B / Esc / Tab  交谈 / 背包 / 关闭面板 / 轮换目标
 */
import type { Vec2 } from "../kernel/index.ts";

/** 点击命中的目标分类（由 main 按最新快照判定）。 */
export type ClickTarget =
    | { kind: "monster"; id: number }
    | { kind: "npc"; id: string }
    | { kind: "ground" };

/** 一帧的输入原料。main 负责把它转成 Intent。 */
export interface InputFrame {
    /** 方向键合成的世界方向（未归一化，长度 0..√2）。 */
    steer: { x: number; z: number };
}

/** 输入层向 main 抛出的语义动作。 */
export interface InputActions {
    moveTo(point: Vec2): void;
    selectMonster(id: number): void;
    interactNpc(id: string): void;
    useSkillKey(key: string): void;
    interact(): void;
    toggleInventory(): void;
    closePanels(): void;
    cycleTarget(): void;
}

/** 输入句柄。 */
export interface InputHandle {
    read(): InputFrame;
    dispose(): void;
}

/** 屏幕方向 → 世界方向的两个基向量（45° 相机推导，与模板一致）。 */
const SCREEN_UP = { x: -Math.SQRT1_2, z: -Math.SQRT1_2 };
const SCREEN_RIGHT = { x: Math.SQRT1_2, z: -Math.SQRT1_2 };

/**
 * @param canvas     接收指针事件的元素
 * @param pickGround 屏幕坐标 → 地面世界点；由 render 层提供（client 不自己算射线）
 * @param resolveClick 地面点 → 命中的实体或地面（main 结合最新快照判定）
 * @param actions    语义动作回调
 */
export function createInput(
    canvas: HTMLCanvasElement,
    pickGround: (clientX: number, clientY: number) => Vec2 | null,
    resolveClick: (point: Vec2) => ClickTarget,
    actions: InputActions
): InputHandle {
    const pressed = new Set<string>();

    const onKeyDown = (event: KeyboardEvent): void => {
        const key = event.key.toLowerCase();
        pressed.add(key);

        // 方向键会滚动页面，吃掉默认行为；Tab 会切焦点，也吃掉。
        if (key.startsWith("arrow") || key === "tab") event.preventDefault();
        if (event.repeat) return;

        if (key >= "0" && key <= "9") {
            actions.useSkillKey(key);
            return;
        }
        if (key === "f") {
            actions.interact();
            return;
        }
        if (key === "b") {
            actions.toggleInventory();
            return;
        }
        if (key === "escape") {
            actions.closePanels();
            return;
        }
        if (key === "tab") {
            actions.cycleTarget();
        }
    };

    const onKeyUp = (event: KeyboardEvent): void => {
        pressed.delete(event.key.toLowerCase());
    };

    // 切走标签页时收不到 keyup，不清空会让主角回来时一直朝一个方向跑。
    const onBlur = (): void => {
        pressed.clear();
    };

    const onPointerDown = (event: PointerEvent): void => {
        if (event.button !== 0) return;
        const point = pickGround(event.clientX, event.clientY);
        if (!point) return;

        const target = resolveClick(point);
        if (target.kind === "monster") actions.selectMonster(target.id);
        else if (target.kind === "npc") actions.interactNpc(target.id);
        else actions.moveTo(point);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    canvas.addEventListener("pointerdown", onPointerDown);

    function read(): InputFrame {
        const up =
            (pressed.has("w") || pressed.has("arrowup") ? 1 : 0) - (pressed.has("s") || pressed.has("arrowdown") ? 1 : 0);
        const right =
            (pressed.has("d") || pressed.has("arrowright") ? 1 : 0) -
            (pressed.has("a") || pressed.has("arrowleft") ? 1 : 0);

        const steer = {
            x: SCREEN_RIGHT.x * right + SCREEN_UP.x * up,
            z: SCREEN_RIGHT.z * right + SCREEN_UP.z * up,
        };
        return { steer };
    }

    function dispose(): void {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", onBlur);
        canvas.removeEventListener("pointerdown", onPointerDown);
    }

    return { read, dispose };
}
