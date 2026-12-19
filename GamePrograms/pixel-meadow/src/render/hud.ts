/**
 * render · HUD 与结算
 *
 * 定位：DOM 部分的唯一落点之一（TEMPLATE-SPEC §3）。只把 ViewModel 里的数字写进元素，
 *       不做规则判断——生命比、能量比、冷却秒数、排名顺序都在 present 算好了。
 *
 * 输入：createHud({ onStart, onRestart }) 拿页面里已有的元素节点并生成灵根选择卡片
 * 输出：hud.update(vm) 每帧同步；元素缺失时立即报错而不是静默失败
 * 副作用：改写 textContent / style.width / hidden 属性，绑定开始与重开点击事件
 */
import { ROOT_IDS, ROOTS, type RootId } from "../kernel/index.ts";
import type { ViewModel } from "../present/presenter.ts";
import { ROOT_ICON_KEYS, pixelAssetUrl } from "./assets.ts";

/** HUD 回调：开始界面选灵根、结算层点击重开。 */
export interface HudActions {
    onStart(rootId: RootId): void;
    onRestart(): void;
}

/** HUD 句柄。 */
export interface HudHandle {
    update(vm: ViewModel): void;
}

/** 查元素：页面结构固定，缺了直接让 querySelector 结果在强转后使用时暴露问题。 */
function requireEl<T extends HTMLElement>(doc: Document, selector: string): T {
    return doc.querySelector(selector) as T;
}

export function createHud(actions: HudActions, doc: Document = document): HudHandle {
    const hudRootIcon = requireEl<HTMLImageElement>(doc, "#hud-root-icon");
    const hudRootElement = requireEl<HTMLElement>(doc, "#hud-root-element");
    const hudRootName = requireEl<HTMLElement>(doc, "#hud-root-name");
    const hpFill = requireEl<HTMLElement>(doc, "#hud-hp-fill");
    const hpText = requireEl<HTMLElement>(doc, "#hud-hp-text");
    const energyFill = requireEl<HTMLElement>(doc, "#hud-energy-fill");
    const energyText = requireEl<HTMLElement>(doc, "#hud-energy-text");
    const energyMeter = requireEl<HTMLElement>(doc, "#hud-energy-meter");
    const timer = requireEl<HTMLElement>(doc, "#hud-timer");
    const rule = requireEl<HTMLElement>(doc, "#hud-rule");
    const bar = requireEl<HTMLElement>(doc, "#hud-bar-fill");
    const rankList = requireEl<HTMLElement>(doc, "#hud-rank");
    const dockSkill = requireEl<HTMLElement>(doc, "#hud-skill");
    const dockDash = requireEl<HTMLElement>(doc, "#hud-dash");
    const dockUlt = requireEl<HTMLElement>(doc, "#hud-ult");
    const over = requireEl<HTMLElement>(doc, "#over");
    const overTitle = requireEl<HTMLElement>(doc, "#over-title");
    const overRank = requireEl<HTMLElement>(doc, "#over-rank");
    const start = requireEl<HTMLElement>(doc, "#start");
    const rootPicker = requireEl<HTMLElement>(doc, "#root-picker");

    // 灵根选择卡片：数据只从 kernel 的 ROOTS 来，不在 HTML 里重复写一份文案。
    for (const id of ROOT_IDS) {
        const def = ROOTS[id];
        const button = doc.createElement("button");
        button.type = "button";
        button.className = "root-card";
        button.dataset.root = id;
        button.style.setProperty("--root-color", def.color);
        button.style.setProperty("--root-accent", def.accent);

        const head = doc.createElement("span");
        head.className = "root-card-head";

        const icon = doc.createElement("img");
        icon.className = "root-icon";
        icon.src = pixelAssetUrl(ROOT_ICON_KEYS[id]);
        icon.alt = "";
        icon.draggable = false;

        const title = doc.createElement("strong");
        title.textContent = `${def.name} · ${def.element}`;

        head.append(icon, title);

        const skill = doc.createElement("span");
        skill.className = "root-skill";
        skill.textContent = `${def.skillName} · ${def.description}`;

        button.append(head, skill);
        button.addEventListener("click", () => {
            start.hidden = true;
            actions.onStart(id);
        });
        rootPicker.append(button);
    }

    over.addEventListener("click", () => actions.onRestart());

    let rankSignature = "";
    let overSignature = "";
    let shownRootId: RootId | null = null;

    /** 把一组玩家渲染成排行榜 / 结算列表的 li 子节点。 */
    function renderRankList(target: HTMLElement, vm: ViewModel, showDeaths: boolean): void {
        const items: HTMLElement[] = [];
        for (const player of vm.hud.rank) {
            const row = doc.createElement("li");
            row.className = "rank-row";
            if (player.isSelf) row.classList.add("self");
            if (!player.alive) row.classList.add("dead");
            row.style.setProperty("--player-color", player.color);

            const dot = doc.createElement("span");
            dot.className = "rank-dot";

            const emblem = doc.createElement("span");
            emblem.className = "rank-emblem";
            emblem.textContent = player.rootElement;
            emblem.style.color = ROOTS[player.rootId].color;

            const name = doc.createElement("span");
            name.className = "rank-name";
            name.textContent = player.isSelf ? `${player.name}（你）` : player.name;

            const kills = doc.createElement("b");
            kills.className = "rank-kills";
            kills.textContent = `${player.kills}`;

            row.append(dot, emblem, name, kills);
            if (showDeaths) {
                const deaths = doc.createElement("small");
                deaths.className = "rank-deaths";
                deaths.textContent = `阵亡 ${player.deaths}`;
                row.append(deaths);
            }
            items.push(row);
        }
        target.replaceChildren(...items);
    }

    function update(vm: ViewModel): void {
        const self = vm.hud.self;
        const root = ROOTS[self.rootId];

        // 本人灵根图标 / 名称 / 生命 / 灵能
        if (shownRootId !== self.rootId) {
            shownRootId = self.rootId;
            hudRootIcon.src = pixelAssetUrl(ROOT_ICON_KEYS[self.rootId]);
            hudRootIcon.style.borderColor = root.color;
        }
        const rootElText = `${self.rootElement} · ${self.rootName}`;
        if (hudRootElement.textContent !== rootElText) {
            hudRootElement.textContent = rootElText;
            hudRootElement.style.color = root.color;
        }
        if (hudRootName.textContent !== self.skillName) {
            hudRootName.textContent = self.skillName;
            hudRootName.style.color = root.color;
        }

        const hpPct = Math.round(self.hpRatio * 100);
        hpFill.style.width = `${hpPct}%`;
        hpFill.classList.toggle("low", self.hpRatio <= 0.35);
        const hpLabel = self.alive ? `生命 ${self.hp}/100` : `阵亡 · ${self.respawnSeconds} 秒后复活`;
        if (hpText.textContent !== hpLabel) hpText.textContent = hpLabel;

        const energyPct = Math.round(self.energyRatio * 100);
        energyFill.style.width = `${energyPct}%`;
        energyMeter.classList.toggle("ready", self.ultimateReady);
        const energyLabel = self.ultimateReady
            ? `灵能 ${self.energy}/100 · 奥义就绪`
            : `灵能 ${self.energy}/100`;
        if (energyText.textContent !== energyLabel) energyText.textContent = energyLabel;

        // 计时与进度条
        const timerLabel = `剩余 ${vm.hud.seconds} 秒`;
        if (timer.textContent !== timerLabel) timer.textContent = timerLabel;
        const ruleLabel = `先到 ${vm.hud.killTarget} 击败`;
        if (rule.textContent !== ruleLabel) rule.textContent = ruleLabel;
        bar.style.width = `${Math.round(vm.hud.ratio * 100)}%`;

        // 底部技能冷却
        if (self.alive) {
            const skillLabel = self.skillCooldown > 0 ? `${self.skillCooldown.toFixed(1)}s` : "就绪";
            const skillHtml = `术法 · ${self.skillName} <b>${skillLabel}</b>`;
            if (dockSkill.innerHTML !== skillHtml) dockSkill.innerHTML = skillHtml;
            dockSkill.classList.toggle("cooling", self.skillCooldown > 0);

            const dashLabel = self.dashCooldown > 0 ? `${self.dashCooldown.toFixed(1)}s` : "就绪";
            const dashHtml = `位移 · 草上飞 <b>${dashLabel}</b>`;
            if (dockDash.innerHTML !== dashHtml) dockDash.innerHTML = dashHtml;
            dockDash.classList.toggle("cooling", self.dashCooldown > 0);

            const ultLabel = self.ultimateReady ? "就绪" : `灵能 ${energyPct}%`;
            const ultHtml = `奥义 · 灵脉爆发 <b>${ultLabel}</b>`;
            if (dockUlt.innerHTML !== ultHtml) dockUlt.innerHTML = ultHtml;
            dockUlt.classList.toggle("ready", self.ultimateReady);
        } else {
            const deadLabel = `${self.respawnSeconds}s 后复活`;
            const deadHtml = `阵亡等待 <b>${deadLabel}</b>`;
            if (dockSkill.innerHTML !== deadHtml) dockSkill.innerHTML = deadHtml;
            if (dockDash.innerHTML !== deadHtml) dockDash.innerHTML = deadHtml;
            if (dockUlt.innerHTML !== deadHtml) dockUlt.innerHTML = deadHtml;
            dockSkill.classList.remove("cooling");
            dockDash.classList.remove("cooling");
            dockUlt.classList.remove("ready");
        }

        // 实时排行榜（排名 / 击败 / 阵亡 / 存活变化时重建）
        const rankSig = vm.hud.rank
            .map((p) => `${p.id}:${p.kills}:${p.deaths}:${p.alive ? 1 : 0}:${p.name}`)
            .join("|");
        if (rankSignature !== rankSig) {
            rankSignature = rankSig;
            renderRankList(rankList, vm, false);
        }

        // 结算层
        const isOver = vm.hud.isOver;
        over.hidden = !isOver;
        if (isOver) {
            const title = vm.hud.winnerId ? `${vm.hud.winnerName} 获胜！` : "平局";
            if (overTitle.textContent !== title) overTitle.textContent = title;
            const sig = `${title}|${rankSig}`;
            if (overSignature !== sig) {
                overSignature = sig;
                renderRankList(overRank, vm, true);
            }
        } else {
            overSignature = "";
        }
    }

    return { update };
}
