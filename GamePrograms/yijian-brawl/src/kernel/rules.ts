/**
 * kernel · 规则推进
 *
 * 定位：五层架构里唯一"世界会变化"的地方。
 *   applyIntent  外部意图（只作用于真人玩家）：移动 / 瞄准 / 开始蓄势 / 松开出招 / 重开
 *   step         固定步长：计时、冷却、重生、真人移动与蓄势、AI 剑修决策、斩击结算、掉落拾取
 *   drainEvents  取走本帧一次性事件
 *   snapshot     给表现层 / 网络的浅视图（所有玩家、宝箱、掉落）
 *   hashState    逐 tick 摘要
 *
 * 核心规则：
 *   - 长按蓄势：charge 0..CHARGE_MAX；蓄得越久，一剑斩的距离 / 扇形角度 / 伤害越高；
 *     蓄势时可移动（速度 × CHARGE_MOVE_FACTOR）选位；朝向决定扇形方向（鼠标瞄准点或移动朝向）。
 *   - 松开释放：对扇形范围内其他存活玩家与宝箱结算；护盾 > 0 时消耗 1 层挡下整次伤害。
 *   - 宝箱击碎掉落武器 / 道具，玩家走近自动拾取。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three / DOM / Math.random / Date / async。
 */
import {
    ARENA_RADIUS,
    ATTACK_COOLDOWN,
    ATTACK_MAX_DAMAGE,
    ATTACK_MAX_HALF_ANGLE,
    ATTACK_MAX_RANGE,
    ATTACK_MIN_DAMAGE,
    ATTACK_MIN_HALF_ANGLE,
    ATTACK_MIN_RANGE,
    CHARGE_MAX,
    CHARGE_MOVE_FACTOR,
    CHEST_RADIUS,
    CHEST_RESPAWN,
    CHEST_LOOT,
    DEFAULT_WEAPON_ID,
    HEAL_AMOUNT,
    MAX_SHIELD,
    MOVE_SPEED,
    PICKUP_RADIUS,
    PLAYER_MAX_HP,
    PLAYER_RADIUS,
    RESPAWN_DELAY,
    START_SHIELD,
    getWeaponDef,
    lootDisplay,
} from "./config.ts";
import { rngRange } from "./rng.ts";
import { clampToArena, resolveArenaPosition } from "./collision.ts";
import { resetWorld, type ChestState, type DropState, type GameEvent, type PlayerState, type Vec2, type World } from "./world.ts";
import type { Rng } from "./rng.ts";

/** 外部意图。必须是可 JSON 序列化的普通对象，且带 type 字段。 */
export type Intent =
    | { type: "steer"; x: number; z: number }
    | { type: "aim"; x: number; z: number }
    | { type: "aimClear" }
    | { type: "chargeStart" }
    | { type: "chargeEnd" }
    | { type: "restart" };

/** 玩家在快照里的视图（含蓄势指示器所需的范围 / 角度）。 */
export interface PlayerView {
    id: string;
    name: string;
    isBot: boolean;
    isHuman: boolean;
    x: number;
    z: number;
    heading: number;
    hp: number;
    maxHp: number;
    shield: number;
    weaponId: string;
    weaponName: string;
    weaponColor: string;
    alive: boolean;
    respawnIn: number;
    charging: boolean;
    chargeRatio: number;
    attackDir: number;
    attackRange: number;
    attackHalfAngle: number;
    kills: number;
    deaths: number;
}

/** 宝箱快照视图。 */
export interface ChestView {
    id: number;
    x: number;
    z: number;
    alive: boolean;
    respawnIn: number;
}

/** 掉落物快照视图。 */
export interface DropView {
    id: number;
    x: number;
    z: number;
    itemId: string;
    kind: "weapon" | "item";
    name: string;
    color: string;
}

/** 交给表现层 / 网络的浅视图。 */
export interface Snapshot {
    time: number;
    timeLeft: number;
    phase: "playing" | "over";
    humanId: string;
    players: PlayerView[];
    chests: ChestView[];
    drops: DropView[];
}

/** 把输入分量裁到 [-1, 1]。 */
function clampUnit(value: number): number {
    if (value > 1) return 1;
    if (value < -1) return -1;
    return value;
}

/** 角度差（归一到 [-π, π]）。 */
function angleDelta(a: number, b: number): number {
    let diff = a - b;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    return diff;
}

/** 由蓄势比例（0..1）算攻击距离（含武器加成）。 */
export function attackRangeFor(player: PlayerState, ratio: number): number {
    const weapon = getWeaponDef(player.weaponId);
    return ATTACK_MIN_RANGE + (ATTACK_MAX_RANGE - ATTACK_MIN_RANGE) * ratio + weapon.rangeBonus;
}

/** 由蓄势比例算扇形半角（弧度）。 */
export function attackHalfAngleFor(ratio: number): number {
    return ATTACK_MIN_HALF_ANGLE + (ATTACK_MAX_HALF_ANGLE - ATTACK_MIN_HALF_ANGLE) * ratio;
}

/** 由蓄势比例算基础伤害（含武器加成）。 */
function attackDamageFor(player: PlayerState, ratio: number): number {
    const weapon = getWeaponDef(player.weaponId);
    return Math.round(ATTACK_MIN_DAMAGE + (ATTACK_MAX_DAMAGE - ATTACK_MIN_DAMAGE) * ratio + weapon.damageBonus);
}

/** 取真人玩家（约定 players[0] 为 humanId 对应的真人，避免每帧 find）。 */
function humanPlayer(world: World): PlayerState {
    const player = world.players.find((entry) => entry.id === world.humanId);
    if (!player) throw new Error(`找不到真人玩家：${world.humanId}`);
    return player;
}

/**
 * 应用一条意图（只作用于真人玩家）。
 * 这是**唯一**允许从外部改世界的入口：client 直接调它（本地模式），server 收到 POST 后调它（联机模式）。
 */
export function applyIntent(world: World, intent: Intent): void {
    if (intent.type === "restart") {
        if (world.phase !== "over") return;
        resetWorld(world);
        world.events.push({ type: "restart" });
        return;
    }
    if (world.phase !== "playing") return;

    const human = humanPlayer(world);

    switch (intent.type) {
        case "steer":
            if (!Number.isFinite(intent.x) || !Number.isFinite(intent.z)) return;
            world.input.steerX = clampUnit(intent.x);
            world.input.steerZ = clampUnit(intent.z);
            return;
        case "aim":
            if (!Number.isFinite(intent.x) || !Number.isFinite(intent.z)) return;
            world.input.aim = { x: intent.x, z: intent.z };
            return;
        case "aimClear":
            world.input.aim = null;
            return;
        case "chargeStart":
            if (!human.alive || human.charging || human.attackCooldown > 0) return;
            human.charging = true;
            human.charge = 0;
            return;
        case "chargeEnd":
            if (!human.alive || !human.charging) return;
            releaseSlash(world, human);
            return;
    }
}

/** 推进一个固定步长。顺序固定：计时判定 → 冷却/重生 → 真人行动 → AI 行动 → 玩家分离 → 拾取/宝箱重生。 */
export function step(world: World, dt: number): void {
    if (world.phase !== "playing") return;

    world.ticks += 1;
    world.time += dt;
    world.timeLeft = Math.max(0, world.timeLeft - dt);
    if (world.timeLeft <= 0) {
        world.timeLeft = 0;
        world.phase = "over";
        for (const player of world.players) {
            player.charging = false;
            player.charge = 0;
        }
        return;
    }

    // 冷却、保护时间与重生计时
    for (const player of world.players) {
        player.attackCooldown = Math.max(0, player.attackCooldown - dt);
        player.guard = Math.max(0, player.guard - dt);
        if (!player.alive) {
            player.respawnIn = Math.max(0, player.respawnIn - dt);
            if (player.respawnIn <= 0) respawnPlayer(world, player);
        }
    }

    // 真人：蓄势进度 + 移动 + 朝向
    const human = humanPlayer(world);
    if (human.alive) {
        if (human.charging) {
            human.charge = Math.min(CHARGE_MAX, human.charge + dt);
        }

        const steerLength = Math.hypot(world.input.steerX, world.input.steerZ);
        let moved = false;
        if (steerLength > 0.01) {
            const ux = world.input.steerX / steerLength;
            const uz = world.input.steerZ / steerLength;
            const speed = MOVE_SPEED * (human.charging ? CHARGE_MOVE_FACTOR : 1);
            movePlayer(world, human, ux * speed * dt, uz * speed * dt);
            moved = true;
            human.heading = Math.atan2(ux, uz);
        }
        // 蓄势时指针瞄准点优先决定出招方向（可以站着微调 / 边走边瞄准）
        if (world.input.aim !== null) {
            human.heading = Math.atan2(world.input.aim.x - human.x, world.input.aim.z - human.z);
        } else if (!moved && !human.charging) {
            // 静止且未蓄势时保持原朝向
        }
    }

    // AI 剑修
    for (const player of world.players) {
        if (!player.isBot) continue;
        if (!player.alive) continue;
        updateBot(world, player, dt);
    }

    separatePlayers(world);
    updatePickups(world);

    // 宝箱重生
    for (const chest of world.chests) {
        if (chest.alive) continue;
        chest.respawnIn = Math.max(0, chest.respawnIn - dt);
        if (chest.respawnIn <= 0) {
            chest.alive = true;
            chest.respawnIn = 0;
        }
    }
}

/** 解析位置：古剑台边界 + 静态障碍物 + 存活宝箱碰撞。 */
function resolveWithChests(world: World, x: number, z: number): Vec2 {
    let point = resolveArenaPosition(x, z, PLAYER_RADIUS);

    for (const chest of world.chests) {
        if (!chest.alive) continue;
        const cdx = point.x - chest.x;
        const cdz = point.z - chest.z;
        const distance = Math.hypot(cdx, cdz);
        const minimum = CHEST_RADIUS + PLAYER_RADIUS;
        if (distance >= minimum) continue;
        const nx = distance > 1e-6 ? cdx / distance : 1;
        const nz = distance > 1e-6 ? cdz / distance : 0;
        point = { x: chest.x + nx * minimum, z: chest.z + nz * minimum };
    }

    return clampToArena(point.x, point.z, PLAYER_RADIUS);
}

/** 按位移移动：直行被障碍挡住时尝试沿切线滑动一步，避免顶在建筑 / 岩石上不动。 */
function movePlayer(world: World, player: PlayerState, dx: number, dz: number): void {
    const length = Math.hypot(dx, dz);
    if (length <= 1e-9) return;

    const startX = player.x;
    const startZ = player.z;
    let target = resolveWithChests(world, startX + dx, startZ + dz);
    const moved = Math.hypot(target.x - startX, target.z - startZ);

    if (moved < length * 0.35) {
        const tx = -dz / length;
        const tz = dx / length;
        const left = resolveWithChests(world, startX + tx * length, startZ + tz * length);
        const right = resolveWithChests(world, startX - tx * length, startZ - tz * length);
        const leftDist = Math.hypot(left.x - startX, left.z - startZ);
        const rightDist = Math.hypot(right.x - startX, right.z - startZ);
        target = leftDist >= rightDist ? left : right;
    }

    player.x = target.x;
    player.z = target.z;
}

/** 玩家之间的轻量分离：重叠时各推开一半，避免多个人站成同一点。 */
function separatePlayers(world: World): void {
    for (let i = 0; i < world.players.length; i += 1) {
        const a = world.players[i];
        if (!a.alive) continue;
        for (let j = i + 1; j < world.players.length; j += 1) {
            const b = world.players[j];
            if (!b.alive) continue;
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const distance = Math.hypot(dx, dz);
            const minimum = PLAYER_RADIUS * 1.9;
            if (distance >= minimum || distance < 1e-6) continue;
            const push = (minimum - distance) / 2;
            const nx = dx / distance;
            const nz = dz / distance;
            a.x -= nx * push;
            a.z -= nz * push;
            b.x += nx * push;
            b.z += nz * push;
            const pa = resolveArenaPosition(a.x, a.z, PLAYER_RADIUS);
            a.x = pa.x;
            a.z = pa.z;
            const pb = resolveArenaPosition(b.x, b.z, PLAYER_RADIUS);
            b.x = pb.x;
            b.z = pb.z;
        }
    }
}

/** 松开蓄势：释放一剑斩，对扇形范围内的其他玩家与宝箱结算。 */
function releaseSlash(world: World, player: PlayerState): void {
    const ratio = Math.min(1, player.charge / CHARGE_MAX);
    const range = attackRangeFor(player, ratio);
    const halfAngle = attackHalfAngleFor(ratio);
    const damage = attackDamageFor(player, ratio);
    const dir = player.heading;

    player.charging = false;
    player.charge = 0;
    player.attackCooldown = ATTACK_COOLDOWN;
    if (player.isBot) player.botTimer = rngRange(world.rng, 0.6, 1.4);

    world.events.push({
        type: "slash",
        playerId: player.id,
        x: player.x,
        z: player.z,
        dir,
        range,
        halfAngle,
        chargeRatio: ratio,
        isHuman: player.id === world.humanId,
    });

    // 命中其他玩家
    for (const target of world.players) {
        if (target.id === player.id || !target.alive) continue;
        const dx = target.x - player.x;
        const dz = target.z - player.z;
        const distance = Math.hypot(dx, dz);
        if (distance > range + PLAYER_RADIUS) continue;
        const angle = Math.atan2(dx, dz);
        const slack = Math.min(0.5, Math.atan2(PLAYER_RADIUS + 0.05, Math.max(distance, 0.4)));
        if (Math.abs(angleDelta(angle, dir)) > halfAngle + slack) continue;
        hitPlayer(world, player, target, damage);
    }

    // 命中宝箱（一刀可以同时劈碎多个）
    for (const chest of world.chests) {
        if (!chest.alive) continue;
        const dx = chest.x - player.x;
        const dz = chest.z - player.z;
        const distance = Math.hypot(dx, dz);
        if (distance > range + CHEST_RADIUS) continue;
        const angle = Math.atan2(dx, dz);
        const slack = Math.min(0.5, Math.atan2(CHEST_RADIUS + 0.05, Math.max(distance, 0.4)));
        if (Math.abs(angleDelta(angle, dir)) > halfAngle + slack) continue;
        breakChest(world, chest);
    }
}

/** 对一名玩家结算伤害：有护盾先扣护盾并完全格挡，否则扣血 + 击退 + 可能的击杀。 */
function hitPlayer(world: World, attacker: PlayerState, target: PlayerState, damage: number): void {
    // 开局 / 重生保护期：伤害同样按格挡提示，不消耗护盾
    if (target.guard > 0) {
        world.events.push({ type: "shieldBlock", attackerId: attacker.id, targetId: target.id, x: target.x, z: target.z });
        return;
    }

    if (target.shield > 0) {
        target.shield -= 1;
        world.events.push({ type: "shieldBlock", attackerId: attacker.id, targetId: target.id, x: target.x, z: target.z });
        return;
    }

    target.hp = Math.max(0, target.hp - damage);

    // 击退：沿攻击者到目标方向推开一段距离
    const dx = target.x - attacker.x;
    const dz = target.z - attacker.z;
    const distance = Math.hypot(dx, dz);
    if (distance > 1e-6) {
        const nx = dx / distance;
        const nz = dz / distance;
        const pushed = clampToArena(target.x + nx * 1.0, target.z + nz * 1.0, PLAYER_RADIUS);
        target.x = pushed.x;
        target.z = pushed.z;
    }

    world.events.push({ type: "hit", attackerId: attacker.id, targetId: target.id, damage, x: target.x, z: target.z });

    if (target.hp <= 0) killPlayer(world, attacker, target);
}

/** 击杀结算：阵亡计数、击杀计数、掉落当前武器（非默认武器才掉）。 */
function killPlayer(world: World, killer: PlayerState, victim: PlayerState): void {
    victim.alive = false;
    victim.respawnIn = RESPAWN_DELAY;
    victim.charging = false;
    victim.charge = 0;
    victim.deaths += 1;
    killer.kills += 1;

    if (victim.weaponId !== DEFAULT_WEAPON_ID) {
        world.drops.push({
            id: world.nextEntityId++,
            x: victim.x,
            z: victim.z,
            itemId: victim.weaponId,
            kind: "weapon",
        });
        victim.weaponId = DEFAULT_WEAPON_ID;
    }

    world.events.push({ type: "kill", killerId: killer.id, victimId: victim.id, x: victim.x, z: victim.z });
}

/** 玩家重生：随机落点、满血、护盾回到初始层数、武器重置为青竹剑。 */
function respawnPlayer(world: World, player: PlayerState): void {
    const angle = rngRange(world.rng, 0, Math.PI * 2);
    const radius = rngRange(world.rng, 6, ARENA_RADIUS - 3);
    const position = resolveArenaPosition(Math.cos(angle) * radius, Math.sin(angle) * radius, PLAYER_RADIUS);

    player.x = position.x;
    player.z = position.z;
    player.heading = 0;
    player.hp = PLAYER_MAX_HP;
    player.maxHp = PLAYER_MAX_HP;
    player.shield = START_SHIELD;
    player.weaponId = DEFAULT_WEAPON_ID;
    player.charging = false;
    player.charge = 0;
    player.attackCooldown = 0;
    player.guard = 1.2;
    player.alive = true;
    player.respawnIn = 0;
    if (player.isBot) {
        player.botTimer = 0.4;
    } else {
        world.input = { steerX: 0, steerZ: 0, aim: null };
    }

    world.events.push({ type: "respawn", playerId: player.id, x: player.x, z: player.z });
}

/** 击碎宝箱：按掉落池掷出一件武器 / 道具，生成地面掉落物。 */
function breakChest(world: World, chest: ChestState): void {
    chest.alive = false;
    chest.respawnIn = CHEST_RESPAWN;
    const loot = CHEST_LOOT[Math.floor(rngRange(world.rng, 0, CHEST_LOOT.length)) % CHEST_LOOT.length];
    world.drops.push({
        id: world.nextEntityId++,
        x: chest.x,
        z: chest.z,
        itemId: loot.itemId,
        kind: loot.kind,
    });
    world.events.push({
        type: "chestBreak",
        chestId: chest.id,
        x: chest.x,
        z: chest.z,
        itemId: loot.itemId,
        kind: loot.kind,
    });
}

/** 掉落物自动拾取：存活玩家进入半径后按数组顺序先到先得，武器自动装备、道具立即生效。 */
function updatePickups(world: World): void {
    for (let i = world.drops.length - 1; i >= 0; i -= 1) {
        const drop = world.drops[i];
        for (const player of world.players) {
            if (!player.alive) continue;
            const dx = player.x - drop.x;
            const dz = player.z - drop.z;
            if (Math.hypot(dx, dz) > PICKUP_RADIUS) continue;

            applyPickup(world, player, drop);
            world.drops.splice(i, 1);
            break;
        }
    }
}

/** 把一件掉落物应用到玩家身上。 */
function applyPickup(world: World, player: PlayerState, drop: DropState): void {
    if (drop.kind === "weapon") {
        player.weaponId = drop.itemId;
    } else if (drop.itemId === "shield-talisman") {
        player.shield = Math.min(MAX_SHIELD, player.shield + 1);
    } else if (drop.itemId === "healing-pill") {
        player.hp = Math.min(player.maxHp, player.hp + HEAL_AMOUNT);
    }

    world.events.push({
        type: "pickup",
        playerId: player.id,
        itemId: drop.itemId,
        kind: drop.kind,
        x: drop.x,
        z: drop.z,
    });
}

/** 找离某个 AI 最近的存活其他玩家。 */
function nearestEnemy(world: World, bot: PlayerState): PlayerState | null {
    let best: PlayerState | null = null;
    let bestDistance = Infinity;
    for (const player of world.players) {
        if (player.id === bot.id || !player.alive) continue;
        const distance = Math.hypot(player.x - bot.x, player.z - bot.z);
        if (distance < bestDistance) {
            best = player;
            bestDistance = distance;
        }
    }
    return best;
}

/** AI 剑修行为：追最近目标；靠近后蓄势（可边蓄边靠），蓄到目标秒数 / 目标进入范围后释放。 */
function updateBot(world: World, bot: PlayerState, dt: number): void {
    bot.botTimer -= dt;
    const target = nearestEnemy(world, bot);
    if (!target) return;

    const dx = target.x - bot.x;
    const dz = target.z - bot.z;
    const distance = Math.hypot(dx, dz);
    const angle = Math.atan2(dx, dz);

    if (bot.charging) {
        bot.heading = angle;
        bot.charge = Math.min(CHARGE_MAX, bot.charge + dt);
        if (distance > 2.6) {
            const stepLength = MOVE_SPEED * 0.55 * dt;
            movePlayer(world, bot, (dx / distance) * stepLength, (dz / distance) * stepLength);
        }
        const ratio = Math.min(1, bot.charge / CHARGE_MAX);
        const range = attackRangeFor(bot, ratio);
        const shouldRelease = bot.charge >= bot.botChargeGoal && (distance <= range - 0.15 || bot.charge >= CHARGE_MAX);
        if (shouldRelease) releaseSlash(world, bot);
        return;
    }

    if (bot.attackCooldown <= 0 && bot.botTimer <= 0 && distance <= 8.5) {
        bot.charging = true;
        bot.charge = 0;
        bot.botChargeGoal = rngRange(world.rng, 0.3, 0.9);
        bot.heading = angle;
        return;
    }

    if (distance > 2.9 && distance < 16) {
        const stepLength = MOVE_SPEED * 0.78 * dt;
        bot.heading = angle;
        movePlayer(world, bot, (dx / distance) * stepLength, (dz / distance) * stepLength);
        return;
    }

    if (distance >= 16) {
        if (bot.botTimer <= 0) {
            const wanderAngle = rngRange(world.rng, 0, Math.PI * 2);
            const wanderRadius = rngRange(world.rng, 2, 6);
            bot.botWanderX = Math.cos(wanderAngle) * wanderRadius;
            bot.botWanderZ = Math.sin(wanderAngle) * wanderRadius;
            bot.botTimer = rngRange(world.rng, 1.5, 3);
        }
        const wx = bot.botWanderX - bot.x;
        const wz = bot.botWanderZ - bot.z;
        const wanderDistance = Math.hypot(wx, wz);
        if (wanderDistance > 0.4) {
            const stepLength = MOVE_SPEED * 0.6 * dt;
            bot.heading = Math.atan2(wx, wz);
            movePlayer(world, bot, (wx / wanderDistance) * stepLength, (wz / wanderDistance) * stepLength);
        }
    }
}

/** 取走本帧事件并清空；调用方（client 做表现 / server 广播）负责转发。 */
export function drainEvents(world: World): GameEvent[] {
    if (world.events.length === 0) return [];
    const events = world.events;
    world.events = [];
    return events;
}

/** 生成单个玩家的快照视图。 */
function playerView(world: World, player: PlayerState): PlayerView {
    const weapon = getWeaponDef(player.weaponId);
    const ratio = player.charging ? Math.min(1, player.charge / CHARGE_MAX) : 0;
    return {
        id: player.id,
        name: player.name,
        isBot: player.isBot,
        isHuman: player.id === world.humanId,
        x: player.x,
        z: player.z,
        heading: player.heading,
        hp: player.hp,
        maxHp: player.maxHp,
        shield: player.shield,
        weaponId: player.weaponId,
        weaponName: weapon.name,
        weaponColor: weapon.color,
        alive: player.alive,
        respawnIn: player.respawnIn,
        charging: player.charging,
        chargeRatio: ratio,
        attackDir: player.heading,
        attackRange: attackRangeFor(player, ratio),
        attackHalfAngle: attackHalfAngleFor(ratio),
        kills: player.kills,
        deaths: player.deaths,
    };
}

/** 给表现层 / 网络的浅视图：拷贝所有可变数据，避免调用方持有 world 内部引用。 */
export function snapshot(world: World): Snapshot {
    return {
        time: world.time,
        timeLeft: world.timeLeft,
        phase: world.phase,
        humanId: world.humanId,
        players: world.players.map((player) => playerView(world, player)),
        chests: world.chests.map((chest) => ({ ...chest })),
        drops: world.drops.map((drop) => {
            const display = lootDisplay(drop.kind, drop.itemId);
            return {
                id: drop.id,
                x: drop.x,
                z: drop.z,
                itemId: drop.itemId,
                kind: drop.kind,
                name: display.name,
                color: display.color,
            };
        }),
    };
}

/**
 * 状态摘要（FNV-1a 32 位）。
 * 刻意排除 events：一次性事件消费时机不同，纳入会让摘要不稳定。
 */
export function hashState(world: World): string {
    const text = JSON.stringify({
        seed: world.seed,
        rng: world.rng.state,
        time: Math.round(world.time * 1e6),
        timeLeft: Math.round(world.timeLeft * 1e6),
        phase: world.phase,
        players: world.players,
        chests: world.chests,
        drops: world.drops,
        input: world.input,
        ticks: world.ticks,
        nextEntityId: world.nextEntityId,
    });

    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

/** 供 server / client 使用：把一条网络意图安全转成世界重置 / 输入；这里导出未使用的类型占位保持树摇安静。 */
export type { Vec2, Rng };
