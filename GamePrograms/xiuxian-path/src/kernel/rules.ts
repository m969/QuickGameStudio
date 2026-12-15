/**
 * kernel · 规则推进
 *
 * 定位：五层架构里唯一"世界会变化"的地方。入口分工：
 *   applyIntent  外部意图（唯一的写入口）
 *   step         按固定步长推进一帧：修炼、走位、自动出手、敌人反击、拾取、刷怪、死亡
 *   drainEvents  取走本帧产出的一次性事件
 *   snapshot     给表现层的浅视图
 *   hashState    逐 tick 摘要，用于复现对拍
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three / DOM / Math.random / Date / async。
 * 时间只能由调用方通过 step(world, dt) 传入；随机只能走 world.rng。
 */
import {
    DEATH,
    DROP,
    ENEMIES,
    ENEMY,
    MEDITATE,
    PLAYER,
    REALMS,
    itemDef,
    type EquipSlot,
} from "./config.ts";
import { addItem, equipFromSlot, takeFromSlot, unequipToBag } from "./items.ts";
import { applyEventToQuests, questDef, questStatus, refreshRealmQuests } from "./quests.ts";
import { grantRewards } from "./rewards.ts";
import { damageAgainst, recomputeStats } from "./stats.ts";
import {
    addLog,
    clampToMap,
    respawn,
    spawnEnemy,
    type DropState,
    type EnemyState,
    type GameEvent,
    type ItemStack,
    type LogEntry,
    type PlayerState,
    type QuestState,
    type World,
} from "./world.ts";
import { rngNext } from "./rng.ts";

/** 敌人定义索引：本文件多处按 id 取值，建一次省得反复 find。 */
const ENEMIES_BY_ID = new Map(ENEMIES.map((def) => [def.id, def]));

/** 从定义里取一个数值字段，缺失时给安全兜底。 */
function enemyNumber(defId: string, key: "def" | "cultivation" | "aggroRange" | "attackRange" | "speed" | "atk" | "attackInterval"): number {
    return ENEMIES_BY_ID.get(defId)?.[key] ?? 0;
}

/** 敌人显示名。 */
function enemyName(defId: string): string {
    return ENEMIES_BY_ID.get(defId)?.name ?? defId;
}

/** 外部意图。必须是可 JSON 序列化的普通对象，且带 type 字段。 */
export type Intent =
    | { type: "steer"; x: number; z: number }
    | { type: "meditate"; on: boolean }
    | { type: "useSlot"; index: number }
    | { type: "unequip"; slot: EquipSlot }
    | { type: "claimQuest"; id: string }
    | { type: "breakthrough" }
    /** 调试抽屉专用（只在 dev 构建里被调用，内核本身不做环境判断）。 */
    | { type: "debugCultivation"; amount: number }
    | { type: "debugItem"; itemId: string; count: number }
    | { type: "debugRealm"; realmIndex: number }
    | { type: "debugClearEnemies" };

/**
 * 应用一条意图。这是**唯一**允许从外部改世界的入口。
 * 所有"能不能做"的判断都在这里，界面只负责禁用按钮。
 */
export function applyIntent(world: World, intent: Intent): void {
    switch (intent.type) {
        case "steer":
            // 方向向量由输入层归一化；这里再裁一次，防止外部传入超长向量。
            world.input.steerX = clampUnit(intent.x);
            world.input.steerZ = clampUnit(intent.z);
            return;

        case "meditate":
            // 打坐与走位互斥：坐下就清掉方向输入，站起来才恢复操作。
            world.player.meditating = intent.on;
            if (intent.on) {
                world.input.steerX = 0;
                world.input.steerZ = 0;
                addLog(world, "盘膝而坐，吐纳灵气。");
            }
            return;

        case "useSlot":
            useSlot(world, intent.index);
            return;

        case "unequip": {
            const stack = world.equip[intent.slot];
            if (!stack) return;
            if (!unequipToBag(world, intent.slot)) {
                addLog(world, "背包已满，装不下卸下的法宝。");
                return;
            }
            recomputeStats(world);
            world.saveDirty = true;
            addLog(world, `卸下 ${itemDef(stack.itemId)?.name ?? stack.itemId}。`);
            return;
        }

        case "claimQuest":
            claimQuest(world, intent.id);
            return;

        case "breakthrough":
            breakthrough(world);
            return;

        case "debugCultivation":
            world.player.cultivation += intent.amount;
            world.saveDirty = true;
            addLog(world, `[调试] 修为 +${intent.amount}`);
            return;

        case "debugItem": {
            const placed = addItem(world, intent.itemId, intent.count);
            world.saveDirty = true;
            addLog(world, `[调试] 获得 ${itemDef(intent.itemId)?.name ?? intent.itemId} ×${placed}`);
            return;
        }

        case "debugRealm":
            world.player.realmIndex = Math.max(0, Math.min(intent.realmIndex, REALMS.length - 1));
            recomputeStats(world);
            world.player.hp = world.stats.maxHp;
            refreshRealmQuests(world);
            world.saveDirty = true;
            addLog(world, `[调试] 境界 → ${REALMS[world.player.realmIndex].name}`);
            return;

        case "debugClearEnemies":
            world.enemies.length = 0;
            addLog(world, "[调试] 清空场上邪祟。");
            return;
    }
}

/** 用一个格子：丹药吃掉，装备穿上，材料没反应。 */
function useSlot(world: World, index: number): void {
    const stack = world.inventory[index];
    if (!stack) return;

    const def = itemDef(stack.itemId);
    if (!def) return;

    if (def.kind === "equip") {
        const result = equipFromSlot(world, index);
        if (!result.ok) return;
        // 换装必须重算：这是"属性是派生量"这条铁律唯一的执行点。
        recomputeStats(world);
        world.saveDirty = true;
        addLog(world, `换上 ${result.name}。`);
        return;
    }

    if (def.kind === "consume" && def.effect) {
        const { heal = 0, cultivation = 0 } = def.effect;

        // 血满且不能涨修为的丹药没有意义，直接拒绝，避免浪费。
        const hpFull = world.player.hp >= world.stats.maxHp;
        if (heal > 0 && cultivation === 0 && hpFull) {
            addLog(world, "气血充盈，无需服药。");
            return;
        }

        if (heal > 0) world.player.hp = Math.min(world.stats.maxHp, world.player.hp + heal);
        if (cultivation > 0) world.player.cultivation += cultivation;

        takeFromSlot(world, index, 1);
        world.saveDirty = true;
        addLog(world, `服下 ${def.name}${heal > 0 ? `，气血 +${heal}` : ""}${cultivation > 0 ? `，修为 +${cultivation}` : ""}。`);
        return;
    }

    addLog(world, `${def.name} 是材料，留待后用。`);
}

/** 领取任务奖励：达成 + 未领取才发，发完标记 claimed。 */
function claimQuest(world: World, id: string): void {
    const quest = questDef(id);
    if (!quest) return;

    if (questStatus(world, quest) !== "ready") {
        addLog(world, "此处还未到兑现的时候。");
        return;
    }

    const result = grantRewards(world, quest.reward, `完成「${quest.title}」`);
    if (result.lost.length > 0) {
        // 背包满导致奖励缺口：这次不标记完成，玩家腾出位置可以再来领。
        addLog(world, "背包已满，腾出空位再来领取。");
        return;
    }

    const state = world.quests[quest.id];
    state.claimed = true;
    world.saveDirty = true;
}

/**
 * 突破：修为够了才成。
 * 突破后按新境界重算属性（气血上限涨了多少就补多少），并刷新境界类任务。
 */
function breakthrough(world: World): void {
    const realm = REALMS[world.player.realmIndex];
    const next = REALMS[world.player.realmIndex + 1];
    if (!next) {
        addLog(world, "已至化神，此界再无可破之境。");
        return;
    }

    if (world.player.cultivation < realm.need) {
        addLog(world, `修为不足，尚缺 ${Math.ceil(realm.need - world.player.cultivation)} 点。`);
        return;
    }

    world.player.cultivation -= realm.need;
    world.player.realmIndex += 1;
    recomputeStats(world);
    world.player.hp = world.stats.maxHp;
    world.player.meditating = false;
    refreshRealmQuests(world);
    world.saveDirty = true;

    world.events.push({ type: "realmUp", realmIndex: world.player.realmIndex });
    addLog(world, `灵台一清，突破至 ${next.name} 境！`);
}

/**
 * 推进一个固定步。
 * 顺序有意为之：修炼 → 走位 → 玩家出手 → 敌人反击 → 拾取 → 刷怪 → 死亡结算。
 * 玩家先手，保证"这一刀砍死了就不吃它的反击"。
 */
export function step(world: World, dt: number): void {
    world.time += dt;
    world.ticks += 1;

    tickTimers(world, dt);
    tickCultivation(world, dt);
    tickPlayerMovement(world, dt);
    tickPlayerAttack(world);
    tickEnemies(world, dt);
    tickDrops(world);
    tickSpawn(world);
    tickDeath(world);
}

/** 各类冷却倒计时。 */
function tickTimers(world: World, dt: number): void {
    world.playerAttackCd = Math.max(0, world.playerAttackCd - dt);
    world.spawnCd = Math.max(0, world.spawnCd - dt);
    world.bagFullCd = Math.max(0, world.bagFullCd - dt);
}

/**
 * 修炼：打坐按满速率，走动/站立按 idleRate 折算。
 * 双轨设计的体现——打坐涨修为但挨打会打断，打怪涨修为但要冒风险。
 */
function tickCultivation(world: World, dt: number): void {
    const rate = world.stats.cultSpeed * (world.player.meditating ? MEDITATE.rate : MEDITATE.idleRate);
    world.player.cultivation += rate * dt;

    // 打坐时缓慢回血（吐纳疗伤），让"坐下"有独立的战术价值。
    if (world.player.meditating && world.player.hp < world.stats.maxHp) {
        world.player.hp = Math.min(world.stats.maxHp, world.player.hp + world.stats.maxHp * 0.02 * dt);
    }

    // 修为涨到可以突破时提示一次（用取整后的阈值判断，避免每帧刷屏）。
    const realm = REALMS[world.player.realmIndex];
    const before = world.player.cultivation - rate * dt;
    if (Number.isFinite(realm.need) && before < realm.need && world.player.cultivation >= realm.need) {
        addLog(world, "修为已满，可择时突破。");
    }
}

/** 走位：打坐时不动。朝向只用于表现。 */
function tickPlayerMovement(world: World, dt: number): void {
    const { steerX, steerZ } = world.input;
    if (world.player.meditating) return;
    if (steerX === 0 && steerZ === 0) return;

    const player = world.player;
    player.x += steerX * PLAYER.speed * dt;
    player.z += steerZ * PLAYER.speed * dt;
    player.heading = Math.atan2(steerZ, steerX);

    const clamped = clampToMap(player.x, player.z, PLAYER.radius);
    player.x = clamped.x;
    player.z = clamped.z;
}

/** 玩家自动出手：打最近的、且在射程内的那只。 */
function tickPlayerAttack(world: World): void {
    if (world.player.meditating || world.playerAttackCd > 0) return;

    const target = nearestEnemy(world, PLAYER.attackRange);
    if (!target) return;

    const crit = rngNext(world.rng) < 0.15;
    const damage = damageAgainst(world.stats.atk, enemyNumber(target.defId, "def"), crit);

    target.hp -= damage;
    target.hurt = 0.16;
    world.playerAttackCd = PLAYER.attackInterval;
    world.player.heading = Math.atan2(target.z - world.player.z, target.x - world.player.x);

    world.events.push({ type: "hit", x: target.x, z: target.z, amount: damage, target: "enemy", crit });

    if (target.hp <= 0) killEnemy(world, target);
}

/** 击杀：给修为、掉落、发事件（事件同时驱动任务）。 */
function killEnemy(world: World, enemy: EnemyState): void {
    world.enemies = world.enemies.filter((item) => item.id !== enemy.id);
    world.player.cultivation += enemyNumber(enemy.defId, "cultivation");

    const name = enemyName(enemy.defId);
    addLog(world, `斩落 ${name}，修为 +${enemyNumber(enemy.defId, "cultivation")}。`);

    const drops = rollDrops(world, enemy);
    for (const drop of drops) world.drops.push(drop);

    const event: GameEvent = { type: "kill", x: enemy.x, z: enemy.z, enemyId: enemy.defId };
    world.events.push(event);
    // 任务推进只在这里发生：任务不订阅渲染，只消费内核事件。
    applyEventToQuests(world, event);
    world.saveDirty = true;
}

/** 敌人反击：进入仇恨范围就追，进入攻击范围且冷却好了就打。 */
function tickEnemies(world: World, dt: number): void {
    for (const enemy of world.enemies) {
        enemy.hurt = Math.max(0, enemy.hurt - dt);
        enemy.attackCd = Math.max(0, enemy.attackCd - dt);

        const dx = world.player.x - enemy.x;
        const dz = world.player.z - enemy.z;
        const distance = Math.hypot(dx, dz);
        const aggro = enemyNumber(enemy.defId, "aggroRange");

        if (distance > aggro) continue;

        const attackRange = enemyNumber(enemy.defId, "attackRange");
        if (distance > attackRange) {
            // 追击：按单位向量推进，速度来自定义表。
            const speed = enemyNumber(enemy.defId, "speed");
            const step = Math.min(speed * dt, distance - attackRange + 0.01);
            enemy.x += (dx / (distance || 1)) * step;
            enemy.z += (dz / (distance || 1)) * step;
            continue;
        }

        if (enemy.attackCd > 0) continue;

        const damage = damageAgainst(enemyNumber(enemy.defId, "atk"), world.stats.def, false);
        world.player.hp -= damage;
        enemy.attackCd = enemyNumber(enemy.defId, "attackInterval");
        // 挨打即打断打坐：AFK 不是免伤手段。
        world.player.meditating = false;
        world.events.push({ type: "hit", x: world.player.x, z: world.player.z, amount: damage, target: "player", crit: false });
    }
}

/** 拾取：靠近就自动捡；背包满则留在地上，并给一条限频提示。 */
function tickDrops(world: World): void {
    for (const drop of [...world.drops]) {
        const distance = Math.hypot(world.player.x - drop.x, world.player.z - drop.z);
        if (distance > DROP.pickupRange) continue;
        if (world.player.meditating) continue;

        const placed = addItem(world, drop.itemId, drop.count);
        if (placed <= 0) {
            if (world.bagFullCd <= 0) {
                world.bagFullCd = 3;
                world.events.push({ type: "bagFull", x: drop.x, z: drop.z });
                addLog(world, "背包已满，地上的东西捡不得了。");
            }
            continue;
        }

        drop.count -= placed;
        world.events.push({ type: "pickup", x: drop.x, z: drop.z, itemId: drop.itemId, count: placed });
        world.saveDirty = true;

        if (drop.count <= 0) world.drops = world.drops.filter((item) => item.id !== drop.id);
    }
}

/** 刷怪：到点补一只，数量上限由 config 控制。 */
function tickSpawn(world: World): void {
    if (world.spawnCd > 0 || world.enemies.length >= ENEMY.max) return;

    // 境界越高，魔修出现比例越高（炼气只出游魂）。
    const realm = world.player.realmIndex;
    const demonChance = Math.min(0.15 + realm * 0.12, 0.6);
    const defId = rngNext(world.rng) < demonChance ? "demon" : "ghost";

    if (spawnEnemy(world, defId)) {
        world.spawnCd = ENEMY.spawnInterval * (1 + rngNext(world.rng) * 0.6);
    }
}

/** 死亡结算：损失部分修为，在出生点满血复活。 */
function tickDeath(world: World): void {
    if (world.player.hp > 0) return;

    const lost = Math.floor(world.player.cultivation * DEATH.cultivationLoss);
    world.player.cultivation = Math.max(0, world.player.cultivation - lost);

    world.events.push({ type: "death", x: world.player.x, z: world.player.z });
    addLog(world, `身死道消，修为损失 ${lost}。`);

    respawn(world);
    world.saveDirty = true;
}

/** 取最近的、在射程内的敌人。 */
function nearestEnemy(world: World, range: number): EnemyState | null {
    let best: EnemyState | null = null;
    let bestDistance = range;

    for (const enemy of world.enemies) {
        const distance = Math.hypot(world.player.x - enemy.x, world.player.z - enemy.z);
        if (distance <= bestDistance) {
            bestDistance = distance;
            best = enemy;
        }
    }
    return best;
}

/** 掉落判定：逐条按概率掷 rng，中了就生成一个掉落物。 */
function rollDrops(world: World, enemy: EnemyState): DropState[] {
    const drops: DropState[] = [];
    const def = ENEMIES_BY_ID.get(enemy.defId);
    if (!def) return drops;

    for (const entry of def.drops) {
        if (rngNext(world.rng) >= entry.chance) continue;

        // 掉落物撒在尸体周围一小圈，避免叠成一个点看不见。
        const angle = rngNext(world.rng) * Math.PI * 2;
        const radius = rngNext(world.rng) * 0.6;
        const point = clampToMap(
            enemy.x + Math.cos(angle) * radius,
            enemy.z + Math.sin(angle) * radius,
            DROP.radius
        );
        drops.push({ id: world.nextId++, itemId: entry.itemId, count: entry.count, x: point.x, z: point.z });
    }
    return drops;
}

function clampUnit(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.max(-1, Math.min(1, value));
}

/** 取走本帧产出的一次性事件（present 消费后即清空）。 */
export function drainEvents(world: World): GameEvent[] {
    if (world.events.length === 0) return [];
    const events = world.events;
    world.events = [];
    return events;
}

/** 交给表现层的浅视图：拷贝会被 present 读取的部分，避免 present 持有可变引用。 */
export interface Snapshot {
    time: number;
    ticks: number;
    player: PlayerState;
    stats: World["stats"];
    equip: Record<EquipSlot, ItemStack | null>;
    inventory: Array<ItemStack | null>;
    enemies: EnemyState[];
    drops: DropState[];
    quests: Record<string, QuestState>;
    log: LogEntry[];
    bagFull: boolean;
}

export function snapshot(world: World): Snapshot {
    return {
        time: world.time,
        ticks: world.ticks,
        player: { ...world.player },
        stats: { ...world.stats },
        equip: {
            weapon: world.equip.weapon ? { ...world.equip.weapon } : null,
            armor: world.equip.armor ? { ...world.equip.armor } : null,
            talisman: world.equip.talisman ? { ...world.equip.talisman } : null,
        },
        inventory: world.inventory.map((slot) => (slot ? { ...slot } : null)),
        enemies: world.enemies.map((enemy) => ({ ...enemy })),
        drops: world.drops.map((drop) => ({ ...drop })),
        quests: Object.fromEntries(Object.entries(world.quests).map(([id, state]) => [id, { ...state }])),
        log: world.log.slice(-8),
        bagFull: world.inventory.every((slot) => slot !== null),
    };
}

/** 逐 tick 摘要：相同意图流 + 相同种子应当得到相同摘要。 */
export function hashState(world: World): string {
    const text = JSON.stringify({
        t: world.ticks,
        p: [world.player.x.toFixed(3), world.player.z.toFixed(3), Math.round(world.player.hp)],
        c: Math.round(world.player.cultivation),
        r: world.player.realmIndex,
        e: world.enemies.length,
        q: world.quests,
    });

    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}
