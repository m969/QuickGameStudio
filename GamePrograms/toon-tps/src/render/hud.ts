/**
 * render · HUD 与结算
 *
 * 定位：DOM 部分的唯一落点（TEMPLATE-SPEC §3）。只把 ViewModel 里的文本与比例写进元素，
 *       不做规则判断——血量、击败数、倒计时、排行、命中反馈都在 present 算好。
 *
 * 输入：
 *   createHud(actions)      绑定结算重开按钮
 *   hud.update(vm, project) 每帧同步状态栏、排行榜、击杀提示、姓名牌、阵亡提示与结算层
 * 输出：HudHandle
 * 副作用：改写 DOM 内容与样式；重建排行 / 结算列表时创建少量 DOM 节点。
 *
 * 池（TEMPLATE-SPEC §4）：姓名牌（8）与击杀提示（4）都使用固定上限 DOM 池，不随事件无限增长。
 */
import { PLAYER } from "../kernel/index.ts";
import { FEED_LIFE, MAX_FEED, type RankEntry, type ViewModel } from "../present/presenter.ts";

/** HUD 操作回调：由 client 接收并转成内核 Intent。 */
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

/** 创建 HUD 句柄。 */
export function createHud(actions: HudActions, doc: Document = document): HudHandle {
    const hudHp = requireEl<HTMLElement>(doc, "#hud-hp");
    const hudKills = requireEl<HTMLElement>(doc, "#hud-kills");
    const hudDeaths = requireEl<HTMLElement>(doc, "#hud-deaths");
    const hudTimer = requireEl<HTMLElement>(doc, "#hud-timer");
    const hudRoom = requireEl<HTMLElement>(doc, "#hud-room");
    const hudLimit = requireEl<HTMLElement>(doc, "#hud-limit");
    const hudRank = requireEl<HTMLElement>(doc, "#hud-rank");
    const hudBarFill = requireEl<HTMLElement>(doc, "#hud-bar-fill");

    const crosshair = requireEl<HTMLElement>(doc, "#crosshair");
    const respawn = requireEl<HTMLElement>(doc, "#respawn");
    const respawnTime = requireEl<HTMLElement>(doc, "#respawn-time");

    const feedRoot = requireEl<HTMLElement>(doc, "#feed");
    const rankList = requireEl<HTMLOListElement>(doc, "#rank-list");

    const nameplateLayer = requireEl<HTMLElement>(doc, "#nameplate-layer");

    const over = requireEl<HTMLElement>(doc, "#over");
    const overTitle = requireEl<HTMLElement>(doc, "#over-title");
    const overRank = requireEl<HTMLOListElement>(doc, "#over-rank");
    const overRestart = requireEl<HTMLButtonElement>(doc, "#over-restart");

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

    // 缓存签名，避免每帧重建列表
    let rankSignature = "";
    let overSignature = "";

    function buildRankRow(entry: RankEntry, index: number): HTMLLIElement {
        const li = doc.createElement("li");
        li.className = entry.isSelf ? "rank-row is-self" : "rank-row";

        const num = doc.createElement("span");
        num.className = "rank-num";
        num.textContent = `${index + 1}`;

        const dot = doc.createElement("span");
        dot.className = "rank-dot";
        dot.style.background = entry.color;

        const name = doc.createElement("span");
        name.className = "rank-name";
        name.textContent = entry.isSelf ? `${entry.name}（你）` : entry.name;

        const stats = doc.createElement("span");
        stats.className = "rank-stats";
        stats.textContent = `${entry.kills} / ${entry.deaths}`;

        li.append(num, dot, name, stats);
        return li;
    }

    function syncRank(ranking: RankEntry[]): void {
        const signature = ranking.map((entry) => `${entry.id}:${entry.kills}:${entry.deaths}`).join("|");
        if (signature === rankSignature) return;
        rankSignature = signature;
        rankList.replaceChildren();
        ranking.forEach((entry, index) => rankList.append(buildRankRow(entry, index)));
    }

    function syncFeed(vm: ViewModel): void {
        // 最新一条显示在最上面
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

    function syncNameplates(vm: ViewModel, project: Projector): void {
        let used = 0;
        for (const player of vm.players) {
            if (player.isSelf || !player.alive || vm.phase !== "playing") continue;
            const entry = nameplates[used];
            if (!entry) break;
            used += 1;

            const point = project(player.x, 2.35, player.z);
            if (!point.visible) {
                entry.root.style.display = "none";
                continue;
            }
            entry.root.style.display = "flex";
            entry.root.style.transform = `translate(${point.x}px, ${point.y}px) translate(-50%, -100%)`;

            const text = player.spawnGuard > 0 ? `${player.name} · 保护` : player.name;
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

        const signature = `${vm.hud.winnerName}:${vm.hud.selfWon}:${vm.hud.ranking
            .map((entry) => `${entry.id}:${entry.kills}:${entry.deaths}`)
            .join("|")}`;
        if (signature === overSignature) return;
        overSignature = signature;

        if (vm.hud.winnerName.length === 0) {
            overTitle.textContent = "平局";
        } else if (vm.hud.selfWon) {
            overTitle.textContent = "你赢了！";
        } else {
            overTitle.textContent = `胜者：${vm.hud.winnerName}`;
        }

        overRank.replaceChildren();
        vm.hud.ranking.forEach((entry, index) => overRank.append(buildRankRow(entry, index)));
    }

    function update(vm: ViewModel, project: Projector): void {
        setText(hudHp, String(vm.hud.selfHp));
        setText(hudKills, String(vm.hud.selfKills));
        setText(hudDeaths, String(vm.hud.selfDeaths));
        setText(hudTimer, formatClock(vm.hud.seconds));
        setText(hudLimit, String(vm.hud.scoreLimit));
        setText(hudRank, `#${vm.hud.selfRank}/${vm.hud.totalPlayers}`);

        const roomText = vm.hud.online ? `房间 ${vm.hud.room}` : "本地演练";
        setText(hudRoom, roomText);
        hudBarFill.style.width = `${Math.round(vm.hud.ratio * 100)}%`;

        // 准星：存活且对局进行中才显示；命中时切到命中反馈样式
        const showCross = vm.hud.selfAlive && vm.phase === "playing";
        crosshair.classList.toggle("hidden", !showCross);
        crosshair.classList.toggle("hit", vm.hud.hitMarker > 0);
        crosshair.style.setProperty("--hit", String(Math.min(1, vm.hud.hitMarker * 2)));

        // 阵亡等待提示
        const showRespawn = !vm.hud.selfAlive && vm.phase === "playing";
        respawn.hidden = !showRespawn;
        if (showRespawn) setText(respawnTime, String(vm.hud.respawnSeconds));

        syncFeed(vm);
        syncRank(vm.hud.ranking);
        syncNameplates(vm, project);
        syncOver(vm);
    }

    return { update };
}
