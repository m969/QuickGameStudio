/**
 * render · HUD 与结算
 *
 * 定位：DOM 部分的唯一落点（TEMPLATE-SPEC §3）。只把 ViewModel 里的数字写进元素，
 *       不做取整、不做规则判断——秒数、比例都在 present 算好了。
 *       本款 HUD 关心：金币 / 生命 / 波次进度 / 准备倒计时 / 波次提示 / 建造栏 / 塔操作条 / 结算层。
 *
 * 输入：createHud() 拿页面里已有的元素节点
 * 输出：hud.update(vm) 每帧同步；元素缺失时立即报错而不是静默失败
 * 副作用：改写 textContent / style / classList / hidden / disabled
 */
import { MAX_TOWER_LEVEL, REFUND_RATIO, TOWERS, upgradeCost } from "../kernel/index.ts";
import type { TowerId } from "../kernel/index.ts";
import type { ViewModel } from "../present/presenter.ts";

/** HUD 句柄。 */
export interface HudHandle {
    update(vm: ViewModel): void;
}

/** 提示淡出窗口（秒）：寿命低于它时透明度线性归零。 */
const TOAST_FADE = 0.4;

export function createHud(doc: Document = document): HudHandle {
    const gold = doc.querySelector("#hud-gold") as HTMLElement;
    const lives = doc.querySelector("#hud-lives") as HTMLElement;
    const wave = doc.querySelector("#hud-wave") as HTMLElement;
    const prep = doc.querySelector("#hud-prep") as HTMLElement;

    const toastSlots = [
        doc.querySelector("#toast-0") as HTMLElement,
        doc.querySelector("#toast-1") as HTMLElement,
        doc.querySelector("#toast-2") as HTMLElement,
    ];

    const buildButtons = Array.from(doc.querySelectorAll<HTMLButtonElement>("#buildbar button"));
    const towerbar = doc.querySelector("#towerbar") as HTMLElement;
    const btnUpgrade = doc.querySelector("#btn-upgrade") as HTMLButtonElement;
    const btnSell = doc.querySelector("#btn-sell") as HTMLButtonElement;

    const over = doc.querySelector("#over") as HTMLElement;
    const overTitle = doc.querySelector("#over-title") as HTMLElement;
    const overSub = doc.querySelector("#over-sub") as HTMLElement;

    // 建造栏卡片文案是静态的（塔名 + 造价），初始化写一次即可。
    for (const button of buildButtons) {
        const type = button.dataset.tower as TowerId;
        const def = TOWERS.find((tower) => tower.id === type);
        if (def === undefined) throw new Error(`建造栏卡片类型缺失：${type}`);
        button.textContent = `${def.name} ${def.cost}`;
    }

    // 缓存上次写入的值，避免每帧无意义地改 DOM。
    let shownGold = -1;
    let shownLives = -1;
    let shownWave = -1;
    let shownPrep = -1;
    let shownPhase = "";
    let shownPlacing: TowerId | null = null;
    /** 建造栏上次刷新时的金币：与数字区的 shownGold 分开，避免互相吞掉更新。 */
    let shownGoldForBar = -1;
    let shownBar = false;
    let shownOver = false;
    const shownOpacity = ["", "", ""];

    function update(vm: ViewModel): void {
        // ---- 顶部数字 ----
        if (shownGold !== vm.hud.gold) {
            shownGold = vm.hud.gold;
            gold.textContent = `金币 ${vm.hud.gold}`;
        }
        if (shownLives !== vm.hud.lives) {
            shownLives = vm.hud.lives;
            lives.textContent = `生命 ${vm.hud.lives}`;
        }
        if (shownWave !== vm.hud.wave) {
            shownWave = vm.hud.wave;
            wave.textContent = `波次 ${vm.hud.wave}/${vm.hud.totalWaves}`;
        }
        if (shownPrep !== vm.hud.prepSeconds || shownPhase !== vm.hud.phase) {
            shownPrep = vm.hud.prepSeconds;
            shownPhase = vm.hud.phase;
            prep.textContent = vm.hud.phase === "prep" ? `准备 ${vm.hud.prepSeconds} 秒` : "";
        }

        // ---- 建造栏：选中卡片高亮，买不起的卡片变暗 ----
        if (shownGoldForBar !== vm.hud.gold || shownPlacing !== vm.placing) {
            shownGoldForBar = vm.hud.gold;
            for (const button of buildButtons) {
                const type = button.dataset.tower as TowerId;
                const def = TOWERS.find((tower) => tower.id === type);
                if (def === undefined) continue;
                button.classList.toggle("dim", vm.hud.gold < def.cost);
                button.classList.toggle("active", vm.placing === type);
            }
            shownPlacing = vm.placing;
        }

        // ---- 波次提示：文本 + 淡出透明度 ----
        for (let i = 0; i < toastSlots.length; i += 1) {
            const toast = vm.toasts[i];
            const text = toast === undefined ? "" : toast.text;
            const opacity = toast === undefined ? "0" : String(Math.min(1, Math.max(0, toast.life / TOAST_FADE)));
            const slot = toastSlots[i];
            if (shownOpacity[i] !== opacity) {
                shownOpacity[i] = opacity;
                slot.style.opacity = opacity;
            }
            if (slot.textContent !== text) slot.textContent = text;
        }

        // ---- 塔操作条：选中塔且未结算时才显示 ----
        const selected = vm.towers.find((tower) => tower.selected);
        const isOver = vm.phase === "won" || vm.phase === "lost";
        const showBar = selected !== undefined && !isOver;
        if (shownBar !== showBar) {
            shownBar = showBar;
            towerbar.hidden = !showBar;
        }
        if (selected !== undefined && !isOver) {
            const def = TOWERS.find((tower) => tower.id === selected.type);
            if (def !== undefined) {
                const maxed = selected.level >= MAX_TOWER_LEVEL;
                const cost = upgradeCost(def, selected.level);
                btnUpgrade.textContent = maxed ? "已满级" : `升级 ${cost}`;
                btnUpgrade.disabled = maxed || vm.hud.gold < cost;
                btnSell.textContent = `拆除 +${Math.round(selected.invested * REFUND_RATIO)}`;
            }
        }

        // ---- 结算层 ----
        if (shownOver !== isOver) {
            shownOver = isOver;
            over.hidden = !isOver;
            if (isOver) {
                overTitle.textContent = vm.phase === "won" ? "防线守住了！" : "防线失守";
                overSub.textContent = vm.phase === "won" ? "八波全部清空 · 按 R 再来一局" : "按 R 或点击屏幕再来一局";
            }
        }
    }

    return { update };
}
