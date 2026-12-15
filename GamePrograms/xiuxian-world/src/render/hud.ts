/**
 * render · HUD 与交互面板
 *
 * 定位：DOM 部分的唯一落点（TEMPLATE-SPEC §3）。只把 ViewModel 里的文本、比例写进页面元素，
 *       不做规则判断；所有数据与是否可接/可交的判定都在 present 算好。
 *
 * 输入：
 *   createHud(actions)      绑定页面元素与按钮回调（actions 由 client 转成意图）
 *   hud.update(vm, project)  每帧同步状态、对话、背包、日志、姓名牌与飘字
 * 输出：HudHandle
 * 副作用：改写 DOM 内容与样式；重建技能栏/对话目标/背包列表时创建少量 DOM 节点。
 *
 * 池（TEMPLATE-SPEC §4）：姓名牌与飘字都使用固定上限的 DOM 池，运行期不随事件无限增长。
 */
import type { ViewModel, HudObjective } from "../present/presenter.ts";

/** HUD 操作回调：由 client 接收并转成内核 Intent / UI 状态变更。 */
export interface HudActions {
    useSkill(skillId: string): void;
    acceptQuest(questId: string): void;
    turnInQuest(questId: string): void;
    closeDialogue(): void;
    toggleInventory(): void;
    equipItem(itemId: string): void;
    unequipSlot(slot: "weapon" | "armor"): void;
    useItem(itemId: string): void;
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
    lastName: string;
    lastColor: string;
    lastBarVisible: boolean;
    lastFillWidth: string;
    lastFillColor: string;
}

/** 飘字池条目。 */
interface FloatEntry {
    el: HTMLDivElement;
    lastName: string;
    lastColor: string;
}

/** 姓名牌最大数量（附近实体上限，超出不显示最远的）。 */
const MAX_NAMEPLATES = 160;
/** 飘字最大数量，与 present 的容量对齐。 */
const MAX_FLOAT_DOM = 32;

/** 按选择器取页面元素；元素缺失属于模板/页面错误，直接抛错而不是静默失败。 */
function requireEl<T extends HTMLElement>(doc: Document, selector: string): T {
    const el = doc.querySelector(selector);
    if (!el) throw new Error(`HUD 元素不存在：${selector}`);
    return el as T;
}

/** 只在文本变化时写 DOM，减少无意义重绘。 */
function setText(el: HTMLElement, text: string): void {
    if (el.textContent !== text) el.textContent = text;
}

/** 创建对话/任务目标列表项。 */
function createObjectiveItem(doc: Document, objective: HudObjective): HTMLLIElement {
    const li = doc.createElement("li");
    if (objective.done) li.className = "done";
    li.textContent = `${objective.done ? "✓ " : "· "}${objective.text}`;
    return li;
}

/**
 * 创建 HUD 句柄。
 * @param actions 按钮回调（技能、接任务、交任务、背包穿脱等）
 * @param doc     文档对象（默认全局 document，方便纯函数式替换）
 */
export function createHud(actions: HudActions, doc: Document = document): HudHandle {
    const selfName = requireEl<HTMLSpanElement>(doc, "#self-name");
    const selfRealm = requireEl<HTMLSpanElement>(doc, "#self-realm");
    const selfHpFill = requireEl<HTMLSpanElement>(doc, "#self-hp-fill");
    const selfHpText = requireEl<HTMLSpanElement>(doc, "#self-hp-text");
    const selfAtk = requireEl<HTMLSpanElement>(doc, "#self-atk");
    const selfExpFill = requireEl<HTMLSpanElement>(doc, "#self-exp-fill");
    const selfExpText = requireEl<HTMLSpanElement>(doc, "#self-exp-text");

    const targetPanel = requireEl<HTMLElement>(doc, "#target-panel");
    const targetName = requireEl<HTMLElement>(doc, "#target-name");
    const targetHpFill = requireEl<HTMLSpanElement>(doc, "#target-hp-fill");
    const targetHpText = requireEl<HTMLElement>(doc, "#target-hp-text");

    const questTitle = requireEl<HTMLElement>(doc, "#quest-title");
    const questSummary = requireEl<HTMLElement>(doc, "#quest-summary");
    const questObjectives = requireEl<HTMLUListElement>(doc, "#quest-objectives");
    const questHint = requireEl<HTMLElement>(doc, "#quest-hint");

    const npcPrompt = requireEl<HTMLElement>(doc, "#npc-prompt");

    const dialoguePanel = requireEl<HTMLElement>(doc, "#dialogue-panel");
    const dialogueNpc = requireEl<HTMLElement>(doc, "#dialogue-npc");
    const dialogueTitle = requireEl<HTMLElement>(doc, "#dialogue-title");
    const dialogueText = requireEl<HTMLElement>(doc, "#dialogue-text");
    const dialogueObjectives = requireEl<HTMLUListElement>(doc, "#dialogue-objectives");
    const dialogueRewards = requireEl<HTMLElement>(doc, "#dialogue-rewards");
    const dialogueAccept = requireEl<HTMLButtonElement>(doc, "#dialogue-accept");
    const dialogueTurnIn = requireEl<HTMLButtonElement>(doc, "#dialogue-turnin");
    const dialogueClose = requireEl<HTMLButtonElement>(doc, "#dialogue-close");

    const inventoryPanel = requireEl<HTMLElement>(doc, "#inventory-panel");
    const invClose = requireEl<HTMLButtonElement>(doc, "#inv-close");
    const invStats = requireEl<HTMLElement>(doc, "#inv-stats");
    const invEquipment = requireEl<HTMLElement>(doc, "#inv-equipment");
    const invItems = requireEl<HTMLElement>(doc, "#inv-items");

    const actionBar = requireEl<HTMLElement>(doc, "#action-bar");
    const logPanel = requireEl<HTMLElement>(doc, "#log-panel");
    const statusLine = requireEl<HTMLElement>(doc, "#status-line");
    const deathOverlay = requireEl<HTMLElement>(doc, "#death-overlay");
    const deathText = requireEl<HTMLElement>(doc, "#death-text");

    const nameplateLayer = requireEl<HTMLElement>(doc, "#nameplate-layer");
    const floatLayer = requireEl<HTMLElement>(doc, "#float-layer");

    // ---------- 按钮回调（一次绑定，读取当前帧记下的 questId） ----------
    let currentDialogueQuestId: string | null = null;
    dialogueAccept.addEventListener("click", () => {
        if (currentDialogueQuestId !== null) actions.acceptQuest(currentDialogueQuestId);
    });
    dialogueTurnIn.addEventListener("click", () => {
        if (currentDialogueQuestId !== null) actions.turnInQuest(currentDialogueQuestId);
    });
    dialogueClose.addEventListener("click", () => actions.closeDialogue());
    invClose.addEventListener("click", () => actions.toggleInventory());

    // ---------- 技能栏 ----------
    const skillButtons = new Map<string, { button: HTMLButtonElement; cd: HTMLDivElement }>();
    let skillSignature = "";

    function syncActionBar(vm: ViewModel): void {
        const signature = vm.skills.map((skill) => skill.id).join("|");
        if (signature !== skillSignature) {
            skillSignature = signature;
            skillButtons.clear();
            actionBar.replaceChildren();
            for (const skill of vm.skills) {
                const button = doc.createElement("button");
                button.type = "button";
                button.className = "skill-btn";
                button.title = skill.desc;

                const name = doc.createElement("span");
                name.className = "skill-name";
                name.textContent = skill.name;

                const key = doc.createElement("span");
                key.className = "skill-key";
                key.textContent = skill.key;

                const cd = doc.createElement("div");
                cd.className = "skill-cd";
                cd.hidden = true;

                button.append(name, key, cd);
                button.addEventListener("click", () => actions.useSkill(skill.id));
                actionBar.append(button);
                skillButtons.set(skill.id, { button, cd });
            }
        }

        for (const skill of vm.skills) {
            const entry = skillButtons.get(skill.id);
            if (!entry) continue;
            entry.button.style.setProperty("--skill-color", skill.color);
            entry.button.classList.toggle("disabled", !skill.ready);
            if (skill.remaining > 0) {
                entry.cd.hidden = false;
                setText(entry.cd, `${Math.ceil(skill.remaining)}`);
            } else {
                entry.cd.hidden = true;
            }
        }
    }

    // ---------- 任务目标列表（签名不变不重建 DOM） ----------
    let questSignature = "";
    function syncObjectives(container: HTMLUListElement, objectives: HudObjective[], signature: string, last: string): string {
        if (signature === last) return last;
        container.replaceChildren(...objectives.map((objective) => createObjectiveItem(doc, objective)));
        return signature;
    }

    // ---------- 对话面板 ----------
    let dialogueObjectiveSignature = "";
    function syncDialogue(vm: ViewModel): void {
        const dialogue = vm.dialogue;
        if (!dialogue) {
            dialoguePanel.hidden = true;
            currentDialogueQuestId = null;
            dialogueObjectiveSignature = "";
            return;
        }
        dialoguePanel.hidden = false;
        currentDialogueQuestId = dialogue.questId;
        setText(dialogueNpc, `${dialogue.npcName} · ${dialogue.npcTitle}`);
        dialogueNpc.style.color = dialogue.color;
        setText(dialogueTitle, dialogue.questTitle ? `【${dialogue.questTitle}】` : "交谈");
        setText(dialogueText, dialogue.text);
        setText(dialogueRewards, dialogue.rewardText ? `奖励：${dialogue.rewardText}` : "");

        const signature = dialogue.objectives.map((objective) => `${objective.text}:${objective.done ? 1 : 0}`).join("|");
        dialogueObjectiveSignature = syncObjectives(dialogueObjectives, dialogue.objectives, signature, dialogueObjectiveSignature);

        dialogueAccept.hidden = !dialogue.canAccept;
        dialogueTurnIn.hidden = !dialogue.canTurnIn;
        dialogueAccept.disabled = !dialogue.canAccept;
        dialogueTurnIn.disabled = !dialogue.canTurnIn;
    }

    // ---------- 背包面板 ----------
    let inventorySignature = "";

    /** 建一行物品/装备：有回调是可点按钮，没有回调是静态行。 */
    function createItemRow(name: string, desc: string, side: string, onClick?: () => void): HTMLButtonElement | HTMLDivElement {
        const row = onClick ? doc.createElement("button") : doc.createElement("div");
        row.classList.add("item-row");
        if (onClick) {
            (row as HTMLButtonElement).type = "button";
            row.addEventListener("click", onClick);
        }

        const main = doc.createElement("span");
        main.className = "item-main";
        const nameEl = doc.createElement("span");
        nameEl.className = "item-name";
        nameEl.textContent = name;
        const descEl = doc.createElement("span");
        descEl.className = "item-desc";
        descEl.textContent = desc;
        main.append(nameEl, descEl);

        const sideEl = doc.createElement("span");
        sideEl.className = "item-side";
        sideEl.textContent = side;

        row.append(main, sideEl);
        return row;
    }

    function syncInventory(vm: ViewModel): void {
        if (!vm.ui.inventoryOpen) {
            inventoryPanel.hidden = true;
            inventorySignature = "";
            return;
        }
        inventoryPanel.hidden = false;

        const signature = JSON.stringify({
            stats: { atk: vm.self.atk, hp: vm.self.hp, maxHp: vm.self.maxHp, realm: vm.self.realmName },
            equipment: vm.equipment,
            inventory: vm.inventory,
            alive: vm.self.alive,
        });
        if (signature === inventorySignature) return;
        inventorySignature = signature;

        setText(invStats, `境界 ${vm.self.realmName} · 攻击 ${vm.self.atk} · 生命 ${Math.max(0, Math.ceil(vm.self.hp))}/${vm.self.maxHp}`);

        invEquipment.replaceChildren();
        for (const slot of vm.equipment) {
            const row = createItemRow(
                `${slot.slotName}：${slot.itemName}`,
                slot.desc,
                slot.itemId === null ? "空" : "点击卸下",
                slot.itemId === null ? undefined : () => actions.unequipSlot(slot.slot)
            );
            invEquipment.append(row);
        }

        invItems.replaceChildren();
        if (vm.inventory.length === 0) {
            const empty = doc.createElement("div");
            empty.className = "item-row";
            empty.textContent = "行囊空空，去青石谷外历练吧。";
            invItems.append(empty);
            return;
        }
        for (const item of vm.inventory) {
            const action = item.canEquip
                ? () => actions.equipItem(item.itemId)
                : item.canUse
                  ? () => actions.useItem(item.itemId)
                  : undefined;
            const hint = item.canEquip ? " · 点击装备" : item.canUse ? " · 点击使用" : "";
            const row = createItemRow(item.name, `${item.desc}${hint}`, `×${item.count}`, action);
            (row.querySelector(".item-name") as HTMLElement).style.color = item.color;
            invItems.append(row);
        }
    }

    // ---------- 日志 ----------
    let logSignature = "";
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

    // ---------- 姓名牌池与飘字池 ----------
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
        return {
            root,
            name,
            bar,
            fill,
            lastName: "",
            lastColor: "",
            lastBarVisible: true,
            lastFillWidth: "",
            lastFillColor: "",
        };
    }

    function applyNameplate(
        entry: NameplateEntry,
        project: Projector,
        name: string,
        color: string,
        ratio: number,
        showBar: boolean,
        fillColor: string,
        x: number,
        y: number,
        z: number
    ): void {
        const point = project(x, y, z);
        if (!point.visible) {
            entry.root.style.display = "none";
            return;
        }
        entry.root.style.display = "flex";
        entry.root.style.transform = `translate(${point.x}px, ${point.y}px) translate(-50%, -100%)`;
        if (entry.lastName !== name) {
            entry.lastName = name;
            entry.name.textContent = name;
        }
        if (entry.lastColor !== color) {
            entry.lastColor = color;
            entry.name.style.color = color;
        }
        if (entry.lastBarVisible !== showBar) {
            entry.lastBarVisible = showBar;
            entry.bar.style.display = showBar ? "block" : "none";
        }
        if (!showBar) return;
        const width = `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%`;
        if (entry.lastFillWidth !== width) {
            entry.lastFillWidth = width;
            entry.fill.style.width = width;
        }
        if (entry.lastFillColor !== fillColor) {
            entry.lastFillColor = fillColor;
            entry.fill.style.background = fillColor;
        }
    }

    function syncNameplates(vm: ViewModel, project: Projector): void {
        let used = 0;
        const nextEntry = (): NameplateEntry => {
            if (used >= MAX_NAMEPLATES) return nameplates[MAX_NAMEPLATES - 1];
            let entry = nameplates[used];
            if (!entry) {
                entry = acquireNameplate();
                nameplates.push(entry);
            }
            used += 1;
            return entry;
        };

        for (const npc of vm.npcs) {
            const entry = nextEntry();
            applyNameplate(entry, project, npc.name, npc.color, 0, false, "", npc.x, 2.05, npc.z);
        }
        for (const monster of vm.monsters) {
            if (!monster.alive) continue;
            const entry = nextEntry();
            const label = monster.isTarget ? `◆ ${monster.name}` : monster.name;
            applyNameplate(
                entry,
                project,
                label,
                monster.isTarget ? "#ffe08a" : "#ffb3a7",
                monster.ratio,
                true,
                "#ff6b6b",
                monster.x,
                1.55 + monster.radius * 0.75,
                monster.z
            );
        }
        for (const player of vm.players) {
            if (!player.alive) continue;
            const entry = nextEntry();
            applyNameplate(
                entry,
                project,
                player.name,
                player.isSelf ? "#7fe7ff" : "#d9e6ff",
                player.ratio,
                true,
                player.isSelf ? "#4dd0e1" : "#b388ff",
                player.x,
                2.0,
                player.z
            );
        }

        for (let i = used; i < nameplates.length; i += 1) nameplates[i].root.style.display = "none";
    }

    const floats: FloatEntry[] = [];
    function acquireFloat(): FloatEntry {
        const el = doc.createElement("div");
        el.className = "float";
        el.style.display = "none";
        floatLayer.append(el);
        return { el, lastName: "", lastColor: "" };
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
            if (entry.lastName !== float.text) {
                entry.lastName = float.text;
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
        // 自身状态
        setText(selfName, vm.self.name);
        setText(selfRealm, vm.self.realmName);
        selfHpFill.style.width = `${Math.round(vm.self.hpRatio * 100)}%`;
        setText(selfHpText, `${Math.max(0, Math.ceil(vm.self.hp))} / ${vm.self.maxHp}`);
        setText(selfAtk, `攻击 ${vm.self.atk}`);
        selfExpFill.style.width = `${Math.round(vm.self.expRatio * 100)}%`;
        setText(
            selfExpText,
            vm.self.expToNext > 0 ? `修为 ${Math.floor(vm.self.exp)} / ${vm.self.expToNext}` : "此境已至圆满"
        );

        // 目标框
        targetPanel.hidden = vm.target === null;
        if (vm.target) {
            setText(targetName, vm.target.name);
            targetHpFill.style.width = `${Math.round(vm.target.ratio * 100)}%`;
            setText(targetHpText, `${Math.max(0, Math.ceil(vm.target.hp))} / ${vm.target.maxHp}`);
        }

        // 任务追踪
        if (vm.quest) {
            setText(questTitle, vm.quest.title);
            setText(questSummary, vm.quest.summary);
            setText(questHint, vm.quest.hint);
            const signature = vm.quest.questId + ":" + vm.quest.objectives.map((o) => `${o.text}:${o.done ? 1 : 0}`).join("|");
            questSignature = syncObjectives(questObjectives, vm.quest.objectives, signature, questSignature);
        } else {
            setText(questTitle, `未接任务（已完成 ${vm.self.completedQuests}/${vm.self.totalQuests}）`);
            setText(questSummary, "");
            setText(
                questHint,
                vm.self.completedQuests < vm.self.totalQuests
                    ? "回青石谷营地找清虚长老接取任务"
                    : "任务链已完成，可自由探索青石谷"
            );
            questSignature = syncObjectives(questObjectives, [], "empty", questSignature);
        }

        // NPC 提示与对话
        npcPrompt.hidden = vm.npcPrompt === null;
        if (vm.npcPrompt) setText(npcPrompt, vm.npcPrompt.text);
        syncDialogue(vm);

        // 技能栏 / 背包 / 日志
        syncActionBar(vm);
        syncInventory(vm);
        syncLog(vm);

        // 状态行与死亡遮罩
        if (vm.ui.netMode) {
            setText(statusLine, vm.ui.connected ? `联机 · 附近 ${vm.ui.playerCount} 人` : "连接中…");
        } else {
            setText(statusLine, `单机开发模式 · 附近 ${vm.ui.playerCount} 人`);
        }
        deathOverlay.hidden = vm.self.alive;
        if (!vm.self.alive) setText(deathText, `${Math.max(0, Math.ceil(vm.self.respawnIn))} 秒后在营地重聚`);

        // 世界投影层
        syncNameplates(vm, project);
        syncFloats(vm, project);
    }

    return { update };
}
