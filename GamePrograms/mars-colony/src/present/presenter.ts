/**
 * present · 表现层
 *
 * 定位：把内核快照加工成渲染层能直接用的 ViewModel——
 *       相机姿态、建筑视图（含建造进度与选中态）、放置预览、HUD 数值、
 *       游客位置、飞向 HUD 的金币、建筑头顶进度条、火花与提示文案。
 *
 * 本款是沙盒经营：HUD 关心的是**评分 / 星级 / 游客 / 接待位 / 金币**，没有倒计时。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three、不碰 DOM、不使用真正意义的随机源。
 * 游客的相位与火花方向都用确定性哈希/序号算，因此可复现且无需 rng。
 */
import {
    BUILDINGS,
    GRID_SIZE,
    MAX_TOURIST_SPRITES,
    MILESTONES,
    OXYGEN,
    REFUND_RATIO,
    SPARKS_PER_PLACE,
    buildingDef,
    type BuildingId,
    type BuildingPhase,
} from "../kernel/index.ts";
import type { GameEvent, Snapshot } from "../kernel/index.ts";
import {
    cameraHeightFor,
    cameraPose,
    cameraTargetFor,
    clampCameraCenter,
    DESIGN_HEIGHT,
    DESIGN_WIDTH,
    type CameraPose,
} from "./camera.ts";
import { projectToScreen } from "./project.ts";

/** 同时存在的火花上限；超出时丢最旧的（固定容量池）。 */
export const MAX_SPARKS = 64;

/** 火花存活时间（秒）。 */
export const SPARK_LIFE = 0.5;

/** 同时在飞的金币上限；超出时把金额合并到最老的一枚，避免一次结算刷屏。 */
export const MAX_FLYING_COINS = 12;

/** 一枚飞币的行程时长（秒）。 */
const COIN_FLIGHT = 0.72;

/** 提示文案存活时间（秒）。 */
const TOAST_LIFE = 1.8;

/** 进度条池容量：地块 144 格，最多 144 栋建筑。 */
const MAX_BARS = GRID_SIZE * GRID_SIZE;

/** 一颗火花。 */
export interface Spark {
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    life: number;
}

/** 一座建筑在视图里的样子。 */
export interface BuildingView {
    id: number;
    type: BuildingId;
    /** 占地左上角的格坐标。 */
    x: number;
    z: number;
    w: number;
    h: number;
    phase: BuildingPhase;
    /** 建造进度 0..1；active 时无意义（收入周期是全局的）。 */
    progress: number;
    /** 是否被选中（点击后高亮，底部出现拆除按钮）。 */
    selected: boolean;
    /** 刚投产时的高亮剩余时间（秒），用于播放一次"落地"弹出。 */
    fresh: number;
}

/** 一位游客（世界坐标，渲染层用它摆实例）。 */
export interface TouristView {
    x: number;
    z: number;
    /** 0..2：渲染层用它选三种衣服颜色之一。 */
    tone: number;
}

/** 贴在建筑上方的进度条（屏幕像素）。 */
export interface BarView {
    id: number;
    x: number;
    y: number;
    progress: number;
    /** 建造中为 true，已投产为 false——渲染层据此换颜色。 */
    building: boolean;
}

/** 一枚飞向 HUD 的金币（屏幕像素）。 */
export interface CoinView {
    x: number;
    y: number;
    scale: number;
    alpha: number;
    label: string;
}

/** 放置预览：指针所在格 + 是否可放。 */
export interface PreviewView {
    x: number;
    z: number;
    w: number;
    h: number;
    valid: boolean;
}

/** 顶部 HUD 的数字与进度。 */
export interface HudData {
    /** 显示用金币（已取整）。 */
    coins: number;
    /** 殖民地评级（保留一位小数）。 */
    rating: number;
    /** 基地等级 1..5。 */
    stars: number;
    /** 等级上限（渲染层据此画空星）。 */
    starsMax: number;
    /** 已安置的殖民者数（已取整）。 */
    residents: number;
    /** 居住位上限（已取整）。 */
    homes: number;
    /** 愿意来的地球访客数。 */
    tourists: number;
    /** 补给位（已取整）。 */
    capacity: number;
    /** 氧气储备与容量（已取整）。 */
    oxygen: number;
    oxygenCapacity: number;
    /** 供氧不足（低于容量的 20%）。 */
    oxygenLow: boolean;
    /** 沙尘暴剩余秒数（0 = 没在刮）。 */
    stormSeconds: number;
    /** 距下次沙尘暴的秒数。 */
    stormCooldown: number;
    /** 距下次补给船的秒数。 */
    supplyCooldown: number;
    /** 补给船访客加成剩余秒数（0 = 无加成）。 */
    supplyBoost: number;
    /** 已达成的里程碑数。 */
    achievements: number;
    /** 里程碑总数。 */
    achievementsTotal: number;
    /** 接待是否吃紧（游客 > 接待位）——渲染层据此把数字标红。 */
    overloaded: boolean;
    /** 收入周期进度 0..1，用于顶部细条。 */
    incomeProgress: number;
    built: number;
}

/** 底部建造栏的一张卡片。 */
export interface CatalogCard {
    id: BuildingId;
    name: string;
    cost: number;
    /** 评分贡献。 */
    score: number;
    /** 居住位（只有居住舱有）。 */
    homes: number;
    /** 补给位（温室为 0）。 */
    beds: number;
    w: number;
    h: number;
    affordable: boolean;
    active: boolean;
    /** 解锁所需基地等级。 */
    unlockStars: number;
    /** 当前等级不够，未解锁。 */
    locked: boolean;
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    camera: CameraPose;
    width: number;
    height: number;
    buildings: BuildingView[];
    preview: PreviewView | null;
    catalog: CatalogCard[];
    selection: { id: number; name: string; refund: number } | null;
    hud: HudData;
    /** 沙尘强度 0..1：渲染层据此把天空与雾往暗红推。 */
    dust: number;
    /** 访客池，只有前 touristCount 项有效。 */
    tourists: TouristView[];
    touristCount: number;
    sparks: Spark[];
    /** 进度条池，只有前 barCount 项有效。 */
    bars: BarView[];
    barCount: number;
    /** 飞币池，只有前 coinCount 项有效。 */
    coins: CoinView[];
    coinCount: number;
    toast: { text: string; life: number } | null;
}

/** frame 的输入：内核快照之外，还有纯表现的交互状态（由 client 维护）。 */
export interface FrameOptions {
    aspect: number;
    /** 相机看哪里（世界坐标），由 client 的拖动累积得出。 */
    cameraCenter: { x: number; z: number };
    /** 当前选中的待建建筑类型。 */
    placing: BuildingId | null;
    /** 指针悬停的格（已取整到格坐标）；没有指针时为 null。 */
    hover: { x: number; z: number } | null;
    /** 选中的已有建筑 id。 */
    selectedId: number | null;
}

/** 飞币的内部状态：世界起点 + 生命期，屏幕位置每帧算（拖动时跟着建筑走）。 */
interface FlyingCoin {
    worldX: number;
    worldZ: number;
    age: number;
    amount: number;
    active: boolean;
}

function lerp(from: number, to: number, t: number): number {
    return from + (to - from) * t;
}

/** 确定性哈希（0..1）：给游客相位这类装饰用的"伪随机"，同一输入永远同一结果。 */
function hash(n: number): number {
    const value = Math.sin(n * 127.1) * 43758.5453;
    return value - Math.floor(value);
}

export class Presenter {
    /** 表现时钟（秒）：驱动游客散步、火花、漂浮。 */
    private clock = 0;
    private sparks: Spark[] = [];
    /** 刚投产的建筑 id → 剩余高亮时间。 */
    private freshMs = new Map<number, number>();
    private toast: { text: string; life: number } | null = null;

    // ---- 固定容量池：每帧就地写入，不产生新对象 ----
    private readonly flyCoins: FlyingCoin[] = Array.from({ length: MAX_FLYING_COINS }, () => ({
        worldX: 0,
        worldZ: 0,
        age: 0,
        amount: 0,
        active: false,
    }));
    private readonly barPool: BarView[] = Array.from({ length: MAX_BARS }, () => ({
        id: 0,
        x: 0,
        y: 0,
        progress: 0,
        building: false,
    }));
    private readonly coinPool: CoinView[] = Array.from({ length: MAX_FLYING_COINS }, () => ({
        x: 0,
        y: 0,
        scale: 1,
        alpha: 1,
        label: "",
    }));
    private readonly touristPool: TouristView[] = Array.from({ length: MAX_TOURIST_SPRITES }, () => ({
        x: 0,
        z: 0,
        tone: 0,
    }));

    /**
     * 消费内核事件：
     *   placed/built/demolished → 火花
     *   harvest                 → 放飞币（超过上限则合并金额）
     *   levelUp                 → 星级提升提示
     *   rejected                → 被拒原因提示
     * 文案属于表现层，所以在这里翻译，而不是让内核产出中文。
     */
    consume(events: GameEvent[]): void {
        for (const event of events) {
            if (event.type === "placed" || event.type === "built" || event.type === "demolished") {
                this.burst(event.x, event.z);
            } else if (event.type === "harvest") {
                this.launchCoin(event.x, event.z, event.amount);
            } else if (event.type === "stormStart") {
                this.showToast("沙尘暴来袭，访客锐减", TOAST_LIFE);
            } else if (event.type === "stormEnd") {
                this.showToast("沙尘暴过去", TOAST_LIFE);
            } else if (event.type === "supplyArrive") {
                this.showToast(
                    event.bonus > 0 ? `地球补给船抵达 +${event.bonus} 资源` : "地球补给船抵达",
                    TOAST_LIFE
                );
            } else if (event.type === "oxygenLow") {
                this.showToast("供氧不足，评级下滑", TOAST_LIFE);
            } else if (event.type === "levelUp") {
                this.showToast(`基地升到 ${event.stars} 级`, TOAST_LIFE);
            } else if (event.type === "achievement") {
                this.showToast(`成就：${event.label}`, TOAST_LIFE);
            } else if (event.type === "rejected") {
                this.showToast(REJECT_TEXT[event.reason], TOAST_LIFE);
            }
        }
    }

    /** 推进表现动画：游客、火花、飞币、投产高亮、提示倒计时。 */
    update(dt: number): void {
        this.clock += dt;

        for (let i = this.sparks.length - 1; i >= 0; i -= 1) {
            const spark = this.sparks[i];
            spark.life -= dt;
            if (spark.life <= 0) {
                this.sparks[i] = this.sparks[this.sparks.length - 1];
                this.sparks.pop();
                continue;
            }
            spark.x += spark.vx * dt;
            spark.y += spark.vy * dt;
            spark.z += spark.vz * dt;
            spark.vy -= 12 * dt;
        }

        for (const coin of this.flyCoins) {
            if (!coin.active) continue;
            coin.age += dt;
            if (coin.age >= COIN_FLIGHT) coin.active = false;
        }

        for (const [id, life] of this.freshMs) {
            const next = life - dt;
            if (next <= 0) this.freshMs.delete(id);
            else this.freshMs.set(id, next);
        }

        if (this.toast) {
            this.toast.life -= dt;
            if (this.toast.life <= 0) this.toast = null;
        }
    }

    /**
     * 生成视图数据。
     * @param cur   最新快照
     * @param prev  上一快照（金币显示做插值，避免 15/30 Hz 跳字）
     * @param alpha 当前帧在 prev→cur 之间的位置（0..1）
     * @param opts  画布宽高比 + 交互状态
     */
    frame(cur: Snapshot, prev: Snapshot, alpha: number, opts: FrameOptions): ViewModel {
        const center = clampCameraCenter(opts.cameraCenter.x, opts.cameraCenter.z);
        const camera = cameraPose(cameraTargetFor(center, opts.aspect), cameraHeightFor(opts.aspect));

        const buildings = cur.buildings.map((building) => ({
            id: building.id,
            type: building.type,
            x: building.x,
            z: building.z,
            w: building.w,
            h: building.h,
            phase: building.phase,
            progress: building.progress,
            selected: building.id === opts.selectedId,
            fresh: this.freshMs.get(building.id) ?? 0,
        }));

        // 刚投产的建筑要记一笔高亮：上一帧还在盖、这一帧变 active。
        for (const building of cur.buildings) {
            const before = prev.buildings.find((old) => old.id === building.id);
            if (before && before.phase === "building" && building.phase === "active") {
                this.freshMs.set(building.id, 0.4);
            }
        }

        const coins = lerp(prev.coins, cur.coins, alpha);
        const touristCount = this.fillTourists(cur);
        const barCount = this.fillBars(cur, camera);
        const coinCount = this.fillCoins(camera);

        return {
            camera,
            width: STAGE_WIDTH,
            height: STAGE_HEIGHT,
            buildings,
            preview: this.previewFor(opts, cur),
            catalog: this.catalogFor(cur.coins, cur.stars, opts.placing),
            selection: this.selectionFor(cur, opts.selectedId),
            hud: {
                coins: Math.floor(coins),
                rating: Math.round(cur.rating * 10) / 10,
                oxygen: Math.floor(cur.oxygen),
                oxygenCapacity: Math.floor(cur.oxygenCapacity),
                oxygenLow: cur.oxygenCapacity > 0 && cur.oxygen < cur.oxygenCapacity * OXYGEN.stressRatio,
                stormSeconds: Math.ceil(cur.stormRemaining),
                stormCooldown: Math.ceil(cur.stormCooldown),
                supplyCooldown: Math.ceil(cur.supplyCooldown),
                supplyBoost: Math.ceil(cur.supplyBoost),
                stars: cur.stars,
                starsMax: 5,
                residents: Math.floor(cur.residents),
                homes: Math.floor(cur.homes),
                tourists: cur.tourists,
                capacity: Math.floor(cur.capacity),
                achievements: cur.achievements,
                achievementsTotal: MILESTONES.length,
                overloaded: cur.tourists > cur.capacity,
                incomeProgress: cur.incomeProgress,
                built: cur.buildings.length,
            },
            dust: cur.stormActive ? 1 : 0,
            tourists: this.touristPool,
            touristCount,
            sparks: this.sparks,
            bars: this.barPool,
            barCount,
            coins: this.coinPool,
            coinCount,
            toast: this.toast,
        };
    }

    /**
     * 游客：沿可建区外的一圈"散步道"走动。
     *
     * 位置全部由 clock 与序号推出（一半顺时针、一半逆时针，半径与速度各不相同），
     * 所以不需要内核维护每个人的坐标，也不会因为帧率变化而抖动。
     */
    private fillTourists(cur: Snapshot): number {
        const count = Math.min(cur.tourists, MAX_TOURIST_SPRITES);
        const center = GRID_SIZE / 2;

        for (let i = 0; i < count; i += 1) {
            const direction = i % 2 === 0 ? 1 : -1;
            const speed = 0.06 + hash(i * 3.3) * 0.05;
            // 贴着可建区外沿散步（岩石带在更外面），看起来像在参观聚落。
            const radius = GRID_SIZE / 2 + 0.35 + hash(i * 7.1) * 2;
            const angle = hash(i * 11.7) * Math.PI * 2 + this.clock * speed * direction;

            const view = this.touristPool[i];
            view.x = center + Math.cos(angle) * radius;
            view.z = center + Math.sin(angle) * radius;
            view.tone = i % 3;
        }

        return count;
    }

    /** 把所有建筑头顶的进度条投影到屏幕，写入池。返回有效条数。 */
    private fillBars(cur: Snapshot, camera: CameraPose): number {
        let count = 0;

        for (const building of cur.buildings) {
            if (count >= MAX_BARS) break;

            const building_ = building.phase === "building";
            const def = buildingDef(building.type);
            if (!def) continue;

            // 既不住人也不接客的建筑（公园）建好后不再需要进度条。
            if (!building_ && def.beds <= 0 && def.homes <= 0) continue;

            // 建造中的建筑还在往地下沉，条也要跟着降，始终贴在屋顶上方。
            const rise = building_ ? Math.max(0, building.progress) : 1;
            const top = BUILDING_HEIGHT[building.type] * rise + 0.22;
            const point = projectToScreen(
                { x: building.x + building.w / 2, y: top, z: building.z + building.h / 2 },
                camera,
                STAGE_WIDTH,
                STAGE_HEIGHT
            );
            if (!point) continue;

            const bar = this.barPool[count];
            bar.id = building.id;
            bar.x = point.x;
            bar.y = point.y;
            // 已投产的条读全局收入周期：所有接待建筑同步走，像"整点结算"。
            bar.progress = building_ ? building.progress : cur.incomeProgress;
            bar.building = building_;
            count += 1;
        }

        return count;
    }

    /**
     * 把飞币池写成屏幕坐标：起点 = 建筑位置（每帧投影，拖动时跟着走），
     * 终点 = HUD 金币的位置，路径用二次贝塞尔拱一下，避免直线穿过地块。
     */
    private fillCoins(camera: CameraPose): number {
        const targetX = STAGE_WIDTH * 0.075;
        const targetY = STAGE_HEIGHT * 0.035;

        let count = 0;

        for (const coin of this.flyCoins) {
            if (!coin.active || count >= MAX_FLYING_COINS) continue;

            const from = projectToScreen(
                { x: coin.worldX + 0.5, y: 0.9, z: coin.worldZ + 0.5 },
                camera,
                STAGE_WIDTH,
                STAGE_HEIGHT
            );
            if (!from) continue;

            const k = Math.min(coin.age / COIN_FLIGHT, 1);
            const controlX = (from.x + targetX) / 2;
            const controlY =
                Math.min(from.y, targetY) - Math.max(60, Math.hypot(targetX - from.x, targetY - from.y) * 0.35);

            const inv = 1 - k;
            const view = this.coinPool[count];
            view.x = inv * inv * from.x + 2 * inv * k * controlX + k * k * targetX;
            view.y = inv * inv * from.y + 2 * inv * k * controlY + k * k * targetY;
            view.scale = 1 - 0.35 * k;
            view.alpha = k < 0.85 ? 1 : Math.max(1 - (k - 0.85) / 0.15, 0);
            view.label = formatAmount(coin.amount);
            count += 1;
        }

        return count;
    }

    /** 放置预览：只有选了建筑类型且指针在地块内才出现。 */
    private previewFor(opts: FrameOptions, cur: Snapshot): ViewModel["preview"] {
        if (!opts.placing || !opts.hover) return null;

        const def = buildingDef(opts.placing);
        if (!def) return null;

        const x = opts.hover.x;
        const z = opts.hover.z;
        const insideGrid = x >= 0 && z >= 0 && x + def.w <= GRID_SIZE && z + def.h <= GRID_SIZE;
        const free =
            insideGrid &&
            !cur.buildings.some(
                (b) => x < b.x + b.w && x + def.w > b.x && z < b.z + b.h && z + def.h > b.z
            );

        return { x, z, w: def.w, h: def.h, valid: insideGrid && free && cur.coins >= def.cost };
    }

    /** 建造栏：四个类型固定顺序，价格不够时置灰但仍可点（点了给"金币不足"提示）。 */
    private catalogFor(coins: number, stars: number, placing: BuildingId | null): CatalogCard[] {
        return BUILDINGS.map((def) => ({
            id: def.id,
            name: def.name,
            cost: def.cost,
            score: def.score,
            homes: def.homes,
            beds: def.beds,
            w: def.w,
            h: def.h,
            affordable: coins >= def.cost,
            active: placing === def.id,
            unlockStars: def.unlockStars,
            locked: stars < def.unlockStars,
        }));
    }

    /** 选中建筑的拆除信息（退款金额由内核的 REFUND_RATIO 决定，这里只做展示）。 */
    private selectionFor(cur: Snapshot, selectedId: number | null): ViewModel["selection"] {
        if (selectedId === null) return null;

        const building = cur.buildings.find((b) => b.id === selectedId);
        if (!building) return null;

        const def = buildingDef(building.type);
        if (!def) return null;

        return { id: building.id, name: def.name, refund: Math.round(def.cost * REFUND_RATIO) };
    }

    /** 发射一枚飞币；池满时把金额合并到最老的一枚（视觉上"这一波钱一起收了"）。 */
    private launchCoin(gridX: number, gridZ: number, amount: number): void {
        const free = this.flyCoins.find((coin) => !coin.active);
        if (free) {
            free.worldX = gridX;
            free.worldZ = gridZ;
            free.age = 0;
            free.amount = amount;
            free.active = true;
            return;
        }

        let oldest = this.flyCoins[0];
        for (const coin of this.flyCoins) {
            if (coin.age > oldest.age) oldest = coin;
        }
        oldest.amount += amount;
    }

    /** 在指定格炸开一圈火花；方向按序号均分，不需要随机源。 */
    private burst(gridX: number, gridZ: number): void {
        for (let i = 0; i < SPARKS_PER_PLACE; i += 1) {
            if (this.sparks.length >= MAX_SPARKS) this.sparks.shift();

            const angle = (i / SPARKS_PER_PLACE) * Math.PI * 2;
            const speed = 1.6 + (i % 3) * 0.5;
            this.sparks.push({
                x: gridX + 0.5,
                y: 0.4,
                z: gridZ + 0.5,
                vx: Math.cos(angle) * speed,
                vy: 2.6 + (i % 2) * 0.6,
                vz: Math.sin(angle) * speed,
                life: SPARK_LIFE,
            });
        }
    }

    private showToast(text: string, life: number): void {
        this.toast = { text, life };
    }
}

/** 金额显示：小于 10 保留一位小数，避免"4"和"4.5"混着看不出差别。 */
function formatAmount(amount: number): string {
    return amount < 10 ? amount.toFixed(1) : String(Math.round(amount));
}

/** 被拒原因 → 提示文案。放这里而不是内核：内核只产出原因码，不产出中文。 */
const REJECT_TEXT: Record<string, string> = {
    coins: "资源不足",
    occupied: "这里已经有建筑",
    bounds: "超出地块",
    unknown: "未知设施",
    locked: "基地等级不够，还没解锁",
};

/** 建筑在视图里的基础高度（世界单位），渲染层用它决定盒子高度与进度条位置。 */
export const BUILDING_HEIGHT: Record<BuildingId, number> = {
    habitat: 0.7,
    depot: 0.9,
    refinery: 1.2,
    greenhouse: 0.42,
};

/** 火花半径（世界单位）。 */
export const SPARK_SIZE = 0.09;

/**
 * stage 的逻辑像素尺寸：从 camera.ts 的设计分辨率派生，避免两处各写一份。
 * 进度条与飞币都要投影到 stage 坐标系里，所以是常量而不是窗口尺寸。
 */
export const STAGE_WIDTH = DESIGN_WIDTH;
export const STAGE_HEIGHT = DESIGN_HEIGHT;

/** 供 client 判断"点到了哪一格"时用的世界→格换算。 */
export function worldToCell(x: number, z: number): { x: number; z: number } {
    return { x: Math.floor(x), z: Math.floor(z) };
}

/** 相机中心初始值：地块正中。 */
export const DEFAULT_CAMERA_CENTER = { x: GRID_SIZE / 2, z: GRID_SIZE / 2 };
