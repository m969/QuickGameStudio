/**
 * render · HUD 与结算 / 阵亡装备选择
 *
 * 定位：DOM 部分的唯一落点（TEMPLATE-SPEC §3）。只把 ViewModel 里的文本与比例写进元素，
 *       不做规则判断——血量 / 护盾、击败数、倒计时、排行、命中反馈、技能冷却、队伍比分、
 *       阵亡装备选择都在 present / kernel 算好；这里只负责显示与回调。
 *
 * 输入：
 *   createHud(actions)      绑定结算重开按钮与阵亡装备选择回调
 *   hud.update(vm, project) 每帧同步状态栏、排行、击杀提示、姓名牌、冷却、装备选择与结算层
 * 输出：HudHandle
 * 副作用：改写 DOM 内容与样式；阵亡装备选择层出现时释放指针锁定；重建排行 / 结算列表时创建少量 DOM 节点。
 *
 * 池（TEMPLATE-SPEC §4）：姓名牌（8）与击杀提示（4）都使用固定上限 DOM 池；装备卡片只创建一次。
 */
import {
    ARTIFACT_IDS,
    ARTIFACTS,
    DEFAULT_ARTIFACT_ID,
    DEFAULT_SPIRIT_ID,
    DEFAULT_WEAPON_ID,
    PLAYER,
    SPIRIT_IDS,
    SPIRITS,
    WEAPON_IDS,
    WEAPONS,
    type ArtifactId,
    type SpiritId,
    type WeaponId,
} from "../kernel/index.ts";
import { FEED_LIFE, MAX_FEED, type RankEntry, type ViewModel } from "../present/presenter.ts";

/** HUD 操作回调：由 client 接收并转成内核 Intent。 */
export interface HudActions {
    restart(): void;
    /** 阵亡期间点击武器 / 防御法器 / 五行灵器卡片：立即发送 loadout 意图，重生时生效。 */
    onLoadout(weaponId: WeaponId, artifactId: ArtifactId, spiritId: SpiritId): void;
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
}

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

/** 把秒数格式化成 m:ss。 */
function formatClock(seconds: number): string {
    const safe = Math.max(0, seconds);
    const minutes = Math.floor(safe / 60);
    const rest = safe % 60;
    return `${minutes}:${String(rest).padStart(2, "0")}`;
}

/** 冷却秒数 → 文本。 */
function cooldownText(cd: number): string {
    if (cd <= 0) return "就绪";
    return cd >= 10 ? `${Math.ceil(cd)}s` : `${cd.toFixed(1)}s`;
}

/** 创建 HUD 句柄。 */
export function createHud(actions: HudActions, doc: Document = document): HudHandle {
    const hudHp = requireEl<HTMLElement>(doc, "#hud-hp");
    const hudShield = requireEl<HTMLElement>(doc, "#hud-shield");
    const hudShieldChip = requireEl<HTMLElement>(doc, "#hud-shield-chip");
    const hudKills = requireEl<HTMLElement>(doc, "#hud-kills");
    const hudDeaths = requireEl<HTMLElement>(doc, "#hud-deaths");
    const hudLoadout = requireEl<HTMLElement>(doc, "#hud-loadout");
    const hudTimer = requireEl<HTMLElement>(doc, "#hud-timer");
    const hudRoom = requireEl<HTMLElement>(doc, "#hud-room");
    const hudTeamScore = requireEl<HTMLElement>(doc, "#hud-team-score");
    const teamKillsA = requireEl<HTMLElement>(doc, "#team-kills-a");
    const teamKillsB = requireEl<HTMLElement>(doc, "#team-kills-b");
    const hudLimit = requireEl<HTMLElement>(doc, "#hud-limit");
    const hudRank = requireEl<HTMLElement>(doc, "#hud-rank");
    const hudBarFill = requireEl<HTMLElement>(doc, "#hud-bar-fill");

    const crosshair = requireEl<HTMLElement>(doc, "#crosshair");

    const feedRoot = requireEl<HTMLElement>(doc, "#feed");
    const rankList = requireEl<HTMLOListElement>(doc, "#rank-list");

    const nameplateLayer = requireEl<HTMLElement>(doc, "#nameplate-layer");

    const over = requireEl<HTMLElement>(doc, "#over");
    const overTitle = requireEl<HTMLElement>(doc, "#over-title");
    const overRank = requireEl<HTMLOListElement>(doc, "#over-rank");
    const overRestart = requireEl<HTMLButtonElement>(doc, "#over-restart");

    // 阵亡装备选择层
    const loadout = requireEl<HTMLElement>(doc, "#loadout");
    const loadoutTime = requireEl<HTMLElement>(doc, "#loadout-time");
    const loadoutWeapons = requireEl<HTMLElement>(doc, "#loadout-weapons");
    const loadoutArtifacts = requireEl<HTMLElement>(doc, "#loadout-artifacts");
    const loadoutSpirits = requireEl<HTMLElement>(doc, "#loadout-spirits");

    // 技能冷却显示：桌面冷却条 + 触屏按钮角标
    const abSpirit = requireEl<HTMLElement>(doc, "#ab-spirit");
    const abSpiritIcon = requireEl<HTMLElement>(doc, "#ab-spirit-icon");
    const abSpiritName = requireEl<HTMLElement>(doc, "#ab-spirit-name");
    const abThunder = requireEl<HTMLElement>(doc, "#ab-thunder");
    const abDash = requireEl<HTMLElement>(doc, "#ab-dash");
    const abSpiritState = requireEl<HTMLElement>(doc, "#ab-spirit-state");
    const abThunderState = requireEl<HTMLElement>(doc, "#ab-thunder-state");
    const abDashState = requireEl<HTMLElement>(doc, "#ab-dash-state");

    const btnSpirit = requireEl<HTMLButtonElement>(doc, "#btn-spirit");
    const btnSpiritIcon = requireEl<HTMLElement>(doc, "#btn-spirit-icon");
    const btnSpiritLabel = requireEl<HTMLElement>(doc, "#btn-spirit-label");
    const btnThunder = requireEl<HTMLButtonElement>(doc, "#btn-thunder");
    const btnDash = requireEl<HTMLButtonElement>(doc, "#btn-dash");
    const btnSpiritCd = requireEl<HTMLElement>(doc, "#btn-spirit .btn-cd");
    const btnThunderCd = requireEl<HTMLElement>(doc, "#btn-thunder .btn-cd");
    const btnDashCd = requireEl<HTMLElement>(doc, "#btn-dash .btn-cd");

    overRestart.addEventListener("click", () => actions.restart());

    // ---------- 固定容量 DOM 池 ----------
    const feedItems: HTMLDivElement[] = [];
    for (let i = 0; i < MAX_FEED; i += 1) {
        const item = doc.createElement("div");
        item.className = "feed-item";
        item.hidden = true;
        feedRoot.append(item);
        feedItems.push(item);
    }

    const nameplates: NameplateEntry[] = [];
    for (let i = 0; i < PLAYER.colorCount; i += 1) {
        const root = doc.createElement("div");
        root.className = "nameplate";
        root.style.display = "none";
        const name = doc.createElement("span");
        name.className = "np-name";
        const bar = doc.createElement("div");
        bar.className = "np-bar";
        const fill = doc.createElement("span");
        fill.className = "np-fill";
        bar.append(fill);
        root.append(name, bar);
        nameplateLayer.append(root);
        nameplates.push({ root, name, bar, fill, lastText: "", lastColor: "", lastWidth: "" });
    }

    // ---------- 阵亡装备选择卡片（只创建一次） ----------
    let selectedWeaponId: WeaponId = DEFAULT_WEAPON_ID;
    let selectedArtifactId: ArtifactId = DEFAULT_ARTIFACT_ID;
    let selectedSpiritId: SpiritId = DEFAULT_SPIRIT_ID;
    const weaponButtons = new Map<WeaponId, HTMLButtonElement>();
    const artifactButtons = new Map<ArtifactId, HTMLButtonElement>();
    const spiritButtons = new Map<SpiritId, HTMLButtonElement>();

    /** 0xRRGGBB → CSS 十六进制颜色。 */
    function cssHex(color: number): string {
        return `#${color.toString(16).padStart(6, "0")}`;
    }

    /** 生成装备卡片顶部「图标 + 名称 / 副标题」行；图标来自 public/art 下的 MOSS 生成素材。 */
    function buildLoadoutHead(iconFile: string, titleText: string, subtitleText: string): HTMLSpanElement {
        const head = doc.createElement("span");
        head.className = "loadout-option-head";
        const icon = doc.createElement("img");
        icon.className = "loadout-icon";
        icon.src = `./art/${iconFile}`;
        icon.alt = "";
        icon.loading = "lazy";
        const titles = doc.createElement("span");
        titles.className = "loadout-option-titles";
        const title = doc.createElement("strong");
        title.textContent = titleText;
        const subtitle = doc.createElement("span");
        subtitle.className = "loadout-sub";
        subtitle.textContent = subtitleText;
        titles.append(title, subtitle);
        head.append(icon, titles);
        return head;
    }

    for (const id of WEAPON_IDS) {
        const def = WEAPONS[id];
        const button = doc.createElement("button");
        button.type = "button";
        button.className = "loadout-option";
        button.dataset.weapon = id;

        const desc = doc.createElement("span");
        desc.className = "loadout-desc";
        desc.textContent = def.description;
        button.append(buildLoadoutHead(`icon-weapon-${id}.png`, def.name, def.subtitle), desc);
        button.addEventListener("click", () => actions.onLoadout(id, selectedArtifactId, selectedSpiritId));
        loadoutWeapons.append(button);
        weaponButtons.set(id, button);
    }

    for (const id of ARTIFACT_IDS) {
        const def = ARTIFACTS[id];
        const button = doc.createElement("button");
        button.type = "button";
        button.className = "loadout-option";
        button.dataset.artifact = id;

        const desc = doc.createElement("span");
        desc.className = "loadout-desc";
        desc.textContent = def.description;
        button.append(buildLoadoutHead(`icon-artifact-${id}.png`, def.name, def.subtitle), desc);
        button.addEventListener("click", () => actions.onLoadout(selectedWeaponId, id, selectedSpiritId));
        loadoutArtifacts.append(button);
        artifactButtons.set(id, button);
    }

    // 五行灵器卡片：徽记为五行汉字，颜色取自灵器配色（本命五行 + 主动 / 被动说明）
    for (const id of SPIRIT_IDS) {
        const def = SPIRITS[id];
        const color = cssHex(def.color);
        const button = doc.createElement("button");
        button.type = "button";
        button.className = "loadout-option";
        button.dataset.spirit = id;

        const head = doc.createElement("span");
        head.className = "loadout-option-head";
        const emblem = doc.createElement("span");
        emblem.className = "loadout-icon loadout-emblem";
        emblem.textContent = def.element;
        emblem.style.color = color;
        emblem.style.borderColor = color;
        const titles = doc.createElement("span");
        titles.className = "loadout-option-titles";
        const title = doc.createElement("strong");
        title.textContent = def.name;
        const subtitle = doc.createElement("span");
        subtitle.className = "loadout-sub";
        subtitle.textContent = def.subtitle;
        titles.append(title, subtitle);
        head.append(emblem, titles);

        const desc = doc.createElement("span");
        desc.className = "loadout-desc";
        desc.textContent = def.description;
        button.append(head, desc);
        button.addEventListener("click", () => actions.onLoadout(selectedWeaponId, selectedArtifactId, id));
        loadoutSpirits.append(button);
        spiritButtons.set(id, button);
    }

    // 缓存签名，避免每帧重建列表
    let rankSignature = "";
    let overSignature = "";
    let loadoutShown = false;

    function buildRankRow(entry: RankEntry, index: number): HTMLLIElement {
        const li = doc.createElement("li");
        li.className = entry.isSelf ? "rank-row is-self" : "rank-row";

        const num = doc.createElement("span");
        num.className = "rank-num";
        num.textContent = `${index + 1}`;

        const dot = doc.createElement("span");
        dot.className = "rank-dot";
        dot.style.background = entry.color;

        li.append(num, dot);
        if (entry.team !== null) {
            const team = doc.createElement("span");
            team.className = `rank-team team-${entry.team}`;
            team.textContent = entry.team;
            li.append(team);
        }

        const name = doc.createElement("span");
        name.className = "rank-name";
        name.textContent = entry.isSelf ? `${entry.name}（你）` : entry.name;

        const stats = doc.createElement("span");
        stats.className = "rank-stats";
        stats.textContent = `${entry.kills} / ${entry.deaths}`;

        li.append(name, stats);
        return li;
    }

    function syncRank(ranking: RankEntry[]): void {
        const signature = ranking
            .map((entry) => `${entry.id}:${entry.kills}:${entry.deaths}:${entry.team ?? "-"}`)
            .join("|");
        if (signature === rankSignature) return;
        rankSignature = signature;
        rankList.replaceChildren();
        ranking.forEach((entry, index) => rankList.append(buildRankRow(entry, index)));
    }

    function syncFeed(vm: ViewModel): void {
        for (let i = 0; i < MAX_FEED; i += 1) {
            const item = feedItems[i];
            const source = vm.hud.feed[vm.hud.feed.length - 1 - i];
            if (!source) {
                item.hidden = true;
                continue;
            }
            item.hidden = false;
            item.textContent = source.text;
            item.style.color = source.color;
            item.style.opacity = String(Math.min(1, Math.max(0, source.life / (FEED_LIFE * 0.5))));
        }
    }

    function syncCooldowns(vm: ViewModel): void {
        setText(abSpiritState, cooldownText(vm.hud.spiritCd));
        setText(abThunderState, cooldownText(vm.hud.thunderCd));
        setText(abDashState, cooldownText(vm.hud.dashCd));
        abSpirit.classList.toggle("cooling", vm.hud.spiritCd > 0);
        abThunder.classList.toggle("cooling", vm.hud.thunderCd > 0);
        abDash.classList.toggle("cooling", vm.hud.dashCd > 0);

        setText(btnSpiritCd, vm.hud.spiritCd > 0 ? `${vm.hud.spiritCd.toFixed(1)}` : "");
        setText(btnThunderCd, vm.hud.thunderCd > 0 ? `${Math.ceil(vm.hud.thunderCd)}` : "");
        setText(btnDashCd, vm.hud.dashCd > 0 ? `${vm.hud.dashCd.toFixed(1)}` : "");
        btnSpirit.classList.toggle("cooling", vm.hud.spiritCd > 0);
        btnThunder.classList.toggle("cooling", vm.hud.thunderCd > 0);
        btnDash.classList.toggle("cooling", vm.hud.dashCd > 0);
    }

    function syncLoadout(vm: ViewModel): void {
        selectedWeaponId = vm.hud.selfWeaponId;
        selectedArtifactId = vm.hud.selfArtifactId;
        selectedSpiritId = vm.hud.selfSpiritId;
        for (const [id, button] of weaponButtons) {
            button.classList.toggle("selected", id === selectedWeaponId);
        }
        for (const [id, button] of artifactButtons) {
            button.classList.toggle("selected", id === selectedArtifactId);
        }
        for (const [id, button] of spiritButtons) {
            button.classList.toggle("selected", id === selectedSpiritId);
        }
        // 技能条 / 触屏按钮随本命五行灵器同步名称与徽记
        const spirit = SPIRITS[selectedSpiritId];
        const spiritColor = cssHex(spirit.color);
        setText(abSpiritIcon, spirit.element);
        abSpiritIcon.style.color = spiritColor;
        abSpiritIcon.style.borderColor = spiritColor;
        setText(abSpiritName, spirit.activeName);
        setText(btnSpiritIcon, spirit.element);
        btnSpiritIcon.style.color = spiritColor;
        setText(btnSpiritLabel, spirit.shortActiveName);

        const show = !vm.hud.selfAlive && vm.phase === "playing";
        loadout.hidden = !show;
        if (show) {
            if (!loadoutShown && doc.pointerLockElement) {
                // 阵亡后释放鼠标指针锁，允许点击装备卡片
                doc.exitPointerLock();
            }
            setText(loadoutTime, String(Math.max(1, vm.hud.respawnSeconds)));
        }
        loadoutShown = show;
    }

    function syncNameplates(vm: ViewModel, project: Projector): void {
        let used = 0;
        for (const player of vm.players) {
            if (player.isSelf || !player.alive || vm.phase !== "playing") continue;
            const entry = nameplates[used];
            if (!entry) break;
            used += 1;

            const point = project(player.x, 2.65, player.z);
            if (!point.visible) {
                entry.root.style.display = "none";
                continue;
            }
            entry.root.style.display = "flex";
            entry.root.style.transform = `translate(${point.x}px, ${point.y}px) translate(-50%, -100%)`;

            const teamPrefix = player.team !== null ? `[${player.team}] ` : "";
            const text = player.spawnGuard > 0 ? `${teamPrefix}${player.name} · 护体` : `${teamPrefix}${player.name}`;
            if (entry.lastText !== text) {
                entry.lastText = text;
                entry.name.textContent = text;
            }
            if (entry.lastColor !== player.color) {
                entry.lastColor = player.color;
                entry.name.style.color = player.color;
                entry.fill.style.background = player.color;
            }
            const width = `${Math.round((player.hp / player.maxHp) * 100)}%`;
            if (entry.lastWidth !== width) {
                entry.lastWidth = width;
                entry.fill.style.width = width;
            }
        }
        for (let i = used; i < nameplates.length; i += 1) {
            nameplates[i].root.style.display = "none";
        }
    }

    function syncOver(vm: ViewModel): void {
        const isOver = vm.phase === "over";
        over.hidden = !isOver;
        if (!isOver) return;

        const signature = `${vm.hud.winnerName}:${vm.hud.winnerTeam}:${vm.hud.selfWon}:${vm.hud.ranking
            .map((entry) => `${entry.id}:${entry.kills}:${entry.deaths}:${entry.team ?? "-"}`)
            .join("|")}`;
        if (signature === overSignature) return;
        overSignature = signature;

        if (vm.hud.winnerName.length === 0) {
            overTitle.textContent = "平局";
        } else if (vm.hud.selfWon) {
            overTitle.textContent = vm.hud.teamMode ? `你赢了！${vm.hud.winnerName}获胜` : "你赢了！";
        } else {
            overTitle.textContent = `胜者：${vm.hud.winnerName}`;
        }

        overRank.replaceChildren();
        vm.hud.ranking.forEach((entry, index) => overRank.append(buildRankRow(entry, index)));
    }

    function update(vm: ViewModel, project: Projector): void {
        setText(hudHp, String(vm.hud.selfHp));
        setText(hudShield, String(vm.hud.selfShield));
        hudShieldChip.hidden = vm.hud.selfShield <= 0;
        setText(hudKills, String(vm.hud.selfKills));
        setText(hudDeaths, String(vm.hud.selfDeaths));
        const weaponName = WEAPONS[vm.hud.selfWeaponId]?.name ?? vm.hud.selfWeaponId;
        const artifactName = ARTIFACTS[vm.hud.selfArtifactId]?.name ?? vm.hud.selfArtifactId;
        const spiritName = SPIRITS[vm.hud.selfSpiritId]?.name ?? vm.hud.selfSpiritId;
        setText(hudLoadout, `${weaponName}·${artifactName}·${spiritName}`);
        setText(hudTimer, formatClock(vm.hud.seconds));
        setText(hudLimit, String(vm.hud.scoreLimit));
        setText(hudRank, `#${vm.hud.selfRank}/${vm.hud.totalPlayers}`);

        const roomText = vm.hud.online
            ? `房间 ${vm.hud.room} · ${vm.hud.modeTitle}`
            : `本地演练 · ${vm.hud.modeTitle}`;
        setText(hudRoom, roomText);
        hudTeamScore.hidden = !vm.hud.teamMode;
        if (vm.hud.teamMode) {
            setText(teamKillsA, String(vm.hud.teamKillsA));
            setText(teamKillsB, String(vm.hud.teamKillsB));
        }
        hudBarFill.style.width = `${Math.round(vm.hud.ratio * 100)}%`;

        // 准星：存活且对局进行中才显示；命中时切到命中反馈样式
        const showCross = vm.hud.selfAlive && vm.phase === "playing";
        crosshair.classList.toggle("hidden", !showCross);
        crosshair.classList.toggle("hit", vm.hud.hitMarker > 0);
        crosshair.style.setProperty("--hit", String(Math.min(1, vm.hud.hitMarker * 2)));

        syncFeed(vm);
        syncRank(vm.hud.ranking);
        syncCooldowns(vm);
        syncLoadout(vm);
        syncNameplates(vm, project);
        syncOver(vm);
    }

    return { update };
}
