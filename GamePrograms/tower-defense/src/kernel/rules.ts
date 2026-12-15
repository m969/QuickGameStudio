/**
 * kernel · 规则推进
 *
 * 定位：五层架构里唯一"世界会变化"的地方。入口分工：
 *   applyIntent  外部意图写入世界（唯一写入口：建造 / 升级 / 拆除 / 重开）
 *   step         按固定步长推进一帧规则
 *   drainEvents  取走本帧产出的一次性事件
 *   snapshot     给表现层/网络的浅视图
 *   hashState    逐 tick 摘要，用于复现对拍
 *
 * 本款是波次防守：出怪 → 冰环减速 → 塔攻击 → 敌人移动 → 漏怪扣命 → 波次结算。
 * 胜负：生命归零即败；八波清空即胜。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three / DOM / Math.random / Date / async。
 * 时间只能由调用方通过 step(world, dt) 传入。
 */
import {
    GRID_SIZE,
    LEVEL_COOLDOWN_MUL,
    LEVEL_DAMAGE_MUL,
    LEVEL_RANGE_BONUS,
    MAX_TOWER_LEVEL,
    PREP_SECONDS,
    REFUND_RATIO,
    WAVE_CLEAR_BONUS,
    WAVE_HP_SCALE,
    FROST_SLOW_PER_LEVEL,
    WAVES,
    enemyDef,
    towerDef,
    upgradeCost,
    type EnemyId,
    type TowerDef,
    type TowerId,
} from "./config.ts";
import {
    buildWaveSchedule,
    cellCenter,
    headingAtDistance,
    isPathCell,
    PATH_LENGTH,
    pointAtDistance,
    resetWorld,
    towerAt,
    type Enemy,
    type GameEvent,
    type Phase,
    type Tower,
    type Vec2,
    type World,
} from "./world.ts";

/** 外部意图。必须是可 JSON 序列化的普通对象，且带 type 字段。 */
export type Intent =
    | { type: "build"; tower: TowerId; x: number; z: number }
    | { type: "upgrade"; id: number }
    | { type: "sell"; id: number }
    | { type: "restart" };

/** 敌人浅视图：坐标由 dist 派生，血量给比例，减速是展示标记。 */
export interface EnemySnap {
    id: number;
    type: EnemyId;
    x: number;
    z: number;
    /** 行进方向（弧度，渲染朝向用）。 */
    heading: number;
    /** hp / maxHp，0..1。 */
    hpRatio: number;
    /** 是否正被冰塔减速（渲染据此染色）。 */
    slowed: boolean;
}

/** 交给表现层/网络的浅视图：静态配置不重复携带，只带每帧会变的字段。 */
export interface Snapshot {
    time: number;
    phase: Phase;
    /** 当前波次序号（0 基）；表现层显示为 waveIndex + 1。 */
    waveIndex: number;
    /** 总波次数量。 */
    totalWaves: number;
    /** 准备倒计时（秒）；wave 期恒为 0。 */
    prepLeft: number;
    gold: number;
    lives: number;
    towers: Tower[];
    enemies: EnemySnap[];
}

/**
 * 应用一条意图。
 * 建造与升级都在这里做校验并扣钱，client 与 server 都不能直接改 world 字段。
 */
export function applyIntent(world: World, intent: Intent): void {
    switch (intent.type) {
        case "build":
            build(world, intent.tower, intent.x, intent.z);
            return;
        case "upgrade":
            upgrade(world, intent.id);
            return;
        case "sell":
            sell(world, intent.id);
            return;
        case "restart":
            resetWorld(world);
            world.events.push({ type: "restart" });
            return;
    }
}

/**
 * 推进一个固定步长。
 * 顺序固定：计时 → 波次推进（prep 倒计时 / 出怪）→ 冰环减速重算 → 塔攻击（伤害即结算）
 *           → 死亡结算 → 敌人移动 → 漏怪扣命 → 波次结束 / 胜负判定。
 * 改顺序会影响判定边界，谨慎。
 */
export function step(world: World, dt: number): void {
    if (world.phase === "won" || world.phase === "lost") {
        // 已结算：只记 tick，世界不再变化（重开走 restart 意图）。
        world.ticks += 1;
        return;
    }

    world.ticks += 1;
    world.time += dt;

    advanceWave(world, dt);
    applyAuras(world);
    attack(world, dt);
    resolveDeaths(world);
    moveEnemies(world, dt);

    // 移动后可能已因漏怪触发"败"；只有还在 wave 期才做波次结束判定。
    if (world.phase === "wave" && world.spawnCursor >= world.schedule.length && world.enemies.length === 0) {
        endWave(world);
    }
}

/** 取走本帧事件并清空；调用方（client 做特效 / server 广播）负责转发。 */
export function drainEvents(world: World): GameEvent[] {
    if (world.events.length === 0) return [];
    const events = world.events;
    world.events = [];
    return events;
}

/** 浅视图：拷贝塔与敌人数组及其中对象，避免调用方持有 world 内部引用。 */
export function snapshot(world: World): Snapshot {
    return {
        time: world.time,
        phase: world.phase,
        waveIndex: world.waveIndex,
        totalWaves: WAVES.length,
        prepLeft: Math.max(0, world.prepLeft),
        gold: world.gold,
        lives: world.lives,
        towers: world.towers.map((t) => ({ ...t })),
        enemies: world.enemies.map((enemy) => {
            const point = pointAtDistance(enemy.dist);
            return {
                id: enemy.id,
                type: enemy.type,
                x: point.x,
                z: point.z,
                heading: headingAtDistance(enemy.dist),
                hpRatio: enemy.hp / enemy.maxHp,
                slowed: enemy.slow < 1,
            };
        }),
    };
}

/**
 * 状态摘要（FNV-1a 32 位）。
 * 刻意排除 events（一次性，消费时机不同）与 schedule（由波次序号派生，冗余）；
 * 浮点量统一取 1e-3，避免最后一位抖动。
 */
export function hashState(world: World): string {
    const text = JSON.stringify({
        seed: world.seed,
        rng: world.rng.state,
        time: Math.round(world.time * 1e6),
        phase: world.phase,
        waveIndex: world.waveIndex,
        prepLeft: Math.round(world.prepLeft * 1e3),
        waveTime: Math.round(world.waveTime * 1e3),
        spawnCursor: world.spawnCursor,
        gold: Math.round(world.gold * 1e3),
        lives: world.lives,
        enemies: world.enemies.map((enemy) => ({
            id: enemy.id,
            type: enemy.type,
            hp: Math.round(enemy.hp * 1e3),
            dist: Math.round(enemy.dist * 1e3),
            slow: Math.round(enemy.slow * 1e3),
        })),
        towers: world.towers.map((tower) => ({
            id: tower.id,
            type: tower.type,
            x: tower.x,
            z: tower.z,
            level: tower.level,
            invested: Math.round(tower.invested * 1e3),
            cooldown: Math.round(tower.cooldown * 1e3),
        })),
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
 * 波次推进：prep 期倒计时，归零开波（展开出怪表）；wave 期按表出怪。
 * 出怪是"到点就出"，不做随机偏移——同种子同意图流必然复现同一局。
 */
function advanceWave(world: World, dt: number): void {
    if (world.phase === "prep") {
        world.prepLeft -= dt;
        if (world.prepLeft > 0) return;

        world.prepLeft = 0;
        startWave(world);
        return;
    }

    // wave 期：把出怪时刻已到点的敌人全部放出来。
    world.waveTime += dt;
    while (world.spawnCursor < world.schedule.length && world.schedule[world.spawnCursor].at <= world.waveTime) {
        spawnEnemy(world, world.schedule[world.spawnCursor].type);
        world.spawnCursor += 1;
    }
}

/** 开波：置 phase、重置波次计时、展开出怪表，产出 waveStart 事件。 */
function startWave(world: World): void {
    world.phase = "wave";
    world.waveTime = 0;
    world.schedule = buildWaveSchedule(world.waveIndex);
    world.spawnCursor = 0;
    world.events.push({ type: "waveStart", wave: world.waveIndex + 1 });
}

/** 出一只敌人：血量按波次增幅（后面的波次同种怪更肉）。 */
function spawnEnemy(world: World, type: EnemyId): void {
    const def = enemyDef(type);
    if (!def) throw new Error(`未知敌人类型：${type}`);

    const hp = Math.round(def.hp * (1 + WAVE_HP_SCALE * world.waveIndex));
    world.enemies.push({ id: world.nextId, type, hp, maxHp: hp, dist: 0, slow: 1 });
    world.nextId += 1;
}

/**
 * 冰环光环：每帧重算每只敌人的减速倍率——
 * 取覆盖它的冰塔里**最强**的减速（取最小值）。叠乘会过狠，取最强更可控。
 * 没被任何冰塔覆盖的敌人 slow = 1。
 */
function applyAuras(world: World): void {
    const frosts: { tower: Tower; def: TowerDef }[] = [];
    for (const tower of world.towers) {
        const def = towerDef(tower.type);
        // 塔类型由 build 校验后才入 world，取不到定义属于配置与代码脱节，直接炸出来。
        if (def === undefined) throw new Error(`未知塔类型：${tower.type}`);
        if (def.slowFactor < 1) frosts.push({ tower, def });
    }
    if (frosts.length === 0) {
        for (const enemy of world.enemies) enemy.slow = 1;
        return;
    }

    for (const enemy of world.enemies) {
        const point = pointAtDistance(enemy.dist);
        let slow = 1;
        for (const { tower, def } of frosts) {
            const center = cellCenter(tower.x, tower.z);
            if (Math.hypot(point.x - center.x, point.z - center.z) <= towerRange(def, tower.level)) {
                slow = Math.min(slow, frostSlow(def, tower.level));
            }
        }
        enemy.slow = slow;
    }
}

/** 升级后的射程（加法：基础 + 0.2 × (等级-1)）。 */
function towerRange(def: TowerDef, level: number): number {
    return def.range + LEVEL_RANGE_BONUS * (level - 1);
}

/** 升级后的伤害（乘法：基础 × 1.6^(等级-1)）。 */
function towerDamage(def: TowerDef, level: number): number {
    return def.damage * Math.pow(LEVEL_DAMAGE_MUL, level - 1);
}

/** 升级后的冷却（乘法：基础 × 0.85^(等级-1)）。 */
function towerCooldown(def: TowerDef, level: number): number {
    return def.cooldown * Math.pow(LEVEL_COOLDOWN_MUL, level - 1);
}

/** 升级后的冰塔减速系数（每级再减 0.1，下限 0.1 防止"完全停住"破坏节奏）。 */
function frostSlow(def: TowerDef, level: number): number {
    return Math.max(def.slowFactor - FROST_SLOW_PER_LEVEL * (level - 1), 0.1);
}

/**
 * 塔攻击：冷却 ≤0 的攻击塔对射程内敌人开火。
 * 选目标规则（经典 TD）：射程内取**沿路径最远**的敌人——
 * 否则怪都挤在入口，塔只会啃队伍尾巴，漏怪反而更早发生。
 * 炮塔溅射：目标周围 splash 半径内的敌人一并受伤。
 * 命中产出 shot 事件（表现层画曳光）；伤害即结算，死亡统一由 resolveDeaths 处理。
 */
function attack(world: World, dt: number): void {
    for (const tower of world.towers) {
        const def = towerDef(tower.type);
        // 塔类型由 build 校验后才入 world，取不到定义属于配置与代码脱节，直接炸出来。
        if (def === undefined) throw new Error(`未知塔类型：${tower.type}`);
        if (def.damage <= 0) continue; // 冰塔不攻击，只减速。

        // 冷却每帧倒数；≤0 即可开火。
        tower.cooldown -= dt;
        if (tower.cooldown > 0) continue;

        const range = towerRange(def, tower.level);
        const center = cellCenter(tower.x, tower.z);

        // 射程内取沿路径最远的敌人（离核心最近 = 威胁最大）。
        let target: Enemy | null = null;
        let targetPoint: Vec2 | null = null;
        for (const enemy of world.enemies) {
            const point = pointAtDistance(enemy.dist);
            if (Math.hypot(point.x - center.x, point.z - center.z) > range) continue;
            if (target === null || enemy.dist > target.dist) {
                target = enemy;
                targetPoint = point;
            }
        }
        if (target === null || targetPoint === null) {
            // 无目标：冷却停在 ≤0，敌人一进来立刻开火（不"空射浪费冷却"）。
            continue;
        }

        // 开火：目标受伤；炮塔溅射目标周围范围内的所有敌人。
        const damage = towerDamage(def, tower.level);
        for (const enemy of world.enemies) {
            const point = pointAtDistance(enemy.dist);
            const inSplash = def.splash > 0 && Math.hypot(point.x - targetPoint.x, point.z - targetPoint.z) <= def.splash;
            if (enemy === target || inSplash) enemy.hp -= damage;
        }

        tower.cooldown = towerCooldown(def, tower.level);
        world.events.push({
            type: "shot",
            towerId: tower.type,
            x: center.x,
            z: center.z,
            tx: targetPoint.x,
            tz: targetPoint.z,
        });
    }
}

/**
 * 死亡结算：hp ≤ 0 的敌人一趟移除，发击杀奖励金币与 kill 事件
 * （表现层据此画火花与金币提示）。倒序遍历，splice 不会跳元素。
 */
function resolveDeaths(world: World): void {
    for (let i = world.enemies.length - 1; i >= 0; i -= 1) {
        const enemy = world.enemies[i];
        if (enemy.hp > 0) continue;

        const def = enemyDef(enemy.type);
        const bounty = def ? def.bounty : 0;
        const point = pointAtDistance(enemy.dist);

        world.gold += bounty;
        world.enemies.splice(i, 1);
        world.events.push({ type: "kill", x: point.x, z: point.z, gold: bounty, enemy: enemy.type });
    }
}

/**
 * 敌人移动：dist += 速度 × 减速倍率 × dt。
 * dist ≥ PATH_LENGTH 即漏进核心：按 leak 值扣生命，产出 leak 事件。
 * 生命归零即败——在这里结算"lost"，本帧不再走后续波次逻辑。
 */
function moveEnemies(world: World, dt: number): void {
    for (let i = world.enemies.length - 1; i >= 0; i -= 1) {
        const enemy = world.enemies[i];
        const def = enemyDef(enemy.type);
        if (!def) continue;

        enemy.dist += def.speed * enemy.slow * dt;
        if (enemy.dist < PATH_LENGTH) continue;

        // 漏进核心：扣生命、移除敌人、产出事件。
        const point = pointAtDistance(PATH_LENGTH);
        world.lives -= def.leak;
        world.enemies.splice(i, 1);
        world.events.push({ type: "leak", x: point.x, z: point.z });

        if (world.lives <= 0) {
            world.lives = 0;
            world.phase = "lost";
            world.events.push({ type: "end", won: false });
            return;
        }
    }
}

/**
 * 波次结算：出怪表出完且路径上无敌人 → 波次清空。
 * 发奖励金币；若是最后一波则胜，否则进入下一波准备期。
 */
function endWave(world: World): void {
    world.gold += WAVE_CLEAR_BONUS;
    world.events.push({ type: "waveCleared", wave: world.waveIndex + 1, bonus: WAVE_CLEAR_BONUS });

    if (world.waveIndex >= WAVES.length - 1) {
        world.phase = "won";
        world.events.push({ type: "end", won: true });
        return;
    }

    world.waveIndex += 1;
    world.phase = "prep";
    world.prepLeft = PREP_SECONDS;
}

/**
 * 建造：边界 → 路径 → 占用 → 金币，任何一步失败都产出一条 rejected 事件而不是静默忽略。
 * 格坐标必须是整数（client 会把点击落点取整后传进来）。
 */
function build(world: World, type: TowerId, x: number, z: number): void {
    const def = towerDef(type);
    if (!def) {
        world.events.push({ type: "rejected", reason: "unknown" });
        return;
    }

    const gx = Math.round(x);
    const gz = Math.round(z);

    if (gx < 0 || gz < 0 || gx >= GRID_SIZE || gz >= GRID_SIZE) {
        world.events.push({ type: "rejected", reason: "bounds" });
        return;
    }
    // 路径格不能建塔：怪要走这里，建了等于堵路。
    if (isPathCell(gx, gz)) {
        world.events.push({ type: "rejected", reason: "path" });
        return;
    }
    if (towerAt(world, gx, gz)) {
        world.events.push({ type: "rejected", reason: "occupied" });
        return;
    }
    if (world.gold < def.cost) {
        world.events.push({ type: "rejected", reason: "gold" });
        return;
    }

    world.gold -= def.cost;
    world.towers.push({ id: world.nextId, type, x: gx, z: gz, level: 1, invested: def.cost, cooldown: 0 });
    world.nextId += 1;
    world.events.push({ type: "built", towerId: type, x: gx, z: gz });
}

/** 升级：未满级且金币够则 +1 级；花费随等级涨。找不到塔时静默返回（网络重复投递）。 */
function upgrade(world: World, id: number): void {
    const tower = world.towers.find((t) => t.id === id);
    if (!tower) return;

    const def = towerDef(tower.type);
    if (!def) throw new Error(`未知塔类型：${tower.type}`);

    if (tower.level >= MAX_TOWER_LEVEL) {
        world.events.push({ type: "rejected", reason: "maxLevel" });
        return;
    }

    const cost = upgradeCost(def, tower.level);
    if (world.gold < cost) {
        world.events.push({ type: "rejected", reason: "gold" });
        return;
    }

    world.gold -= cost;
    tower.level += 1;
    tower.invested += cost;
    world.events.push({ type: "upgraded", id, level: tower.level });
}

/** 拆除：按累计投入的比例退款，移除塔。找不到塔时静默返回。 */
function sell(world: World, id: number): void {
    const index = world.towers.findIndex((t) => t.id === id);
    if (index < 0) return;

    const tower = world.towers[index];
    const refund = Math.round(tower.invested * REFUND_RATIO);
    world.gold += refund;
    world.towers.splice(index, 1);
    world.events.push({ type: "sold", id, refund });
}
