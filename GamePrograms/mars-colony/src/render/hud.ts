/**
 * render · HUD / 建造栏 / 进度条 / 飞币
 *
 * 定位：DOM 部分的唯一落点（TEMPLATE-SPEC §3）。只把 ViewModel 写进元素，不做规则判断。
 *       竖屏约定见 TEMPLATE-SPEC §8.5：顶部数值 / 场景 / 底部建造栏三行 grid、safe-area、44px 最小点击。
 *
 * 本款是沙盒：顶部只显示 金币 / 星级 / 评分 / 游客与接待 / 建筑数，没有倒计时和结算层。
 *
 * 输入：createHud(callbacks) —— 卡片点击、拆除、重开三个动作回调给 client
 * 输出：hud.update(vm) 每帧同步
 * 副作用：改写 textContent / class / hidden / style，并绑一次 click 监听
 */
import { BUILDINGS, type BuildingId } from "../kernel/index.ts";
import type { CatalogCard, ViewModel } from "../present/presenter.ts";

/** 界面回调：由 client 提供，hud 不直接改世界。 */
export interface HudCallbacks {
    /** 点建造栏卡片。 */
    onPick(type: BuildingId): void;
    /** 点"拆除"按钮。 */
    onDemolish(id: number): void;
    /** 点"重来"按钮。 */
    onRestart(): void;
    /** 点"导出"：把当前岛屿存成文件。 */
    onExport(): void;
    /** 选好文件后触发：把该文件解析成岛屿。 */
    onImport(file: File): void;
}

export interface HudHandle {
    update(vm: ViewModel): void;
    /** 直接显示一句提示（存档导入这类不由内核产出的消息）。 */
    showToast(text: string): void;
}

/** 星级数组 → "★★★☆☆"。 */
function starText(stars: number, max: number): string {
    const filled = Math.max(0, Math.min(stars, max));
    return "★".repeat(filled) + "☆".repeat(max - filled);
}

export function createHud(callbacks: HudCallbacks, doc: Document = document): HudHandle {
    const coins = doc.querySelector("#hud-coins") as HTMLElement;
    const stars = doc.querySelector("#hud-stars") as HTMLElement;
    const rating = doc.querySelector("#hud-rating") as HTMLElement;
    const residents = doc.querySelector("#hud-residents") as HTMLElement;
    const homes = doc.querySelector("#hud-homes") as HTMLElement;
    const tourists = doc.querySelector("#hud-tourists") as HTMLElement;
    const capacity = doc.querySelector("#hud-capacity") as HTMLElement;
    const touristsBlock = doc.querySelector("#hud-tourists-block") as HTMLElement;
    const oxygen = doc.querySelector("#hud-oxygen") as HTMLElement;
    const oxygenCap = doc.querySelector("#hud-oxygen-cap") as HTMLElement;
    const oxygenBlock = doc.querySelector("#hud-oxygen-block") as HTMLElement;
    const eventLabel = doc.querySelector("#hud-event") as HTMLElement;
    const achievements = doc.querySelector("#hud-achievements") as HTMLElement;
    const achievementsTotal = doc.querySelector("#hud-achievements-total") as HTMLElement;
    const built = doc.querySelector("#hud-built") as HTMLElement;
    const progressFill = doc.querySelector("#hud-progress-fill") as HTMLElement;

    const catalog = doc.querySelector("#catalog") as HTMLElement;
    const selectionBar = doc.querySelector("#selection-bar") as HTMLElement;
    const selectionLabel = doc.querySelector("#selection-label") as HTMLElement;
    const demolishButton = doc.querySelector("#selection-demolish") as HTMLButtonElement;
    const resetButton = doc.querySelector("#reset") as HTMLButtonElement;
    const exportButton = doc.querySelector("#export") as HTMLButtonElement;
    const importButton = doc.querySelector("#import") as HTMLButtonElement;
    const importInput = doc.querySelector("#import-file") as HTMLInputElement;
    const barLayer = doc.querySelector("#bar-layer") as HTMLElement;
    const coinLayer = doc.querySelector("#coin-layer") as HTMLElement;
    const toast = doc.querySelector("#toast") as HTMLElement;

    // ---- 建造栏：四张卡片一次建好，之后只改状态 ----
    const cards = new Map<BuildingId, { root: HTMLButtonElement; cost: HTMLElement; stats: HTMLElement }>();
    for (const def of BUILDINGS) {
        const button = doc.createElement("button");
        button.type = "button";
        button.className = "card";
        button.dataset.id = def.id;

        const name = doc.createElement("span");
        name.className = "card-name";
        name.textContent = def.name;

        const cost = doc.createElement("span");
        cost.className = "card-cost";
        cost.textContent = String(def.cost);

        const stats = doc.createElement("span");
        stats.className = "card-rate";
        // 一行写清这张卡的作用：评分 + 住宅位 / 商业位。
        const parts = [`评${def.score}`];
        if (def.homes > 0) parts.push(`住${def.homes}`);
        if (def.beds > 0) parts.push(`客${def.beds}`);
        stats.textContent = parts.join(" ");

        button.append(name, cost, stats);
        button.addEventListener("click", () => callbacks.onPick(def.id));
        catalog.append(button);
        cards.set(def.id, { root: button, cost, stats });
    }

    demolishButton.addEventListener("click", () => {
        const id = Number(selectionBar.dataset.id ?? "");
        if (Number.isFinite(id)) callbacks.onDemolish(id);
    });
    resetButton.addEventListener("click", () => callbacks.onRestart());
    exportButton.addEventListener("click", () => callbacks.onExport());
    importButton.addEventListener("click", () => importInput.click());
    importInput.addEventListener("change", () => {
        const file = importInput.files?.[0];
        if (file) callbacks.onImport(file);
        // 清空 value，否则连续选同一个文件不会再触发 change。
        importInput.value = "";
    });

    // ---- 进度条与飞币：池化元素，只改样式，不每帧新建节点 ----
    interface BarNode {
        root: HTMLElement;
        fill: HTMLElement;
        building: boolean;
    }

    /** 每个建筑 id 一个进度条节点，建筑没了就摘掉。 */
    const barNodes = new Map<number, BarNode>();
    /** 飞币节点池：最多 MAX 枚，多出来的隐藏。 */
    const coinNodes: HTMLElement[] = [];

    /** 把 vm.bars 投影好的屏幕坐标写进 DOM。 */
    function syncBars(vm: ViewModel): void {
        const seen = new Set<number>();

        for (let i = 0; i < vm.barCount; i += 1) {
            const bar = vm.bars[i];
            seen.add(bar.id);

            let node = barNodes.get(bar.id);
            if (!node) {
                const root = doc.createElement("div");
                // 建节点时就把阶段类带上，否则第一帧的建造条会是"生产"的颜色。
                root.className = bar.building ? "bar building" : "bar";
                const fill = doc.createElement("span");
                fill.className = "bar-fill";
                root.append(fill);
                barLayer.append(root);
                node = { root, fill, building: bar.building };
                barNodes.set(bar.id, node);
            }

            if (node.building !== bar.building) {
                node.building = bar.building;
                node.root.classList.toggle("building", bar.building);
            }

            // translate(-50%,-100%) 让条的底边中点贴在投影点上（建筑头顶）。
            node.root.style.transform =
                "translate(-50%, -100%) translate(" + bar.x.toFixed(1) + "px, " + bar.y.toFixed(1) + "px)";
            node.fill.style.width = Math.round(bar.progress * 100) + "%";
        }

        for (const [id, node] of barNodes) {
            if (seen.has(id)) continue;
            node.root.remove();
            barNodes.delete(id);
        }
    }

    /** 把 vm.coins 的飞币写到 DOM：位置、缩放、透明度、金额文本。 */
    function syncCoins(vm: ViewModel): void {
        while (coinNodes.length < vm.coinCount) {
            const node = doc.createElement("div");
            node.className = "coin";
            coinLayer.append(node);
            coinNodes.push(node);
        }

        for (let i = 0; i < coinNodes.length; i += 1) {
            const node = coinNodes[i];
            if (i >= vm.coinCount) {
                // 用 visibility 隐藏而不是 display，避免每帧触发重排。
                node.style.visibility = "hidden";
                continue;
            }

            const coin = vm.coins[i];
            node.style.visibility = "visible";
            node.style.opacity = coin.alpha.toFixed(3);
            node.style.transform =
                "translate(-50%, -50%) translate(" +
                coin.x.toFixed(1) +
                "px, " +
                coin.y.toFixed(1) +
                "px) scale(" +
                coin.scale.toFixed(3) +
                ")";
            if (node.textContent !== coin.label) node.textContent = coin.label;
        }
    }

    /**
     * 本地提示：内核事件走 vm.toast，这类本地消息没有 vm 可依托，
     * 所以记一个到期时间，在 update 里与 vm.toast 合并显示（内核的优先）。
     */
    let localToast = "";
    let localToastUntil = 0;

    function showToast(text: string): void {
        localToast = text;
        localToastUntil = performance.now() + 1800;
    }

    // 缓存上次写入的值，避免每帧无意义地改 DOM。
    const shown = {
        coins: -1,
        stars: -1,
        rating: -1,
        residents: -1,
        homes: -1,
        tourists: -1,
        capacity: -1,
        achievements: -1,
        oxygen: -1,
        oxygenCap: -1,
        oxygenLow: null as boolean | null,
        event: "\u0000",
        overloaded: null as boolean | null,
        built: -1,
        progress: -1,
        activeCard: "",
        selectionId: -2,
        toastText: "",
    };

    function update(vm: ViewModel): void {
        if (shown.coins !== vm.hud.coins) {
            shown.coins = vm.hud.coins;
            coins.textContent = String(vm.hud.coins);
        }
        if (shown.stars !== vm.hud.stars) {
            shown.stars = vm.hud.stars;
            stars.textContent = starText(vm.hud.stars, vm.hud.starsMax);
        }
        if (shown.rating !== vm.hud.rating) {
            shown.rating = vm.hud.rating;
            rating.textContent = vm.hud.rating.toFixed(1);
        }
        if (shown.residents !== vm.hud.residents || shown.homes !== vm.hud.homes) {
            shown.residents = vm.hud.residents;
            shown.homes = vm.hud.homes;
            residents.textContent = String(vm.hud.residents);
            homes.textContent = String(vm.hud.homes);
        }
        if (shown.achievements !== vm.hud.achievements) {
            shown.achievements = vm.hud.achievements;
            achievements.textContent = String(vm.hud.achievements);
            achievementsTotal.textContent = String(vm.hud.achievementsTotal);
        }
        if (shown.oxygen !== vm.hud.oxygen || shown.oxygenCap !== vm.hud.oxygenCapacity) {
            shown.oxygen = vm.hud.oxygen;
            shown.oxygenCap = vm.hud.oxygenCapacity;
            oxygen.textContent = String(vm.hud.oxygen);
            oxygenCap.textContent = String(vm.hud.oxygenCapacity);
        }
        if (shown.oxygenLow !== vm.hud.oxygenLow) {
            shown.oxygenLow = vm.hud.oxygenLow;
            oxygenBlock.classList.toggle("overloaded", vm.hud.oxygenLow);
        }

        // 事件徽标：沙尘暴 > 补给船加成 > 下一次补给船倒计时。
        const event = vm.hud.stormSeconds > 0
            ? `沙尘暴 ${vm.hud.stormSeconds}s`
            : vm.hud.supplyBoost > 0
              ? `考察团 ${vm.hud.supplyBoost}s`
              : `补给船 ${vm.hud.supplyCooldown}s`;
        if (shown.event !== event) {
            shown.event = event;
            eventLabel.textContent = event;
            eventLabel.classList.toggle("alert", vm.hud.stormSeconds > 0);
            eventLabel.classList.toggle("boost", vm.hud.stormSeconds === 0 && vm.hud.supplyBoost > 0);
        }

        if (shown.tourists !== vm.hud.tourists || shown.capacity !== vm.hud.capacity) {
            shown.tourists = vm.hud.tourists;
            shown.capacity = vm.hud.capacity;
            tourists.textContent = String(vm.hud.tourists);
            capacity.textContent = String(vm.hud.capacity);
        }
        // 游客多于接待位 = 有人住不下，标红提示该补住宿了。
        if (shown.overloaded !== vm.hud.overloaded) {
            shown.overloaded = vm.hud.overloaded;
            touristsBlock.classList.toggle("overloaded", vm.hud.overloaded);
        }
        if (shown.built !== vm.hud.built) {
            shown.built = vm.hud.built;
            built.textContent = String(vm.hud.built);
        }

        const progress = Math.round(vm.hud.incomeProgress * 1000) / 1000;
        if (shown.progress !== progress) {
            shown.progress = progress;
            progressFill.style.width = `${progress * 100}%`;
        }

        syncBars(vm);
        syncCoins(vm);

        const activeCard = vm.catalog.find((card) => card.active)?.id ?? "";
        if (shown.activeCard !== activeCard) {
            shown.activeCard = activeCard;
            for (const card of vm.catalog) {
                cards.get(card.id)?.root.classList.toggle("active", card.active);
            }
        }
        for (const card of vm.catalog) {
            const entry = cards.get(card.id);
            if (!entry) continue;
            // 未解锁的两个类都要置灰：星级不够（locked）和钱不够（poor）。
            entry.root.classList.toggle("locked", card.locked);
            entry.root.classList.toggle("poor", !card.locked && !card.affordable);
            // 未解锁时把作用描述换成解锁门槛，卡片始终只有三行，不会被撑高。
            const text = card.locked ? `${"★".repeat(card.unlockStars)} 解锁` : describeCard(card);
            if (entry.stats.textContent !== text) entry.stats.textContent = text;
        }

        const selectionId = vm.selection ? vm.selection.id : -1;
        if (shown.selectionId !== selectionId) {
            shown.selectionId = selectionId;
            if (vm.selection) {
                selectionBar.hidden = false;
                selectionBar.dataset.id = String(vm.selection.id);
                selectionLabel.textContent = `${vm.selection.name} · 拆除退 ${vm.selection.refund}`;
            } else {
                selectionBar.hidden = true;
                selectionBar.dataset.id = "";
            }
        }

        const external = vm.toast?.text ?? "";
        const local = performance.now() < localToastUntil ? localToast : "";
        const toastText = external || local;
        if (shown.toastText !== toastText) {
            shown.toastText = toastText;
            toast.textContent = toastText;
            toast.classList.toggle("show", toastText !== "");
        }
    }

    return { update, showToast };
}

/** 卡片第二行的作用描述：评分 + 住宅位 / 商业接待位。 */
function describeCard(card: CatalogCard): string {
    const parts = [`评${card.score}`];
    if (card.homes > 0) parts.push(`住${card.homes}`);
    if (card.beds > 0) parts.push(`客${card.beds}`);
    return parts.join(" ");
}
