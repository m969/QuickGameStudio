/**
 * client · 输入采集
 *
 * 定位：把设备事件翻译成"意图原料"，再由 main 转成 kernel 的 Intent。
 *       这一层可以读 DOM、可以拿 canvas 坐标，但不做任何规则判断
 *       （能不能建塔、升级要花多少钱，都是 kernel 说了算）。
 *
 * 本款没有方向控制：输入全是"点"——
 *   画布点击   → 选了塔类型时在该格建塔；否则选中已有塔（点空地取消选中）
 *   建造栏卡片点击（或数字键 1/2/3）→ 选中/取消塔类型
 *   塔操作条按钮点击 → 升级 / 拆除选中的塔
 *   R 键或结算层点击 → 重开（由 main 按阶段决定放行与否）
 *
 * 屏幕坐标 → 世界坐标的换算由 render 层的 pickGround 提供（射线检测只在渲染层）。
 */
import type { TowerId, Vec2 } from "../kernel/index.ts";

/** 一帧的输入原料。main 负责把它转成 Intent 并维护选中状态。 */
export interface InputFrame {
    /** 指针在地面上的世界落点（按住期间才更新，供建造预览用）；否则 null。 */
    aim: Vec2 | null;
    /** 本帧画布点击的世界落点（main 负责取整成格并做命中判断）。 */
    tap: Vec2 | null;
    /** 本帧点击的建造栏卡片类型（main 翻转选中：点同卡 = 取消）。 */
    placingToggle: TowerId | null;
    /** 本帧塔操作条按钮动作。 */
    action: "upgrade" | "sell" | null;
    /** 本帧是否发生了重开（R 键 / 结算层点击）。 */
    restart: boolean;
}

export interface InputHandle {
    read(): InputFrame;
    dispose(): void;
}

/** 数字键 → 塔类型的映射（与建造栏卡片同序）。 */
const KEY_TO_TOWER: Record<string, TowerId> = { "1": "arrow", "2": "cannon", "3": "frost" };

/**
 * @param canvas     接收指针事件的元素
 * @param pickGround 屏幕坐标 → 地面世界点；由 render 层提供（client 不自己算射线）
 */
export function createInput(canvas: HTMLCanvasElement, pickGround: (clientX: number, clientY: number) => Vec2 | null): InputHandle {
    let aim: Vec2 | null = null;
    let tap: Vec2 | null = null;
    let placingToggle: TowerId | null = null;
    let action: "upgrade" | "sell" | null = null;
    let restart = false;

    const buildButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("#buildbar button"));
    const btnUpgrade = document.querySelector("#btn-upgrade");
    const btnSell = document.querySelector("#btn-sell");
    const overLayer = document.querySelector("#over");

    const onKeyDown = (event: KeyboardEvent): void => {
        const key = event.key.toLowerCase();
        if (key === "r") restart = true;
        const tower = KEY_TO_TOWER[key];
        if (tower !== undefined) placingToggle = tower;
    };

    const onBuildClick = (event: Event): void => {
        const button = event.currentTarget as HTMLButtonElement;
        placingToggle = button.dataset.tower as TowerId;
    };

    const onUpgradeClick = (): void => {
        action = "upgrade";
    };

    const onSellClick = (): void => {
        action = "sell";
    };

    // 结算层铺满屏幕（z-index 最高），点它 = 重开；画布在结算期收不到点击。
    const onOverClick = (): void => {
        restart = true;
    };

    const onPointerDown = (event: PointerEvent): void => {
        aim = pickGround(event.clientX, event.clientY);
        tap = aim;
        // 捕获指针：拖出画布后仍能继续收到 move，预览不会断。
        canvas.setPointerCapture(event.pointerId);
    };

    const onPointerMove = (event: PointerEvent): void => {
        // 只有按着指针时才更新落点，纯粹移动鼠标不该改变预览。
        if (aim) aim = pickGround(event.clientX, event.clientY);
    };

    const onPointerUp = (): void => {
        aim = null;
    };

    window.addEventListener("keydown", onKeyDown);
    buildButtons.forEach((button) => button.addEventListener("click", onBuildClick));
    btnUpgrade?.addEventListener("click", onUpgradeClick);
    btnSell?.addEventListener("click", onSellClick);
    overLayer?.addEventListener("click", onOverClick);
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);

    function read(): InputFrame {
        const frame: InputFrame = { aim, tap, placingToggle, action, restart };
        // 一次性标记读一次就清，避免"按过一次之后每帧都重开/都建塔"。
        // aim 是持续量（按住期间供预览用），不清。
        tap = null;
        placingToggle = null;
        action = null;
        restart = false;
        return frame;
    }

    function dispose(): void {
        window.removeEventListener("keydown", onKeyDown);
        buildButtons.forEach((button) => button.removeEventListener("click", onBuildClick));
        btnUpgrade?.removeEventListener("click", onUpgradeClick);
        btnSell?.removeEventListener("click", onSellClick);
        overLayer?.removeEventListener("click", onOverClick);
        canvas.removeEventListener("pointerdown", onPointerDown);
        canvas.removeEventListener("pointermove", onPointerMove);
        canvas.removeEventListener("pointerup", onPointerUp);
        canvas.removeEventListener("pointercancel", onPointerUp);
    }

    return { read, dispose };
}
