/**
 * kernel · 规则推进
 *
 * 定位：五层架构里唯一"世界会变化"的地方。入口分工：
 *   applyIntent  外部意图写入世界（唯一写入口：放置 / 拆除 / 重开）
 *   step         按固定步长推进建造进度、收入周期、游客消费
 *   drainEvents  取走本帧产出的一次性事件
 *   snapshot     给表现层/网络的浅视图
 *   hashState    逐 tick 摘要，用于复现对拍
 *
 * 本款是沙盒：没有倒计时、没有胜负，只有"评分 → 游客 → 收入"的循环。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three / DOM / Math.random / Date / async。
 */
import {
    BUILDINGS,
    BUILD_SECONDS,
    INCOME_CYCLE,
    MILESTONES,
    OXYGEN,
    PRICE_PER_TOURIST,
    RATING_PRICE_BONUS,
    REFUND_RATIO,
    RENT_PER_RESIDENT,
    RESIDENT_GROWTH_PER_SECOND,
    STORM,
    SUPPLY,
    buildingDef,
    type BuildingId,
} from "./config.ts";
import {
    buildingAt,
    buildingBeds,
    buildingHomes,
    greenhouseCount,
    inBounds,
    isFree,
    recomputeStats,
    refreshDerived,
    resetWorld,
    type Building,
    type GameEvent,
    type World,
} from "./world.ts";

/** 外部意图。必须是可 JSON 序列化的普通对象，且带 type 字段。 */
export type Intent =
    | { type: "place"; building: BuildingId; x: number; z: number }
    | { type: "demolish"; id: number }
    | { type: "restart" };

/** 交给表现层/网络的浅视图：静态配置不重复携带，只带每帧会变的字段。 */
export interface Snapshot {
    time: number;
    coins: number;
    rating: number;
    residents: number;
    homes: number;
    tourists: number;
    capacity: number;
    stars: number;
    /** 建筑贡献的原始评级（不含天气修正）。 */
    baseRating: number;
    /** 氧气储备与容量。 */
    oxygen: number;
    oxygenCapacity: number;
    /** 沙尘暴与补给船状态（表现层据此画天色与倒计时）。 */
    stormActive: boolean;
    stormRemaining: number;
    stormCooldown: number;
    supplyCooldown: number;
    supplyBoost: number;
    /** 已达成的里程碑数量（HUD 显示 n/总数）。 */
    achievements: number;
    /** 收入周期进度 0..1：所有已投产建筑的进度条都读它。 */
    incomeProgress: number;
    buildings: Building[];
}

/**
 * 应用一条意图。
 * 放置与拆除都在这里做校验并扣/退金币，client 与 server 都不能直接改 world 字段。
 */
export function applyIntent(world: World, intent: Intent): void {
    switch (intent.type) {
        case "place":
            place(world, intent.building, intent.x, intent.z);
            return;
        case "demolish":
            demolish(world, intent.id);
            return;
        case "restart":
            resetWorld(world);
            world.events.push({ type: "restart" });
            return;
    }
}

/**
 * 推进一个固定步长。
 * 顺序：计时 → 建造进度 → 收入周期（满一轮结算一次游客消费）。
 */
export function step(world: World, dt: number): void {
    world.ticks += 1;
    world.time += dt;

    advanceWeather(world, dt);
    advanceConstruction(world, dt);
    growResidents(world, dt);
    advanceIncome(world, dt);
    // 每 tick 刷新有效评级与访客数：沙尘暴一刮起来，访客要立刻掉，而不是等下一轮结算。
    refreshDerived(world);
    checkAchievements(world);
}

/** 取走本帧事件并清空；调用方（client 做特效 / server 广播）负责转发。 */
export function drainEvents(world: World): GameEvent[] {
    if (world.events.length === 0) return [];
    const events = world.events;
    world.events = [];
    return events;
}

/** 浅视图：拷贝建筑数组与其中的对象，避免调用方持有 world 内部引用。 */
export function snapshot(world: World): Snapshot {
    return {
        time: world.time,
        coins: world.coins,
        rating: world.rating,
        residents: world.residents,
        homes: world.homes,
        tourists: world.tourists,
        capacity: world.capacity,
        stars: world.stars,
        baseRating: world.baseRating,
        oxygen: world.oxygen,
        oxygenCapacity: world.oxygenCapacity,
        stormActive: world.stormActive,
        stormRemaining: world.stormRemaining,
        stormCooldown: world.stormCooldown,
        supplyCooldown: world.supplyCooldown,
        supplyBoost: world.supplyBoost,
        achievements: world.achievements.length,
        incomeProgress: world.incomeProgress,
        buildings: world.buildings.map((b) => ({ ...b })),
    };
}

/**
 * 状态摘要（FNV-1a 32 位）。
 * 刻意排除 events（一次性，消费时机不同）；浮点量统一取 1e-3，避免最后一位抖动。
 */
export function hashState(world: World): string {
    const text = JSON.stringify({
        seed: world.seed,
        rng: world.rng.state,
        time: Math.round(world.time * 1e6),
        coins: Math.round(world.coins * 1e3),
        rating: Math.round(world.rating * 1e3),
        residents: Math.round(world.residents * 1e3),
        homes: Math.round(world.homes * 1e3),
        tourists: world.tourists,
        capacity: Math.round(world.capacity * 1e3),
        stars: world.stars,
        baseRating: Math.round(world.baseRating * 1e3),
        oxygen: Math.round(world.oxygen * 1e3),
        oxygenCapacity: Math.round(world.oxygenCapacity * 1e3),
        stormActive: world.stormActive,
        stormRemaining: Math.round(world.stormRemaining * 1e3),
        stormCooldown: Math.round(world.stormCooldown * 1e3),
        supplyCooldown: Math.round(world.supplyCooldown * 1e3),
        supplyBoost: Math.round(world.supplyBoost * 1e3),
        achievements: world.achievements,
        incomeProgress: Math.round(world.incomeProgress * 1e6),
        buildings: world.buildings.map((b) => ({ ...b, progress: Math.round(b.progress * 1e3) })),
        nextId: world.nextId,
        ticks: world.ticks,
    });

    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * 推进建造进度：建筑一层层盖起来，到 1 转为 active 并重算经营指标。
 * 建造期间不贡献评分、不接待游客。
 */
function advanceConstruction(world: World, dt: number): void {
    let statsDirty = false;

    for (const building of world.buildings) {
        if (building.phase !== "building") continue;

        building.progress += dt / BUILD_SECONDS[building.type];
        if (building.progress < 1) continue;

        building.phase = "active";
        building.progress = 0;
        statsDirty = true;
        world.events.push({ type: "built", x: building.x, z: building.z, building: building.type });
    }

    // 一批建完后集中重算一次，避免每栋建筑各扫全场。
    if (statsDirty) recomputeStats(world);
}

/**
 * 居民入住：朝住宅上限慢慢填，像真的有人陆续搬进来。
 * 拆掉住宅时 recomputeStats 会把居民数直接压到新上限（住不下的人立刻搬走）。
 */
function growResidents(world: World, dt: number): void {
    if (world.homes <= 0) {
        world.residents = 0;
        return;
    }
    if (world.residents >= world.homes) {
        world.residents = world.homes;
        return;
    }
    world.residents = Math.min(world.homes, world.residents + RESIDENT_GROWTH_PER_SECOND * dt);
}

/**
 * 推进收入周期。满一轮结算两条收入：
 *
 *   租金 = 居民数 × RENT_PER_RESIDENT          —— 稳定，来自住宅
 *   消费 = min(游客, 接待位) × 单价(随评分涨)   —— 波动，来自商业建筑
 *
 * 两条都按对应建筑的"贡献比例"分摊成多枚飞币，所以看到金币从不同房子飞出来。
 */
function advanceIncome(world: World, dt: number): void {
    world.incomeProgress += dt / INCOME_CYCLE;
    if (world.incomeProgress < 1) return;

    world.incomeProgress = 0;

    // 氧气与收入同拍：一轮"呼吸 + 消费"结算一次。
    settleOxygen(world);
    refreshDerived(world);

    const rentIncome = Math.floor(world.residents) * RENT_PER_RESIDENT;
    const served = Math.min(world.tourists, Math.floor(world.capacity));
    // 单价随评分上涨：评分既决定来多少人，也决定每人花多少。
    const unitPrice = PRICE_PER_TOURIST * (1 + world.rating * RATING_PRICE_BONUS);
    const spendIncome = served * unitPrice;

    if (rentIncome <= 0 && spendIncome <= 0) return;

    world.coins += rentIncome + spendIncome;

    // 租金按住宅位分摊
    if (rentIncome > 0) emitShares(world, rentIncome, buildingHomes);
    // 消费按商业接待位分摊
    if (spendIncome > 0) emitShares(world, spendIncome, buildingBeds);
}

/**
 * 把一笔收入按各建筑的贡献比例拆成多条 harvest 事件（→ 多枚飞币）。
 * @param share 取某建筑贡献量的函数（住宅位或商业位）
 */
function emitShares(world: World, amount: number, share: (world: World, building: Building) => number): void {
    const hosts = world.buildings.filter((b) => b.phase === "active" && share(world, b) > 0);
    const total = hosts.reduce((sum, b) => sum + share(world, b), 0);
    if (total <= 0) return;

    for (const host of hosts) {
        world.events.push({
            type: "harvest",
            x: host.x,
            z: host.z,
            amount: (amount * share(world, host)) / total,
        });
    }
}

/**
 * 推进天气计时：沙尘暴与地球补给船。
 *
 * 两者都是固定节奏的"外部事件"，用倒计时推进，不依赖随机源，所以同一局里
 * 什么时候刮风、什么时候来船是可复现的。结束时用事件通知表现层（toast / 天色）。
 */
function advanceWeather(world: World, dt: number): void {
    // ---- 沙尘暴 ----
    if (world.stormActive) {
        world.stormRemaining -= dt;
        if (world.stormRemaining <= 0) {
            world.stormActive = false;
            world.stormRemaining = 0;
            world.stormCooldown = STORM.interval;
            world.events.push({ type: "stormEnd" });
        }
    } else {
        world.stormCooldown -= dt;
        if (world.stormCooldown <= 0) {
            world.stormActive = true;
            world.stormRemaining = STORM.duration;
            world.stormCooldown = 0;
            world.events.push({ type: "stormStart" });
        }
    }

    // ---- 地球补给船 ----
    if (world.supplyBoost > 0) {
        world.supplyBoost = Math.max(0, world.supplyBoost - dt);
    }

    world.supplyCooldown -= dt;
    if (world.supplyCooldown <= 0) {
        world.supplyCooldown = SUPPLY.interval;
        world.supplyBoost = SUPPLY.boostDuration;

        // 抵达奖励：按当前殖民者数给一笔额外资源，算"地球捎来的补给"。
        const bonus = Math.floor(world.residents) * SUPPLY.bonusPerColonist;
        if (bonus > 0) world.coins += bonus;

        world.events.push({ type: "supplyArrive", bonus });
    }
}

/**
 * 氧气结算（跟收入同拍）：温室产氧、殖民者耗氧。
 *
 * 缺氧不会立刻崩：评级先打七折（访客变少），持续见底才开始流失殖民者。
 */
function settleOxygen(world: World): void {
    const greenhouses = greenhouseCount(world);
    const produced = greenhouses * OXYGEN.producePerGreenhouse;
    const consumed = world.residents * OXYGEN.consumePerColonist;

    world.oxygen = Math.min(world.oxygenCapacity, Math.max(0, world.oxygen + produced - consumed));

    const ratio = world.oxygenCapacity > 0 ? world.oxygen / world.oxygenCapacity : 1;
    if (ratio > OXYGEN.stressRatio) return;

    // 已经处在供氧不足里：只有彻底见底才逼人走。
    world.events.push({ type: "oxygenLow" });
    if (world.oxygen <= 0 && world.residents > 0) {
        world.residents = Math.max(0, world.residents - OXYGEN.starveLoss);
    }
}

/** 检查里程碑：达成的记进 world.achievements 并产出一次性事件。 */
function checkAchievements(world: World): void {
    for (const milestone of MILESTONES) {
        if (world.achievements.includes(milestone.id)) continue;

        const reached =
            milestone.metric === "rating"
                ? world.rating
                : milestone.metric === "residents"
                  ? world.residents
                  : milestone.metric === "tourists"
                    ? world.tourists
                    : milestone.metric === "buildings"
                      ? world.buildings.length
                      : world.coins;

        if (reached < milestone.value) continue;

        world.achievements.push(milestone.id);
        world.events.push({ type: "achievement", label: milestone.label });
    }
}

/** 放置：校验边界 → 校验占地 → 校验金币，任何一步失败都产出一条 rejected 事件而不是静默忽略。 */
function place(world: World, type: BuildingId, x: number, z: number): void {
    const def = buildingDef(type);
    if (!def) {
        world.events.push({ type: "rejected", reason: "unknown" });
        return;
    }

    // grid 坐标必须是整数（client 会把点击落点取整后传进来）。
    const gridX = Math.round(x);
    const gridZ = Math.round(z);

    if (!inBounds(gridX, gridZ, def.w, def.h)) {
        world.events.push({ type: "rejected", reason: "bounds" });
        return;
    }
    if (!isFree(world, gridX, gridZ, def.w, def.h)) {
        world.events.push({ type: "rejected", reason: "occupied" });
        return;
    }
    if (def.unlockStars > world.stars) {
        world.events.push({ type: "rejected", reason: "locked" });
        return;
    }
    if (world.coins < def.cost) {
        world.events.push({ type: "rejected", reason: "coins" });
        return;
    }

    world.coins -= def.cost;
    // 放下只是"开工"：phase=building，进度 0，盖完才算进评分与接待位。
    world.buildings.push({
        id: world.nextId,
        type,
        x: gridX,
        z: gridZ,
        w: def.w,
        h: def.h,
        phase: "building",
        progress: 0,
    });
    world.nextId += 1;

    world.events.push({ type: "placed", x: gridX, z: gridZ });
}

/** 拆除：按造价的一半退款，重算经营指标。找不到建筑时静默返回（可能是网络重复投递）。 */
function demolish(world: World, id: number): void {
    const index = world.buildings.findIndex((b) => b.id === id);
    if (index < 0) return;

    const building = world.buildings[index];
    const def = BUILDINGS.find((item) => item.id === building.type);
    if (def) world.coins += def.cost * REFUND_RATIO;

    world.buildings.splice(index, 1);
    recomputeStats(world);

    world.events.push({ type: "demolished", x: building.x, z: building.z });
}

/** 某格上的建筑（供 client 做点击命中；进内核是为了让"点到了什么"有一份唯一实现）。 */
export function buildingAtCell(world: World, x: number, z: number): Building | undefined {
    return buildingAt(world, x, z);
}
