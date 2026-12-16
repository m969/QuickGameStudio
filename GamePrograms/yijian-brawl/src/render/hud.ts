/**
 * render · HUD 与结算
 *
 * 定位：DOM 部分的唯一落点（TEMPLATE-SPEC §3）。只把 ViewModel 里的文本、比例写进元素，
 *       不做规则判断；接取 / 蓄势 / 胜负全部由内核与 present 算好。
 *
 * 输入：
 *   createHud(actions)      绑定结算重开按钮
 *   hud.update(vm, project) 每帧同步状态栏、排行榜、日志、结算层、姓名牌与飘字
 * 输出：HudHandle
 * 副作用：改写 DOM 内容与样式；重建排行 / 日志 / 结算列表时创建少量 DOM 节点。
 *
 * 池（TEMPLATE-SPEC §4）：姓名牌（16）与飘字（24）都使用固定上限 DOM 池，不随事件无限增长。
 */
import { MAX_SHIELD } from "../kernel/index.ts";
import type { ViewModel, RankingEntry } from "../present/presenter.ts";

/** HUD 操作回调：由 client 接收并转成内核 Intent / UI 状态变更。 */
export interface HudActions {
    restart(): void;
}

/** 世界 → 屏幕投影函数（由 render/scene 提供）。 */
export type Projector = (x: number, y: number, z: number) => { x: number; y: number; visible: boolean };

/** HUD 句柄。 */
export interface HudHandle {
    update(vm: ViewModel, project: Projector): void;
}

/** 姓名牌池条目。 */
interface NameplateEntry {
    root: HTMLDivElement;
    name: HTMLSpanElement;
    bar: HTMLDivElement;
    fill: HTMLSpanElement;
    lastText: string;
    lastColor: string;
    lastWidth: string;
    lastFillColor: string;
}

/** 飘字池条目。 */
interface FloatEntry {
    el: HTMLDivElement;
    lastText: string;
    lastColor: string;
}

/** 姓名牌最大数量（局内 5 名玩家，留余量）。 */
const MAX_NAMEPLATES = 16;
/** 飘字最大数量。 */
const MAX_FLOAT_DOM = 24;

/** 按选择器取页面元素；元素缺失属于页面错误，直接抛错而不是静默失败。 */
function requireEl<T extends HTMLElement>(doc: Document, selector: string): T {
    const el = doc.querySelector(selector);
    if (!el) throw new Error(`HUD 元素不存在：${selector}`);
    return el as T;
}

/** 只在文本变化时写 DOM。 */
function setText(el: HTMLElement, text: string): void {
    if (el.textContent !== text) el.textContent = text;
}

/** 创建 HUD 句柄。 */
export function createHud(actions: HudActions, doc: Document = document): HudHandle {
    const hudTimer = requireEl<HTMLElement>(doc, "#hud-timer");
    const hudBarFill = requireEl<HTMLSpanElement>(doc, "#hud-bar-fill");
    const hudKills = requireEl<HTMLElement>(doc, "#hud-kills");

    const selfName = requireEl<HTMLElement>(doc, "#self-name");
    const selfWeapon = requireEl<HTMLElement>(doc, "#self-weapon");
    const selfHpFill = requireEl<HTMLSpanElement>(doc, "#self-hp-fill");
    const selfHpText = requireEl<HTMLElement>(doc, "#self-hp-text");
    const selfShieldText = requireEl<HTMLElement>(doc, "#self-shield-text");

    const rankList = requireEl<HTMLOListElement>(doc, "#rank-list");
    const logPanel = requireEl<HTMLElement>(doc, "#log-panel");
    const deadHint = requireEl<HTMLElement>(doc, "#dead-hint");
    const deadTime = requireEl<HTMLElement>(doc, "#dead-time");

    const attackButton = requireEl<HTMLButtonElement>(doc, "#attack-btn");
    const attackLabel = requireEl<HTMLElement>(doc, "#attack-label");

    const over = requireEl<HTMLElement>(doc, "#over");
    const overTitle = requireEl<HTMLElement>(doc, "#over-title");
    const overRank = requireEl<HTMLElement>(doc, "#over-rank");
    const overRestart = requireEl<HTMLButtonElement>(doc, "#over-restart");

    const nameplateLayer = requireEl<HTMLElement>(doc, "#nameplate-layer");
    const floatLayer = requireEl<HTMLElement>(doc, "#float-layer");

    overRestart.addEventListener("click", () => actions.restart());

    // ---------- 排行榜 / 日志 / 结算列表缓存 ----------
    let rankSignature = "";
    let logSignature = "";
    let overSignature = "";
    let attackLabelText = "";
    let attackBackground = "";

    function syncRank(ranking: RankingEntry[]): void {
        const signature = ranking.map((entry) => `${entry.id}:${entry.kills}:${entry.deaths}`).join("|");
        if (signature === rankSignature) return;
        rankSignature = signature;
        rankList.replaceChildren();
        ranking.forEach((entry, index) => {
            const li = doc.createElement("li");
            li.className = entry.isHuman ? "rank-row is-human" : "rank-row";

            const indexEl = doc.createElement("span");
            indexEl.className = "rank-index";
            indexEl.textContent = `${index + 1}.`;

            const dot = doc.createElement("span");
            dot.className = "rank-dot";
            dot.style.background = entry.color;

            const nameEl = doc.createElement("span");
            nameEl.className = "rank-name";
            nameEl.textContent = entry.name;

            const scoreEl = doc.createElement("span");
            scoreEl.textContent = `${entry.kills} 杀`;

            li.append(indexEl, dot, nameEl, scoreEl);
            rankList.append(li);
        });
    }

    function syncLog(vm: ViewModel): void {
        const signature = vm.log.map((entry) => `${entry.id}:${entry.text}`).join("|");
        if (signature === logSignature) return;
        logSignature = signature;
        logPanel.replaceChildren();
        for (const entry of vm.log) {
            const line = doc.createElement("div");
            line.style.color = entry.color;
            line.textContent = entry.text;
            logPanel.append(line);
        }
    }

    function syncOver(vm: ViewModel): void {
        const isOver = vm.phase === "over";
        over.hidden = !isOver;
        if (!isOver) {
            if (overSignature !== "") {
                overSignature = "";
                overRank.replaceChildren();
            }
            return;
        }

        setText(overTitle, vm.winner ? `胜者：${vm.winner.name}` : "平局");
        const signature = vm.ranking.map((entry) => `${entry.id}:${entry.kills}:${entry.deaths}`).join("|");
        if (signature === overSignature) return;
        overSignature = signature;
        overRank.replaceChildren();
        vm.ranking.forEach((entry, index) => {
            const row = doc.createElement("div");
            row.style.color = entry.isHuman ? "#1f6f8b" : "#21324a";
            row.textContent = `${index + 1}. ${entry.name} — ${entry.kills} 击败 / ${entry.deaths} 阵亡`;
            overRank.append(row);
        });
    }

    function syncAttackButton(vm: ViewModel): void {
        const human = vm.human;
        const label = human.charging ? "蓄力中" : "一剑斩";
        if (attackLabelText !== label) {
            attackLabelText = label;
            attackLabel.textContent = label;
        }
        let background = "";
        if (human.charging) {
            const deg = Math.round(human.chargeRatio * 360);
            background = `conic-gradient(#ffd166 ${deg}deg, rgba(33, 50, 74, 0.22) ${deg}deg)`;
        }
        if (background !== attackBackground) {
            attackBackground = background;
            attackButton.style.background = background;
        }
    }

    // ---------- 姓名牌池 ----------
    const nameplates: NameplateEntry[] = [];
    function acquireNameplate(): NameplateEntry {
        const root = doc.createElement("div");
        root.className = "nameplate";
        const name = doc.createElement("span");
        name.className = "np-name";
        const bar = doc.createElement("div");
        bar.className = "np-bar";
        const fill = doc.createElement("span");
        fill.className = "np-fill";
        bar.append(fill);
        root.append(name, bar);
        root.style.display = "none";
        nameplateLayer.append(root);
        return { root, name, bar, fill, lastText: "", lastColor: "", lastWidth: "", lastFillColor: "" };
    }

    function syncNameplates(vm: ViewModel, project: Projector): void {
        let used = 0;
        for (const player of vm.players) {
            if (!player.alive) continue;
            if (used >= MAX_NAMEPLATES) break;
            let entry = nameplates[used];
            if (!entry) {
                entry = acquireNameplate();
                nameplates.push(entry);
            }
            used += 1;

            const point = project(player.x, 2.3, player.z);
            if (!point.visible) {
                entry.root.style.display = "none";
                continue;
            }
            entry.root.style.display = "flex";
            entry.root.style.transform = `translate(${point.x}px, ${point.y}px) translate(-50%, -100%)`;

            const shieldText = player.shield > 0 ? ` ${"◆".repeat(player.shield)}` : "";
            const text = `${player.name}${shieldText}`;
            if (entry.lastText !== text) {
                entry.lastText = text;
                entry.name.textContent = text;
            }
            const textColor = player.isHuman ? "#1f6f8b" : "#21324a";
            if (entry.lastColor !== textColor) {
                entry.lastColor = textColor;
                entry.name.style.color = textColor;
            }
            const width = `${Math.round(Math.max(0, Math.min(1, player.maxHp > 0 ? player.hp / player.maxHp : 0)) * 100)}%`;
            if (entry.lastWidth !== width) {
                entry.lastWidth = width;
                entry.fill.style.width = width;
            }
            if (entry.lastFillColor !== player.color) {
                entry.lastFillColor = player.color;
                entry.fill.style.background = player.color;
            }
        }
        for (let i = used; i < nameplates.length; i += 1) nameplates[i].root.style.display = "none";
    }

    // ---------- 飘字池 ----------
    const floats: FloatEntry[] = [];
    function acquireFloat(): FloatEntry {
        const el = doc.createElement("div");
        el.className = "float";
        el.style.display = "none";
        floatLayer.append(el);
        return { el, lastText: "", lastColor: "" };
    }

    function syncFloats(vm: ViewModel, project: Projector): void {
        for (let i = 0; i < vm.floats.length && i < MAX_FLOAT_DOM; i += 1) {
            const float = vm.floats[i];
            let entry = floats[i];
            if (!entry) {
                entry = acquireFloat();
                floats[i] = entry;
            }
            const point = project(float.x, float.y, float.z);
            if (!point.visible) {
                entry.el.style.display = "none";
                continue;
            }
            entry.el.style.display = "block";
            entry.el.style.transform = `translate(${point.x}px, ${point.y}px) translate(-50%, -50%)`;
            entry.el.style.opacity = `${Math.min(1, float.ratio * 1.6)}`;
            if (entry.lastText !== float.text) {
                entry.lastText = float.text;
                entry.el.textContent = float.text;
            }
            if (entry.lastColor !== float.color) {
                entry.lastColor = float.color;
                entry.el.style.color = float.color;
            }
        }
        for (let i = vm.floats.length; i < floats.length; i += 1) floats[i].el.style.display = "none";
    }

    // ---------- 每帧更新入口 ----------
    function update(vm: ViewModel, project: Projector): void {
        const human = vm.human;

        // 顶部
        setText(hudTimer, `${vm.hud.seconds} 秒`);
        hudBarFill.style.width = `${Math.round(vm.hud.ratio * 100)}%`;
        setText(hudKills, `击败 ${human.kills}`);

        // 自身状态
        setText(selfName, human.name);
        setText(selfWeapon, human.weaponName);
        selfWeapon.style.color = human.weaponColor;
        selfHpFill.style.width = `${Math.round(Math.max(0, Math.min(1, human.maxHp > 0 ? human.hp / human.maxHp : 0)) * 100)}%`;
        setText(selfHpText, `${Math.max(0, Math.ceil(human.hp))} / ${human.maxHp}`);
        const filled = Math.max(0, Math.min(MAX_SHIELD, human.shield));
        setText(selfShieldText, `护盾：${"◆".repeat(filled)}${"◇".repeat(MAX_SHIELD - filled)}`);

        // 阵亡提示
        const showDead = !human.alive && vm.phase === "playing";
        deadHint.hidden = !showDead;
        if (showDead) setText(deadTime, `${Math.max(0, Math.ceil(human.respawnIn))}`);

        syncAttackButton(vm);
        syncRank(vm.ranking);
        syncLog(vm);
        syncOver(vm);
        syncNameplates(vm, project);
        syncFloats(vm, project);
    }

    return { update };
}
