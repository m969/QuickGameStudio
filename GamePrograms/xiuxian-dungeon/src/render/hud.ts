/**
 * render · HUD（Boss 血条 / 玩家血条 / 技能盘 / 飘字 / 结算）
 *
 * 定位：DOM 部分的唯一落点（TEMPLATE-SPEC §3）。只把 ViewModel 写进元素。
 *
 * 竖屏布局：
 *   顶部  Boss 名字 + 血条 + 动作标签
 *   左上  玩家血条（境界名）
 *   右下  三个技能圆钮（CD 用锥形遮罩扫过）
 *   中间  伤害飘字层（pointer-events: none）
 *   全屏  结算层（胜利 / 力竭）
 *
 * 输入：createHud(callbacks) —— 技能按钮与结算按钮的动作回调给 client
 * 输出：hud.update(vm) 每帧同步；hud.showToast(text) 显示一句提示
 */
import { SKILLS } from "../kernel/index.ts";
import type { SkillView, ViewModel } from "../present/presenter.ts";

export interface HudCallbacks {
    /** 点技能按钮（0..2）。 */
    onSkill(slot: number): void;
    /** 点"再来一局"。 */
    onRestart(): void;
}

export interface HudHandle {
    update(vm: ViewModel): void;
    showToast(text: string): void;
    /** 联机时显示房号（单机不调用）。 */
    showRoom(code: string): void;
}

/** 秒数 → m:ss。 */
function formatClock(seconds: number): string {
    const safe = Math.max(0, Math.ceil(seconds));
    const minutes = Math.floor(safe / 60);
    return `${minutes}:${String(safe % 60).padStart(2, "0")}`;
}

export function createHud(callbacks: HudCallbacks, doc: Document = document): HudHandle {
    const bossName = doc.querySelector("#boss-name") as HTMLElement;
    const bossAction = doc.querySelector("#boss-action") as HTMLElement;
    const bossFill = doc.querySelector("#boss-hp-fill") as HTMLElement;
    const bossText = doc.querySelector("#boss-hp-text") as HTMLElement;
    const bossTimer = doc.querySelector("#boss-timer") as HTMLElement;

    const playerRealm = doc.querySelector("#player-realm") as HTMLElement;
    const playerFill = doc.querySelector("#player-hp-fill") as HTMLElement;
    const playerText = doc.querySelector("#player-hp-text") as HTMLElement;

    const roomCode = doc.querySelector("#room-code") as HTMLElement;
    const partyBar = doc.querySelector("#party") as HTMLElement;
    const skillsBar = doc.querySelector("#skills") as HTMLElement;
    const floatLayer = doc.querySelector("#float-layer") as HTMLElement;
    const toast = doc.querySelector("#toast") as HTMLElement;
    const over = doc.querySelector("#over") as HTMLElement;
    const overTitle = doc.querySelector("#over-title") as HTMLElement;
    const overDetail = doc.querySelector("#over-detail") as HTMLElement;
    const restartButton = doc.querySelector("#over-restart") as HTMLButtonElement;

    // ---- 技能盘：三个圆钮一次建好 ----
    interface SkillNode {
        root: HTMLButtonElement;
        cdMask: HTMLElement;
        cdText: HTMLElement;
    }
    const skillNodes: SkillNode[] = [];

    for (let slot = 0; slot < SKILLS.length; slot += 1) {
        const def = SKILLS[slot];
        const button = doc.createElement("button");
        button.type = "button";
        button.className = "skill";
        button.dataset.slot = String(slot);

        const label = doc.createElement("span");
        label.className = "skill-name";
        label.textContent = def.name;

        const cdMask = doc.createElement("span");
        cdMask.className = "skill-cd";

        const cdText = doc.createElement("span");
        cdText.className = "skill-cd-text";

        button.append(cdMask, cdText, label);
        button.addEventListener("click", () => callbacks.onSkill(slot));
        skillsBar.append(button);
        skillNodes.push({ root: button, cdMask, cdText });
    }

    restartButton.addEventListener("click", () => callbacks.onRestart());

    // ---- 队伍列表：最多 4 行，按需创建 ----
    interface PartyRow {
        root: HTMLElement;
        name: HTMLElement;
        fill: HTMLElement;
    }
    const partyRows: PartyRow[] = [];

    function syncParty(vm: ViewModel): void {
        // 单机只有自己一个人，不显示队伍列表（左上角那套已经够了）。
        if (vm.players.length <= 1) {
            partyBar.hidden = true;
            return;
        }
        partyBar.hidden = false;

        while (partyRows.length < vm.players.length) {
            const root = doc.createElement("div");
            root.className = "party-row";

            const name = doc.createElement("span");
            name.className = "party-name";

            const bar = doc.createElement("div");
            bar.className = "party-bar";
            const fill = doc.createElement("span");
            bar.append(fill);

            root.append(name, bar);
            partyBar.append(root);
            partyRows.push({ root, name, fill });
        }

        for (let i = 0; i < partyRows.length; i += 1) {
            const row = partyRows[i];
            const player = vm.players[i];

            if (!player) {
                row.root.hidden = true;
                continue;
            }

            row.root.hidden = false;
            row.root.classList.toggle("self", player.isSelf);
            row.root.classList.toggle("down", !player.alive);
            const label = `${player.isSelf ? "我 " : ""}${player.name}`;
            if (row.name.textContent !== label) row.name.textContent = label;
            row.fill.style.width = `${Math.round((player.hp / player.maxHp) * 100)}%`;
        }
    }

    // ---- 飘字池 ----
    const floatNodes: HTMLElement[] = [];

    /** 本地提示（不由内核产出，比如"存档"类消息）。 */
    let localToast = "";
    let localToastUntil = 0;

    const shown = {
        bossHp: -1,
        bossMax: -1,
        bossAction: "",
        timer: -1,
        playerHp: -1,
        playerMax: -1,
        realm: "",
        phase: "",
        skillRatio: [-1, -1, -1] as number[],
        skillCd: [-1, -1, -1] as number[],
        toastText: "",
    };

    function update(vm: ViewModel): void {
        const hud = vm.hud;

        if (shown.bossHp !== hud.bossHp || shown.bossMax !== hud.bossMaxHp) {
            shown.bossHp = hud.bossHp;
            shown.bossMax = hud.bossMaxHp;
            bossFill.style.width = `${Math.round(hud.bossRatio * 100)}%`;
            bossText.textContent = `${hud.bossHp} / ${hud.bossMaxHp}`;
        }
        if (shown.bossAction !== hud.bossAction) {
            shown.bossAction = hud.bossAction;
            bossAction.textContent = hud.bossAction;
            bossAction.classList.toggle("warn", hud.bossAction === "冲撞预警" || hud.bossAction === "冲撞中");
        }
        if (shown.timer !== hud.timeLeft) {
            shown.timer = hud.timeLeft;
            bossTimer.textContent = formatClock(hud.timeLeft);
        }

        if (shown.playerHp !== hud.playerHp || shown.playerMax !== hud.playerMaxHp) {
            shown.playerHp = hud.playerHp;
            shown.playerMax = hud.playerMaxHp;
            playerFill.style.width = `${Math.round(hud.playerRatio * 100)}%`;
            playerText.textContent = `${hud.playerHp} / ${hud.playerMaxHp}`;
        }
        if (shown.realm !== hud.realm) {
            shown.realm = hud.realm;
            playerRealm.textContent = hud.realm;
            bossName.textContent = "赤焰魔胎";
        }

        syncSkills(hud.skills);
        syncFloats(vm);
        syncParty(vm);

        const external = vm.toast?.text ?? "";
        const local = performance.now() < localToastUntil ? localToast : "";
        const toastText = external || local;
        if (shown.toastText !== toastText) {
            shown.toastText = toastText;
            toast.textContent = toastText;
            toast.classList.toggle("show", toastText !== "");
        }

        if (shown.phase !== hud.phase) {
            shown.phase = hud.phase;
            const finished = hud.phase === "victory" || hud.phase === "defeat";
            over.hidden = !finished;
            overTitle.textContent = hud.phase === "victory" ? "斩妖成功" : "力竭不敌";
            overDetail.textContent =
                hud.phase === "victory"
                    ? `用时 ${formatClock(180 - hud.timeLeft)}，剩余气血 ${hud.playerHp}`
                    : `魔胎还剩 ${Math.round(hud.bossRatio * 100)}% 气血`;
        }
    }

    /** 技能钮：就绪时亮、冷却时用锥形遮罩扫过并显示秒数。 */
    function syncSkills(skills: SkillView[]): void {
        for (let i = 0; i < skillNodes.length; i += 1) {
            const node = skillNodes[i];
            const skill = skills[i];
            if (!skill) continue;

            const ratio = Math.round(skill.ratio * 100) / 100;
            const cd = Math.ceil(skill.cd * 10) / 10;

            if (shown.skillRatio[i] !== ratio) {
                shown.skillRatio[i] = ratio;
                node.root.classList.toggle("ready", ratio >= 1);
                // 用锥形渐变当遮罩：比例越大缺口越小，视觉上像"充能"。
                node.cdMask.style.background =
                    ratio >= 1 ? "none" : `conic-gradient(rgba(6,8,14,.72) ${ratio * 360}deg, transparent 0deg)`;
            }
            if (shown.skillCd[i] !== cd) {
                shown.skillCd[i] = cd;
                node.cdText.textContent = cd > 0.05 ? cd.toFixed(1) : "";
            }
        }
    }

    /** 伤害飘字：池化 DOM 节点，位置与透明度都来自 present 算好的屏幕坐标。 */
    function syncFloats(vm: ViewModel): void {
        while (floatNodes.length < vm.floatCount) {
            const node = doc.createElement("div");
            node.className = "float";
            floatLayer.append(node);
            floatNodes.push(node);
        }

        for (let i = 0; i < floatNodes.length; i += 1) {
            const node = floatNodes[i];
            if (i >= vm.floatCount) {
                node.style.visibility = "hidden";
                continue;
            }

            const float = vm.floats[i];
            node.style.visibility = "visible";
            node.style.opacity = float.life.toFixed(3);
            node.style.transform = `translate(-50%, -50%) translate(${float.x.toFixed(1)}px, ${float.y.toFixed(1)}px)`;
            node.className = `float${float.target === "player" ? " self" : ""}${float.crit ? " crit" : ""}`;
            if (node.textContent !== float.text) node.textContent = float.text;
        }
    }

    function showRoom(code: string): void {
        roomCode.hidden = false;
        roomCode.textContent = `房号 ${code}`;
    }

    function showToast(text: string): void {
        localToast = text;
        localToastUntil = performance.now() + 1800;
    }

    return { update, showToast, showRoom };
}
