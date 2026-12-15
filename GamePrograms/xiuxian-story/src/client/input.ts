/**
 * client · 输入
 *
 * 定位：键盘 → 意图。连续输入没有（剧情没有走位），所以这里只有边沿触发：
 *   空格 / 回车 → 继续（或补完打字）
 *   1~9         → 选第 N 个选项
 *   R           → 重开
 *
 * 输入：createInput(callbacks)
 * 输出：read() 每帧调一次（当前没有需要按帧读的东西，保留签名与模板一致）
 */
export interface InputCallbacks {
    onAdvance(): void;
    onChoose(index: number): void;
}

export interface InputHandle {
    read(): void;
    dispose(): void;
}

export function createInput(callbacks: InputCallbacks): InputHandle {
    function onKeyDown(event: KeyboardEvent): void {
        // 输入框里打字时不抢键（将来若有改名输入框也不会误触发）。
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;

        const key = event.key.toLowerCase();

        if (key === " " || key === "enter" || key === "arrowright") {
            event.preventDefault();
            callbacks.onAdvance();
            return;
        }

        if (key === "r") {
            event.preventDefault();
            (document.querySelector("#restart") as HTMLButtonElement | null)?.click();
            return;
        }

        if (/^[1-9]$/.test(key)) {
            callbacks.onChoose(Number(key) - 1);
        }
    }

    window.addEventListener("keydown", onKeyDown);

    return {
        read() {
            // 没有连续输入需要采样：键盘动作在事件里就派发完了。
        },
        dispose() {
            window.removeEventListener("keydown", onKeyDown);
        },
    };
}
