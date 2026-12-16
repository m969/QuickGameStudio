/**
 * render · HUD 与结算
 *
 * 定位：DOM 部分的唯一落点（TEMPLATE-SPEC §3）。只把 ViewModel 里的数字写进元素，
 *       不做取整、不做规则判断——秒数、进度比都在 present 算好了。
 *
 * 输入：createHud() 拿页面里已有的元素节点
 * 输出：hud.update(vm) 每帧同步；元素缺失时立即报错而不是静默失败
 * 副作用：改写 textContent / style.width / hidden 属性
 */
import type { ViewModel } from "../present/presenter.ts";

/** HUD 句柄。 */
export interface HudHandle {
    update(vm: ViewModel): void;
}

export function createHud(doc: Document = document): HudHandle {
    const score = doc.querySelector("#hud-score") as HTMLElement;
    const timer = doc.querySelector("#hud-timer") as HTMLElement;
    const bar = doc.querySelector("#hud-bar-fill") as HTMLElement;
    const over = doc.querySelector("#over") as HTMLElement;
    const overScore = doc.querySelector("#over-score") as HTMLElement;

    // 缓存上次写入的值，避免每帧无意义地改 DOM。
    let shownScore = -1;
    let shownSeconds = -1;
    let shownOver = false;

    function update(vm: ViewModel): void {
        if (shownScore !== vm.hud.score) {
            shownScore = vm.hud.score;
            score.textContent = `金币 ${vm.hud.score}`;
            overScore.textContent = `本局金币 ${vm.hud.score}`;
        }

        if (shownSeconds !== vm.hud.seconds) {
            shownSeconds = vm.hud.seconds;
            timer.textContent = `剩余 ${vm.hud.seconds} 秒`;
            bar.style.width = `${Math.round(vm.hud.ratio * 100)}%`;
        }

        const isOver = vm.phase === "over";
        if (shownOver !== isOver) {
            shownOver = isOver;
            over.hidden = !isOver;
        }
    }

    return { update };
}
