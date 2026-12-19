/**
 * render · HUD（角色 / 潮汐首领 / 目标 / 灵械 / 技能 / 消息）
 *
 * 定位：DOM 部分的唯一落点（TEMPLATE-SPEC §3）。只把 ViewModel 里的值写进元素，
 *       不做取整、不做规则判断——技能名、冷却、境界、目标血量都在 present 算好了。
 *
 * 输入：createHud(callbacks, options) —— 技能点击发 cast、灵械卡片点击发 toggleModule；options 决定模式文案
 * 输出：hud.update(vm) 每帧同步，带缓存避免无意义的 DOM 写入
 * 副作用：改写 textContent / style.width / hidden / classList
 */
import type { ModuleView, SkillView, ViewModel } from "../present/presenter.ts";

export interface HudCallbacks {
    onCast(index: 0 | 1 | 2): void;
    onToggleModule(moduleId: string): void;
    onUnlockModule(moduleId: string): void;
}

export interface HudOptions {
    netMode: boolean;
    /** 联机模式下由 client 注入连接状态；断开时显示"重连中"。 */
    isConnected?: () => boolean;
}

/** 世界坐标 → 屏幕像素（由 render/scene 提供，用于远端玩家名字牌定位）。 */
export type ProjectPoint = (x: number, y: number, z: number) => { x: number; y: number } | null;

export interface HudHandle {
    update(vm: ViewModel, project?: ProjectPoint): void;
}

interface SkillNode {
    root: HTMLButtonElement;
    name: HTMLElement;
    desc: HTMLElement;
    cooldown: HTMLElement;
    progress: HTMLElement;
}

interface ModuleNode {
    root: HTMLButtonElement;
    state: HTMLElement;
    desc: HTMLElement;
    /** 当前是否已拥有：决定点击走装配还是解锁。 */
    owned: boolean;
}

export function createHud(callbacks: HudCallbacks, options: HudOptions): HudHandle {
    // ---- 元素定位：缺元素立即报错，不静默失败 ----
    const modeText = must("#mode-text");
    const playerName = must("#player-name");
    const realmName = must("#realm-name");
    const hpFill = must("#hp-fill");
    const hpText = must("#hp-text");
    const shieldText = must("#shield-text");
    const shieldBar = must("#shield-bar");
    const shieldFill = must("#shield-fill");
    const expFill = must("#exp-fill");
    const expText = must("#exp-text");
    const nextRealm = must("#next-realm");
    const coresText = must("#cores-text");
    const nameplatesHost = must("#nameplates");
    const healthbarsHost = must("#healthbars");
    const floatsHost = must("#floats");

    const tideBanner = must("#tide-banner");
    const tideLabel = must("#tide-label");
    const tideSub = must("#tide-sub");
    const bossPanel = must("#boss-panel");
    const bossName = must("#boss-name");
    const bossFill = must("#boss-fill");
    const messagesHost = must("#messages");

    const targetPanel = must("#target-panel");
    const targetName = must("#target-name");
    const targetBadge = must("#target-badge");
    const targetDistance = must("#target-distance");
    const targetFill = must("#target-fill");
    const targetHpText = must("#target-hp-text");

    const moduleSlotText = must("#module-slot-text");
    const moduleList = must("#module-list");
    const gatherHint = must("#gather-hint");
    const skillBar = must("#skill-bar");

    // ---- 技能槽：一次性建好，之后只填值 ----
    const skillNodes: SkillNode[] = [];
    for (let index = 0; index < 3; index += 1) {
        const root = document.createElement("button");
        root.type = "button";
        root.className = "skill-slot";
        root.dataset.index = String(index);
        root.addEventListener("click", () => callbacks.onCast(index as 0 | 1 | 2));

        const key = document.createElement("span");
        key.className = "skill-key";
        key.textContent = String(index + 1);
        const name = document.createElement("span");
        name.className = "skill-name";
        const desc = document.createElement("span");
        desc.className = "skill-desc";
        const cooldown = document.createElement("span");
        cooldown.className = "skill-cd";
        const progressWrap = document.createElement("span");
        progressWrap.className = "skill-progress";
        const progress = document.createElement("i");
        progressWrap.append(progress);

        root.append(key, name, desc, cooldown, progressWrap);
        skillBar.append(root);
        skillNodes.push({ root, name, desc, cooldown, progress });
    }

    // ---- 灵械卡片：首次拿到视图数据时按顺序建出，之后同步装配态 ----
    const moduleNodes = new Map<string, ModuleNode>();
    let modulesBuilt = false;
    function buildModules(modules: ModuleView[]): void {
        moduleList.textContent = "";
        moduleNodes.clear();
        for (const module of modules) {
            const root = document.createElement("button");
            root.type = "button";
            root.className = "module-card";
            root.dataset.moduleId = module.id;

            const head = document.createElement("span");
            head.className = "module-card-head";
            const title = document.createElement("strong");
            title.textContent = module.name;
            const state = document.createElement("span");
            state.className = "module-state";
            head.append(title, state);

            const desc = document.createElement("span");
            desc.className = "module-desc";
            desc.textContent = module.description;

            root.append(head, desc);
            moduleList.append(root);
            const node: ModuleNode = { root, state, desc, owned: module.owned };
            root.addEventListener("click", () => {
                if (node.owned) callbacks.onToggleModule(module.id);
                else callbacks.onUnlockModule(module.id);
            });
            moduleNodes.set(module.id, node);
        }
        modulesBuilt = true;
    }

    // ---- 写入缓存 ----
    const widthCache = new WeakMap<HTMLElement, string>();
    let shownTideTone = "";
    let shownTideLabel = "";
    let shownTideSub = "";
    let shownMessages = "";
    let shownTargetBadgeVisible: boolean | null = null;
    let shownTargetBadgeText = "";
    let shownBossVisible: boolean | null = null;
    let shownBossName = "";
    let shownGather: string | null | undefined;
    const nameplates = new Map<
        string,
        { el: HTMLElement; nameEl: HTMLElement; hpFill: HTMLElement; shownName: string; transform: string }
    >();
    const monsterBars = new Map<number, { el: HTMLElement; fill: HTMLElement; transform: string }>();
    const floatNodes = new Map<number, { el: HTMLElement; transform: string; opacity: string }>();

    function setText(el: HTMLElement, text: string): void {
        if (el.textContent !== text) el.textContent = text;
    }

    function setWidth(el: HTMLElement, ratio: number): void {
        const clamped = Math.min(Math.max(ratio, 0), 1);
        const value = `${Math.round(clamped * 100)}%`;
        if (widthCache.get(el) !== value) {
            widthCache.set(el, value);
            el.style.width = value;
        }
    }

    function setHidden(el: HTMLElement, hidden: boolean): void {
        if (el.hidden !== hidden) el.hidden = hidden;
    }

    function updateSkill(node: SkillNode, skill: SkillView): void {
        setText(node.name, skill.name);
        setText(node.desc, skill.description);
        const cool = !skill.ready;
        node.root.disabled = cool;
        if (node.root.classList.contains("cooling") !== cool) node.root.classList.toggle("cooling", cool);
        node.root.title = `${skill.key} · ${skill.name}\n${skill.description}`;
        setText(node.cooldown, cool ? `${Math.max(0, skill.cooldown).toFixed(1)}s` : "");
        const progress = skill.cooldownMax > 0 ? 1 - skill.cooldown / skill.cooldownMax : 1;
        setWidth(node.progress, progress);
    }

    function update(vm: ViewModel, project?: ProjectPoint): void {
        const self = vm.self;
        if (!self) return;

        // 模式文案
        let modeLabel = options.netMode ? `联机模式 · 在线 ${vm.hud.online} 人` : "单机开发模式";
        if (options.netMode && options.isConnected && !options.isConnected()) modeLabel = "联机模式 · 重连中…";
        setText(modeText, modeLabel);

        // 角色面板
        setText(playerName, self.name);
        setText(realmName, self.realmName);
        setText(hpText, `${Math.ceil(Math.max(0, self.hp))} / ${Math.round(self.maxHp)}`);
        setWidth(hpFill, self.maxHp > 0 ? self.hp / self.maxHp : 0);

        const hasShield = self.shield > 0.5;
        setHidden(shieldBar, !hasShield);
        setText(shieldText, hasShield ? `护盾 +${Math.ceil(self.shield)}` : "");
        if (hasShield) setWidth(shieldFill, self.shieldRatio);

        if (self.expToNext === null) {
            setText(expText, `修为 ${Math.floor(self.exp)} · 境界圆满`);
            setText(nextRealm, "已至当前最高境界");
        } else {
            setText(expText, `修为 ${Math.floor(self.exp)} / ${self.expToNext}`);
            setText(nextRealm, self.nextRealmName ? `下一境 · ${self.nextRealmName}` : "");
        }
        setWidth(expFill, self.expProgress);
        setText(coresText, String(Math.floor(self.cores)));

        // 顶部潮汐
        const tideTone = vm.hud.tide.phase;
        if (shownTideTone !== tideTone) {
            shownTideTone = tideTone;
            tideBanner.classList.toggle("tide", tideTone === "tide");
            tideBanner.classList.toggle("calm", tideTone === "calm");
        }
        if (shownTideLabel !== vm.hud.tide.label) {
            shownTideLabel = vm.hud.tide.label;
            setText(tideLabel, vm.hud.tide.label);
        }
        const subParts: string[] = [];
        if (vm.hud.bossDefeated) subParts.push("陨星傀已被讨伐");
        if (vm.hud.tide.contribution > 0) subParts.push(`本次潮汐贡献 ${Math.round(vm.hud.tide.contribution)}`);
        const subText = subParts.join(" · ");
        if (shownTideSub !== subText) {
            shownTideSub = subText;
            setText(tideSub, subText);
        }

        // 公共首领
        const bossVisible = vm.hud.boss !== null;
        if (shownBossVisible !== bossVisible) {
            shownBossVisible = bossVisible;
            setHidden(bossPanel, !bossVisible);
        }
        if (vm.hud.boss) {
            const text = `${vm.hud.boss.name} · ${Math.ceil(vm.hud.boss.hp)} / ${Math.round(vm.hud.boss.maxHp)}`;
            if (shownBossName !== text) {
                shownBossName = text;
                setText(bossName, text);
            }
            setWidth(bossFill, vm.hud.boss.ratio);
        }

        // 当前目标
        const target = vm.hud.target;
        setHidden(targetPanel, target === null);
        if (target) {
            setText(targetName, target.name);
            setText(targetDistance, `${target.distance.toFixed(1)}m`);
            setWidth(targetFill, target.ratio);
            setText(targetHpText, `${Math.ceil(target.hp)} / ${Math.round(target.maxHp)}`);

            const badgeVisible = target.elite || target.isBoss;
            const badgeText = target.isBoss ? "首领" : "精英";
            if (shownTargetBadgeVisible !== badgeVisible) {
                shownTargetBadgeVisible = badgeVisible;
                setHidden(targetBadge, !badgeVisible);
            }
            if (badgeVisible && shownTargetBadgeText !== badgeText) {
                shownTargetBadgeText = badgeText;
                setText(targetBadge, badgeText);
            }
        }

        // 灵械装配
        if (!modulesBuilt) buildModules(self.modules);
        setText(moduleSlotText, `${self.equippedCount} / ${self.moduleSlots}`);
        for (const module of self.modules) {
            const node = moduleNodes.get(module.id);
            if (!node) continue;
            node.owned = module.owned;
            if (node.root.classList.contains("equipped") !== module.equipped) {
                node.root.classList.toggle("equipped", module.equipped);
            }
            if (node.root.classList.contains("locked") !== !module.owned) {
                node.root.classList.toggle("locked", !module.owned);
            }
            setText(node.state, module.equipped ? "已装配" : module.owned ? "装配" : `解锁 ${module.cost} 核心`);
            if (node.desc.textContent !== module.description) node.desc.textContent = module.description;
            node.root.title = module.owned
                ? `${module.name}\n${module.description}`
                : `${module.name} · 解锁需要 ${module.cost} 灵械核心（回天工城灵械台）\n${module.description}`;
        }

        // 技能栏
        for (let i = 0; i < skillNodes.length; i += 1) {
            const skill = self.skills[i];
            if (skill) updateSkill(skillNodes[i], skill);
        }

        // 采集提示
        if (shownGather !== vm.hud.gatherHint) {
            shownGather = vm.hud.gatherHint;
            if (vm.hud.gatherHint) {
                setText(gatherHint, vm.hud.gatherHint);
                setHidden(gatherHint, false);
            } else {
                setHidden(gatherHint, true);
            }
        }

        // 消息条：消息 id 变化才重建
        const signature = vm.hud.messages.map((message) => `${message.id}:${message.tone}:${message.text}`).join("|");
        if (shownMessages !== signature) {
            shownMessages = signature;
            messagesHost.textContent = "";
            for (const message of vm.hud.messages) {
                const item = document.createElement("div");
                item.className = `message tone-${message.tone}`;
                item.textContent = message.text;
                messagesHost.append(item);
            }
        }

        // 世界空间浮层：名字牌 / 怪物血条 / 伤害飘字都通过相机投影逐帧定位
        if (project) {
            // 远端玩家名字牌（名字 + 血条）
            const seenPlayers = new Set<string>();
            for (const player of vm.players) {
                if (player.isSelf) continue;
                seenPlayers.add(player.id);
                let plate = nameplates.get(player.id);
                if (!plate) {
                    const el = document.createElement("div");
                    el.className = "nameplate";
                    const nameEl = document.createElement("span");
                    nameEl.className = "nameplate-name";
                    nameEl.textContent = player.name;
                    const hpWrap = document.createElement("span");
                    hpWrap.className = "nameplate-hp";
                    const hpFill = document.createElement("i");
                    hpWrap.append(hpFill);
                    el.append(nameEl, hpWrap);
                    nameplatesHost.append(el);
                    plate = { el, nameEl, hpFill, shownName: player.name, transform: "" };
                    nameplates.set(player.id, plate);
                }
                if (plate.shownName !== player.name) {
                    plate.shownName = player.name;
                    plate.nameEl.textContent = player.name;
                }
                setWidth(plate.hpFill, player.hpRatio);
                const screen = project(player.x, 2.35, player.z);
                if (!screen) {
                    if (plate.el.hidden !== true) plate.el.hidden = true;
                    continue;
                }
                if (plate.el.hidden) plate.el.hidden = false;
                const transform = `translate(${Math.round(screen.x)}px, ${Math.round(screen.y)}px) translate(-50%, -100%)`;
                if (plate.transform !== transform) {
                    plate.transform = transform;
                    plate.el.style.transform = transform;
                }
            }
            for (const [id, plate] of nameplates) {
                if (seenPlayers.has(id)) continue;
                plate.el.remove();
                nameplates.delete(id);
            }

            // 怪物头顶血条：受伤 / 精英 / 当前目标才显示，避免满血杂兵满屏条
            const seenMonsters = new Set<number>();
            for (const monster of vm.monsters) {
                const targeted = vm.hud.target !== null && vm.hud.target.id === monster.id;
                const visible = monster.alive && (monster.elite || targeted || monster.hp < monster.maxHp);
                if (!visible) continue;
                seenMonsters.add(monster.id);
                let bar = monsterBars.get(monster.id);
                if (!bar) {
                    const el = document.createElement("div");
                    const fill = document.createElement("i");
                    el.append(fill);
                    healthbarsHost.append(el);
                    bar = { el, fill, transform: "" };
                    monsterBars.set(monster.id, bar);
                }
                const className = `mob-bar${monster.isBoss ? " boss" : monster.elite ? " elite" : ""}`;
                if (bar.el.className !== className) bar.el.className = className;
                setWidth(bar.fill, monster.hpRatio);
                const screen = project(monster.x, monster.headY, monster.z);
                if (!screen) {
                    if (bar.el.hidden !== true) bar.el.hidden = true;
                    continue;
                }
                if (bar.el.hidden) bar.el.hidden = false;
                const transform = `translate(${Math.round(screen.x)}px, ${Math.round(screen.y)}px) translate(-50%, -100%)`;
                if (bar.transform !== transform) {
                    bar.transform = transform;
                    bar.el.style.transform = transform;
                }
            }
            for (const [id, bar] of monsterBars) {
                if (seenMonsters.has(id)) continue;
                bar.el.remove();
                monsterBars.delete(id);
            }

            // 伤害 / 受击 / 治疗 / 增益飘字
            const seenFloats = new Set<number>();
            for (const float of vm.floats) {
                seenFloats.add(float.id);
                let node = floatNodes.get(float.id);
                if (!node) {
                    const el = document.createElement("div");
                    el.className = `float float-${float.tone}`;
                    el.textContent = float.text;
                    floatsHost.append(el);
                    node = { el, transform: "", opacity: "" };
                    floatNodes.set(float.id, node);
                }
                const screen = project(float.x, float.y, float.z);
                if (!screen) {
                    if (node.el.hidden !== true) node.el.hidden = true;
                    continue;
                }
                if (node.el.hidden) node.el.hidden = false;
                const lifeRatio = Math.min(Math.max(float.life / float.maxLife, 0), 1);
                const scale = 0.85 + 0.35 * lifeRatio;
                const transform = `translate(${Math.round(screen.x)}px, ${Math.round(screen.y)}px) translate(-50%, -50%) scale(${scale.toFixed(2)})`;
                if (node.transform !== transform) {
                    node.transform = transform;
                    node.el.style.transform = transform;
                }
                const opacity = Math.min(1, float.life / 0.3).toFixed(2);
                if (node.opacity !== opacity) {
                    node.opacity = opacity;
                    node.el.style.opacity = opacity;
                }
            }
            for (const [id, node] of floatNodes) {
                if (seenFloats.has(id)) continue;
                node.el.remove();
                floatNodes.delete(id);
            }
        }
    }

    return { update };
}

/** 取页面元素；缺失即抛错，避免"界面悄悄不更新"。 */
function must<T extends HTMLElement = HTMLElement>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`HUD 缺少元素：${selector}`);
    return element;
}
