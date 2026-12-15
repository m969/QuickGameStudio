/**
 * client · 输入
 *
 * 定位：把键盘/按钮翻译成"这一帧玩家想做什么"，规则判断一律不在这一层。
 *       连续输入（移动）每帧读一次；离散操作（打坐/突破/用格）是边沿触发，读一次就清。
 *
 * 输入：createInput()，内部挂 window 上的 keydown / keyup
 * 输出：read() 返回本帧意图；dispose() 摘监听
 */
export interface Frame {
    steer: { x: number; z: number };
    /** 本帧是否按下了打坐切换。 */
    toggleMeditate: boolean;
    /** 本帧是否按下了突破。 */
    breakthrough: boolean;
    /** 本帧按下的物品格号（0..8 对应 1..9 键），没有则 null。 */
    useSlot: number | null;
}

const LEFT = new Set(["a", "arrowleft"]);
const RIGHT = new Set(["d", "arrowright"]);
const UP = new Set(["w", "arrowup"]);
const DOWN = new Set(["s", "arrowdown"]);

export interface InputHandle {
    read(): Frame;
    dispose(): void;
}

export function createInput(): InputHandle {
    const pressed = new Set<string>();
    let toggleMeditate = false;
    let breakthrough = false;
    let useSlot: number | null = null;

    function onKeyDown(event: KeyboardEvent): void {
        const key = event.key.toLowerCase();

        // 空格默认会滚页，方向键也会：只要游戏在跑就吃掉。
        if (key === " " || key.startsWith("arrow")) event.preventDefault();

        if (key === " " && !pressed.has(" ")) toggleMeditate = true;
        if (key === "b" && !pressed.has("b")) breakthrough = true;

        // 1..9 → 背包前九格。
        if (/^[1-9]$/.test(key) && !pressed.has(key)) useSlot = Number(key) - 1;

        pressed.add(key);
    }

    function onKeyUp(event: KeyboardEvent): void {
        pressed.delete(event.key.toLowerCase());
    }

    /** 失焦时清空按键，避免"切回来还在往一个方向走"。 */
    function onBlur(): void {
        pressed.clear();
    }

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);

    function read(): Frame {
        let x = 0;
        let z = 0;
        for (const key of pressed) {
            if (LEFT.has(key)) x -= 1;
            if (RIGHT.has(key)) x += 1;
            if (UP.has(key)) z -= 1;
            if (DOWN.has(key)) z += 1;
        }

        // 斜向归一化：不归一化的话斜着走会快 √2 倍。
        const length = Math.hypot(x, z);
        if (length > 1) {
            x /= length;
            z /= length;
        }

        const frame: Frame = { steer: { x, z }, toggleMeditate, breakthrough, useSlot };
        toggleMeditate = false;
        breakthrough = false;
        useSlot = null;
        return frame;
    }

    function dispose(): void {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", onBlur);
    }

    return { read, dispose };
}
