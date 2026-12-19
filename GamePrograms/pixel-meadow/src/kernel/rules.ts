/**
 * kernel · 规则推进
 *
 * 定位：五层架构里唯一"世界会变化"的地方。入口分工：
 *   applyIntent  外部意图写入世界（唯一的写入口，按 playerId 定位玩家）
 *   step         按固定步长推进一帧规则（含本地演练用机器人 AI）
 *   drainEvents  取走本帧产出的一次性事件
 *   snapshot     给表现层/网络的浅视图
 *   hashState    逐 tick 摘要，用于复现对拍
 *
 * 玩法：4~6 人自由乱斗——通用「灵矢」普攻、「草上飞」位移、「灵脉爆发」奥义，
 *       加上火 / 冰 / 木 / 雷四选一灵根术法；拾取灵草回血并充能奥义。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three / DOM / Math.random / Date / async。
 * 时间只能由调用方通过 step(world, dt) 传入。
 */
import {
    ARENA_RADIUS,
    DASH,
    ENERGY,
    GRASS,
    KILLS_TO_WIN,
    MAX_PROJECTILES,
    MAX_ZONES,
    OBSTACLES,
    PLAYER,
    PRIMARY,
    ROOT_TUNING,
    ULTIMATE,
    type RootId,
} from "./config.ts";
import {
    chooseSpawnPoint,
    clampToArena,
    findPlayer,
    placeAtSpawn,
    resetWorld,
    spawnGrass,
    type GameEvent,
    type GrassState,
    type PlayerState,
    type ProjectileKind,
    type ProjectileState,
    type Vec2,
    type World,
    type ZoneState,
} from "./world.ts";

/** 外部意图。必须是可 JSON 序列化的普通对象，且带 type 字段。 */
export type Intent =
    | {
          type: "input";
          playerId: string;
          steerX: number;
          steerZ: number;
          /** 瞄准世界点：决定普攻方向与落点技能目标点。 */
          aimX: number;
          aimZ: number;
          fire: boolean;
      }
    | { type: "cast"; playerId: string }
    | { type: "dash"; playerId: string }
    | { type: "ultimate"; playerId: string }
    | { type: "restart"; playerId: string };

/** 快照里的玩家视图（只含每帧会变或渲染需要的字段，不含输入）。 */
export interface SnapshotPlayer {
    id: string;
    name: string;
    isBot: boolean;
    colorIndex: number;
    rootId: RootId;
    x: number;
    z: number;
    heading: number;
    hp: number;
    alive: boolean;
    respawnIn: number;
    spawnGuard: number;
    kills: number;
    deaths: number;
    energy: number;
    rootTime: number;
    slowTime: number;
    burnTime: number;
    skillCooldown: number;
    dashCooldown: number;
}

/** 快照里的飞行物视图。 */
export interface SnapshotProjectile {
    id: number;
    ownerId: string;
    kind: ProjectileKind;
    x: number;
    z: number;
    radius: number;
    life: number;
}

/** 快照里的地面区域视图。 */
export interface SnapshotZone {
    id: number;
    ownerId: string;
    kind: ZoneState["kind"];
    x: number;
    z: number;
    radius: number;
    life: number;
    maxLife: number;
}

/** 交给表现层/网络的浅视图：只含每帧会变的字段，静态配置不重复携带。 */
export interface Snapshot {
    time: number;
    timeLeft: number;
    phase: World["phase"];
    winnerId: string | null;
    winnerName: string;
    players: SnapshotPlayer[];
    projectiles: SnapshotProjectile[];
    zones: SnapshotZone[];
    pickups: GrassState[];
}

/** 有限数字判断（网络边界校验用）。 */
function isFiniteNumber(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

/**
 * 从原始网络 / 外部数据解析意图；字段非法返回 null。
 * 输入边界校验只在这里做，进入内核后的 Intent 字段可信。
 */
export function parseIntent(raw: unknown): Intent | null {
    if (!raw || typeof raw !== "object") return null;
    const data = raw as Record<string, unknown>;
    const playerId = data.playerId;
    if (typeof playerId !== "string" || playerId.length === 0) return null;

    const action = data.type;
    if (action === "cast" || action === "dash" || action === "ultimate" || action === "restart") {
        return { type: action, playerId };
    }
    if (action !== "input") return null;

    const steerX = data.steerX;
    const steerZ = data.steerZ;
    const aimX = data.aimX;
    const aimZ = data.aimZ;
    if (
        !isFiniteNumber(steerX) ||
        !isFiniteNumber(steerZ) ||
        !isFiniteNumber(aimX) ||
        !isFiniteNumber(aimZ)
    ) {
        return null;
    }
    return {
        type: "input",
        playerId,
        steerX,
        steerZ,
        aimX,
        aimZ,
        fire: data.fire === true,
    };
}

/** 应用一条意图：这是唯一允许从外部改世界的入口。 */
export function applyIntent(world: World, intent: Intent): void {
    const player = findPlayer(world, intent.playerId);
    if (!player) return;

    switch (intent.type) {
        case "input": {
            player.input.steerX = clampUnit(intent.steerX);
            player.input.steerZ = clampUnit(intent.steerZ);
            player.input.aimX = intent.aimX;
            player.input.aimZ = intent.aimZ;
            player.input.fire = intent.fire === true;
            return;
        }
        case "cast": {
            if (world.phase === "playing" && player.alive) player.input.skill = true;
            return;
        }
        case "dash": {
            if (world.phase === "playing" && player.alive) player.input.dash = true;
            return;
        }
        case "ultimate": {
            if (world.phase === "playing" && player.alive) player.input.ultimate = true;
            return;
        }
        case "restart": {
            if (world.phase === "over") {
                resetWorld(world);
                world.events.push({ type: "restart" });
            }
            return;
        }
    }
}

/**
 * 推进一个固定步长。
 * 顺序：计时 / 状态 → 机器人 AI → 冲刺准备 → 移动与分离 → 飞行物 → 地面区域 → 灵草 →
 *       普攻 / 术法 / 奥义 → 复活 → 胜负。
 */
export function step(world: World, dt: number): void {
    if (world.phase !== "playing") return;

    world.ticks += 1;
    world.time += dt;
    world.timeLeft = Math.max(0, world.timeLeft - dt);

    tickTimers(world, dt);
    updateBots(world);
    prepareDash(world);
    movePlayers(world, dt);
    separatePlayers(world);
    updateProjectiles(world, dt);
    updateZones(world, dt);
    updatePickups(world, dt);
    updateActions(world);
    updateRespawns(world, dt);
    checkRoundEnd(world);
}

/** 冷却、护体、定身 / 减速与灼烧跳伤的计时推进。 */
function tickTimers(world: World, dt: number): void {
    const burnInterval = ROOT_TUNING.fire.burnInterval;
    const burnTickDamage = ROOT_TUNING.fire.burnTickDamage;

    for (const player of world.players) {
        player.primaryCooldown = Math.max(0, player.primaryCooldown - dt);
        player.skillCooldown = Math.max(0, player.skillCooldown - dt);
        player.dashCooldown = Math.max(0, player.dashCooldown - dt);
        player.spawnGuard = Math.max(0, player.spawnGuard - dt);
        if (player.rootTime > 0) player.rootTime = Math.max(0, player.rootTime - dt);
        if (player.slowTime > 0) {
            player.slowTime = Math.max(0, player.slowTime - dt);
            if (player.slowTime === 0) player.slowFactor = 0;
        }

        if (player.alive && player.burnTime > 0) {
            player.burnTime -= dt;
            player.burnTick -= dt;
            if (player.burnTick <= 0) {
                player.burnTick += burnInterval;
                applyDamage(world, player.burnOwnerId, player, burnTickDamage, player.x, player.z, "fire");
            }
            if (player.burnTime <= 0) {
                player.burnTime = 0;
                player.burnTick = 0;
                player.burnOwnerId = "";
            }
        }
    }
}

/**
 * 本地演练机器人 AI：只读世界时间与玩家状态，不消耗 rng。
 * 行为：寻找最近敌人；血量低或灵能未满且敌人不贴身时去捡灵草；
 *       普攻朝敌人射击、冷却好且距离足够时放灵根术法、贴身时偶尔位移、灵能满且贴身时放奥义。
 */
function updateBots(world: World): void {
    for (const bot of world.players) {
        if (!bot.isBot) continue;
        const inp = bot.input;
        inp.fire = false;
        inp.skill = false;
        inp.dash = false;
        inp.ultimate = false;
        if (!bot.alive) {
            inp.steerX = 0;
            inp.steerZ = 0;
            continue;
        }

        let enemy: PlayerState | null = null;
        let enemyDist = Number.POSITIVE_INFINITY;
        for (const other of world.players) {
            if (other.id === bot.id || !other.alive) continue;
            const distance = Math.hypot(other.x - bot.x, other.z - bot.z);
            if (distance < enemyDist) {
                enemyDist = distance;
                enemy = other;
            }
        }
        if (enemy) {
            inp.aimX = enemy.x;
            inp.aimZ = enemy.z;
        } else {
            inp.aimX = bot.x + Math.sin(bot.heading) * 4;
            inp.aimZ = bot.z + Math.cos(bot.heading) * 4;
        }

        let grass: GrassState | null = null;
        let grassDist = Number.POSITIVE_INFINITY;
        for (const pickup of world.pickups) {
            const distance = Math.hypot(pickup.x - bot.x, pickup.z - bot.z);
            if (distance < grassDist) {
                grassDist = distance;
                grass = pickup;
            }
        }
        const wantsGrass =
            grass !== null &&
            (bot.hp < 50 || (bot.energy < ENERGY.max && (enemy === null || enemyDist > 3.5)));

        let steerX = 0;
        let steerZ = 0;
        if (wantsGrass && grass) {
            const dx = grass.x - bot.x;
            const dz = grass.z - bot.z;
            const distance = Math.hypot(dx, dz);
            if (distance > 0.5) {
                steerX = dx / distance;
                steerZ = dz / distance;
            }
        } else if (enemy) {
            const dx = enemy.x - bot.x;
            const dz = enemy.z - bot.z;
            const distance = Math.hypot(dx, dz) || 1;
            const nx = dx / distance;
            const nz = dz / distance;
            if (distance > 5.5) {
                steerX = nx;
                steerZ = nz;
            } else if (distance < 3.2) {
                steerX = -nx;
                steerZ = -nz;
            } else {
                const side = Math.sin(world.time * 1.3 + bot.colorIndex * 1.7) >= 0 ? 1 : -1;
                steerX = -nz * side + nx * 0.2;
                steerZ = nx * side + nz * 0.2;
            }
        } else {
            const distance = Math.hypot(bot.x, bot.z) || 1;
            if (distance > 3) {
                steerX = -bot.x / distance;
                steerZ = -bot.z / distance;
            } else {
                const angle = world.time * 0.5 + bot.colorIndex;
                steerX = Math.cos(angle);
                steerZ = Math.sin(angle);
            }
        }
        const steerLength = Math.hypot(steerX, steerZ);
        if (steerLength > 1) {
            steerX /= steerLength;
            steerZ /= steerLength;
        }
        inp.steerX = steerX;
        inp.steerZ = steerZ;

        if (enemy) {
            inp.fire = enemyDist < 9.5;
            const tuning = ROOT_TUNING[bot.rootId];
            const rhythm = Math.sin(world.time * 0.9 + bot.colorIndex * 1.9);
            if (bot.skillCooldown <= 0 && enemyDist < tuning.range * 0.92 && rhythm > -0.9) {
                inp.skill = true;
            }
            if (
                bot.dashCooldown <= 0 &&
                bot.rootTime <= 0 &&
                enemyDist < 2.6 &&
                Math.sin(world.time * 1.1 + bot.colorIndex) > 0.2
            ) {
                inp.dash = true;
            }
            if (bot.energy >= ENERGY.max && enemyDist < ULTIMATE.radius * 0.85) {
                inp.ultimate = true;
            }
        }
    }
}

/** 把输入分量裁到 [-1, 1]，容忍外部传入的轻微越界。 */
function clampUnit(value: number): number {
    if (value > 1) return 1;
    if (value < -1) return -1;
    return value;
}

/**
 * 按当前瞄准点与角色位置求单位朝向：瞄准点与角色重合时回退到 heading。
 */
function aimDirection(player: PlayerState): Vec2 {
    const dx = player.input.aimX - player.x;
    const dz = player.input.aimZ - player.z;
    const length = Math.hypot(dx, dz);
    if (length < 0.05) {
        return { x: Math.sin(player.heading), z: Math.cos(player.heading) };
    }
    return { x: dx / length, z: dz / length };
}

/**
 * 求落点技能的瞄准落点：沿角色→瞄准点方向、最多 range 单位，并夹进场地内。
 * 瞄准点与角色重合时沿 heading 取满 range。
 */
function resolveAimPoint(player: PlayerState, range: number): Vec2 {
    const dx = player.input.aimX - player.x;
    const dz = player.input.aimZ - player.z;
    const length = Math.hypot(dx, dz);
    let ux: number;
    let uz: number;
    let distance: number;
    if (length < 0.05) {
        ux = Math.sin(player.heading);
        uz = Math.cos(player.heading);
        distance = range;
    } else {
        ux = dx / length;
        uz = dz / length;
        distance = Math.min(length, range);
    }
    const clamped = clampToArena(player.x + ux * distance, player.z + uz * distance, 0.5);
    return { x: clamped.x, z: clamped.z };
}

/** 把玩家从场地边界与石墩里推出来。 */
function resolvePlayerCollisions(player: PlayerState): void {
    const clamped = clampToArena(player.x, player.z, PLAYER.radius);
    player.x = clamped.x;
    player.z = clamped.z;

    for (const obstacle of OBSTACLES) {
        const dx = player.x - obstacle.x;
        const dz = player.z - obstacle.z;
        const distance = Math.hypot(dx, dz);
        const minDistance = obstacle.radius + PLAYER.radius;
        if (distance >= minDistance) continue;
        if (distance < 0.0001) {
            player.x = obstacle.x + minDistance;
            continue;
        }
        const push = minDistance - distance;
        player.x += (dx / distance) * push;
        player.z += (dz / distance) * push;
    }

    const finalPos = clampToArena(player.x, player.z, PLAYER.radius);
    player.x = finalPos.x;
    player.z = finalPos.z;
}

/** 处理本步的位移意图：冷却好、未被定身时开始一次短冲刺；无论成功与否都消费掉边沿标记。 */
function prepareDash(world: World): void {
    for (const player of world.players) {
        if (!player.input.dash) continue;
        player.input.dash = false;
        if (!player.alive || player.dashCooldown > 0 || player.rootTime > 0) continue;

        let dx = player.input.steerX;
        let dz = player.input.steerZ;
        const length = Math.hypot(dx, dz);
        if (length > 0.1) {
            dx /= length;
            dz /= length;
        } else {
            const dir = aimDirection(player);
            dx = dir.x;
            dz = dir.z;
        }
        player.dashX = dx;
        player.dashZ = dz;
        player.dashTime = DASH.duration;
        player.dashCooldown = DASH.cooldown;
    }
}

/** 推进所有存活玩家：朝向跟随瞄准点；冲刺中按冲刺方向移动，否则按移动输入与减速系数移动。 */
function movePlayers(world: World, dt: number): void {
    const dashSpeed = DASH.distance / DASH.duration;
    for (const player of world.players) {
        if (!player.alive) {
            player.dashTime = 0;
            continue;
        }

        const aimDx = player.input.aimX - player.x;
        const aimDz = player.input.aimZ - player.z;
        if (Math.hypot(aimDx, aimDz) > 0.05) {
            player.heading = Math.atan2(aimDx, aimDz);
        }

        if (player.rootTime > 0) {
            player.dashTime = 0;
            player.dashX = 0;
            player.dashZ = 0;
            continue;
        }

        if (player.dashTime > 0) {
            const stepTime = Math.min(dt, player.dashTime);
            player.x += player.dashX * dashSpeed * stepTime;
            player.z += player.dashZ * dashSpeed * stepTime;
            player.dashTime = Math.max(0, player.dashTime - dt);
            resolvePlayerCollisions(player);
            continue;
        }

        const dx = player.input.steerX;
        const dz = player.input.steerZ;
        const length = Math.hypot(dx, dz);
        if (length > 0.01) {
            const speedScale = player.slowTime > 0 ? 1 - player.slowFactor : 1;
            player.x += (dx / length) * PLAYER.speed * speedScale * dt;
            player.z += (dz / length) * PLAYER.speed * speedScale * dt;
        }
        resolvePlayerCollisions(player);
    }
}

/** 存活玩家之间软推开，避免完全重叠。 */
function separatePlayers(world: World): void {
    const minDistance = PLAYER.radius * 2;
    for (let i = 0; i < world.players.length; i += 1) {
        const a = world.players[i];
        if (!a.alive) continue;
        for (let j = i + 1; j < world.players.length; j += 1) {
            const b = world.players[j];
            if (!b.alive) continue;
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const distance = Math.hypot(dx, dz);
            if (distance >= minDistance) continue;
            const nx = distance > 0.0001 ? dx / distance : 1;
            const nz = distance > 0.0001 ? dz / distance : 0;
            const push = (minDistance - distance) / 2;
            a.x -= nx * push;
            a.z -= nz * push;
            b.x += nx * push;
            b.z += nz * push;
        }
    }
    for (const player of world.players) {
        if (player.alive) resolvePlayerCollisions(player);
    }
}

/** 生成一枚飞行物；达到固定容量时不生成并返回 false。 */
function spawnProjectile(
    world: World,
    owner: PlayerState,
    kind: ProjectileKind,
    x: number,
    z: number,
    vx: number,
    vz: number,
    life: number,
    radius: number
): boolean {
    if (world.projectiles.length >= MAX_PROJECTILES) return false;
    world.projectiles.push({
        id: world.nextProjectileId,
        ownerId: owner.id,
        kind,
        x,
        z,
        vx,
        vz,
        life,
        radius,
    });
    world.nextProjectileId += 1;
    return true;
}

/** 对目标施加 / 刷新减速：取最强减速比例，持续时间取较长者。 */
function applySlow(target: PlayerState, factor: number, duration: number): void {
    if (!target.alive) return;
    const current = target.slowTime > 0 ? target.slowFactor : 0;
    target.slowFactor = Math.max(current, factor);
    target.slowTime = Math.max(target.slowTime, duration);
}

/** 对目标施加 / 刷新灼烧；首次点燃时设置第一次跳伤倒计时。 */
function applyBurn(target: PlayerState, ownerId: string, duration: number, interval: number): void {
    if (!target.alive) return;
    const wasBurning = target.burnTime > 0;
    target.burnOwnerId = ownerId;
    target.burnTime = Math.max(target.burnTime, duration);
    if (!wasBurning) target.burnTick = interval;
}

/**
 * 结算一次伤害：护体期间不受伤；扣血、记录 hit 事件、归零则阵亡与击杀记账。
 * rootId 只用于表现层给命中火花配色（普攻 / 灼烧沿用施法者灵根，奥义为 null）。
 */
function applyDamage(
    world: World,
    ownerId: string,
    target: PlayerState,
    rawDamage: number,
    x: number,
    z: number,
    rootId: RootId | null
): void {
    if (!target.alive || target.spawnGuard > 0) return;
    if (ownerId === target.id) return;

    const damage = Math.max(1, Math.round(rawDamage));
    target.hp = Math.max(0, target.hp - damage);
    world.events.push({
        type: "hit",
        ownerId,
        targetId: target.id,
        x,
        z,
        damage,
        rootId,
    });
    if (target.hp > 0) return;

    target.alive = false;
    target.hp = 0;
    target.respawnIn = PLAYER.respawnSeconds;
    target.deaths += 1;
    target.energy = 0;
    target.rootTime = 0;
    target.slowTime = 0;
    target.slowFactor = 0;
    target.burnTime = 0;
    target.burnTick = 0;
    target.burnOwnerId = "";
    target.dashTime = 0;
    target.dashX = 0;
    target.dashZ = 0;
    target.input.steerX = 0;
    target.input.steerZ = 0;
    target.input.fire = false;
    target.input.skill = false;
    target.input.dash = false;
    target.input.ultimate = false;

    const killer = findPlayer(world, ownerId);
    if (killer && killer.id !== target.id) killer.kills += 1;
    world.events.push({
        type: "kill",
        killerId: ownerId,
        killerName: killer ? killer.name : "原野",
        victimId: target.id,
        victimName: target.name,
        x: target.x,
        z: target.z,
    });
}

/** 炎符爆炸：范围伤害并给存活敌人附加灼烧（不伤施放者本人，爆炸不检查石墩遮挡）。 */
function explodeFireball(world: World, ownerId: string, x: number, z: number): void {
    const tuning = ROOT_TUNING.fire;
    world.events.push({
        type: "explode",
        ownerId,
        kind: "fireball",
        rootId: "fire",
        x,
        z,
        radius: tuning.explosionRadius,
    });
    for (const target of world.players) {
        if (target.id === ownerId || !target.alive) continue;
        if (Math.hypot(target.x - x, target.z - z) > tuning.explosionRadius) continue;
        applyDamage(world, ownerId, target, tuning.damage, target.x, target.z, "fire");
        if (target.alive && target.spawnGuard <= 0) {
            applyBurn(target, ownerId, tuning.burnDuration, tuning.burnInterval);
        }
    }
}

/**
 * 施放当前灵根的主动术法；返回是否成功占用对应容量（成功才进入冷却）。
 * 火：前方发射炎符，命中 / 撞石墩 / 到最大射程后爆炸并附加灼烧。
 * 冰：瞄准点生成寒雾区域，立刻造成伤害与减速，并在持续期间刷新范围内敌人减速。
 * 木：瞄准点生成藤蔓区域，立刻造成伤害、定身与减速，并在持续期间刷新范围内敌人减速。
 * 雷：瞄准点生成预警区，延迟结束后对范围内所有敌人结算落雷伤害。
 */
function castRootSkill(world: World, player: PlayerState): boolean {
    switch (player.rootId) {
        case "fire": {
            const tuning = ROOT_TUNING.fire;
            if (world.projectiles.length >= MAX_PROJECTILES) return false;
            const dir = aimDirection(player);
            const sx = player.x + dir.x * (PLAYER.radius + 0.25);
            const sz = player.z + dir.z * (PLAYER.radius + 0.25);
            spawnProjectile(
                world,
                player,
                "fireball",
                sx,
                sz,
                dir.x * tuning.projectileSpeed,
                dir.z * tuning.projectileSpeed,
                tuning.range / tuning.projectileSpeed,
                tuning.projectileRadius
            );
            world.events.push({ type: "cast", ownerId: player.id, rootId: "fire", x: player.x, z: player.z, radius: 0.6 });
            return true;
        }
        case "ice": {
            const tuning = ROOT_TUNING.ice;
            if (world.zones.length >= MAX_ZONES) return false;
            const target = resolveAimPoint(player, tuning.range);
            world.zones.push({
                id: world.nextZoneId,
                ownerId: player.id,
                kind: "ice",
                x: target.x,
                z: target.z,
                radius: tuning.radius,
                life: tuning.slowDuration,
                maxLife: tuning.slowDuration,
                tick: 0,
            });
            world.nextZoneId += 1;
            world.events.push({ type: "cast", ownerId: player.id, rootId: "ice", x: target.x, z: target.z, radius: tuning.radius });
            for (const other of world.players) {
                if (other.id === player.id || !other.alive) continue;
                if (Math.hypot(other.x - target.x, other.z - target.z) > tuning.radius) continue;
                applyDamage(world, player.id, other, tuning.damage, other.x, other.z, "ice");
                if (other.alive && other.spawnGuard <= 0) applySlow(other, tuning.slow, tuning.slowDuration);
            }
            return true;
        }
        case "wood": {
            const tuning = ROOT_TUNING.wood;
            if (world.zones.length >= MAX_ZONES) return false;
            const target = resolveAimPoint(player, tuning.range);
            world.zones.push({
                id: world.nextZoneId,
                ownerId: player.id,
                kind: "wood",
                x: target.x,
                z: target.z,
                radius: tuning.radius,
                life: tuning.slowDuration,
                maxLife: tuning.slowDuration,
                tick: 0,
            });
            world.nextZoneId += 1;
            world.events.push({ type: "cast", ownerId: player.id, rootId: "wood", x: target.x, z: target.z, radius: tuning.radius });
            for (const other of world.players) {
                if (other.id === player.id || !other.alive) continue;
                if (Math.hypot(other.x - target.x, other.z - target.z) > tuning.radius) continue;
                applyDamage(world, player.id, other, tuning.damage, other.x, other.z, "wood");
                if (other.alive && other.spawnGuard <= 0) {
                    other.rootTime = Math.max(other.rootTime, tuning.rootDuration);
                    other.dashTime = 0;
                    other.dashX = 0;
                    other.dashZ = 0;
                    applySlow(other, tuning.slow, tuning.slowDuration);
                }
            }
            return true;
        }
        case "thunder": {
            const tuning = ROOT_TUNING.thunder;
            if (world.zones.length >= MAX_ZONES) return false;
            const target = resolveAimPoint(player, tuning.range);
            world.zones.push({
                id: world.nextZoneId,
                ownerId: player.id,
                kind: "thunder",
                x: target.x,
                z: target.z,
                radius: tuning.radius,
                life: tuning.delay,
                maxLife: tuning.delay,
                tick: 0,
            });
            world.nextZoneId += 1;
            world.events.push({ type: "cast", ownerId: player.id, rootId: "thunder", x: target.x, z: target.z, radius: tuning.radius });
            return true;
        }
    }
}

/** 推进飞行物：撞石墩 / 出界 / 命中 / 寿命结束；炎符在命中点或结束点爆炸。 */
function updateProjectiles(world: World, dt: number): void {
    if (world.projectiles.length === 0) return;
    const next: ProjectileState[] = [];

    for (const projectile of world.projectiles) {
        const x1 = projectile.x + projectile.vx * dt;
        const z1 = projectile.z + projectile.vz * dt;
        const life = projectile.life - dt;

        const boundary = ARENA_RADIUS - 0.15;
        const distance = Math.hypot(x1, z1);
        if (distance > boundary) {
            if (projectile.kind === "fireball") {
                const scale = boundary / distance;
                explodeFireball(world, projectile.ownerId, x1 * scale, z1 * scale);
            }
            continue;
        }

        let blocked = false;
        for (const obstacle of OBSTACLES) {
            if (Math.hypot(x1 - obstacle.x, z1 - obstacle.z) <= obstacle.radius + projectile.radius) {
                blocked = true;
                break;
            }
        }
        if (blocked) {
            if (projectile.kind === "fireball") explodeFireball(world, projectile.ownerId, x1, z1);
            continue;
        }

        let hit: PlayerState | null = null;
        for (const target of world.players) {
            if (target.id === projectile.ownerId || !target.alive) continue;
            if (Math.hypot(x1 - target.x, z1 - target.z) <= PLAYER.radius + projectile.radius) {
                hit = target;
                break;
            }
        }
        if (hit) {
            if (projectile.kind === "fireball") {
                explodeFireball(world, projectile.ownerId, hit.x, hit.z);
            } else {
                const owner = findPlayer(world, projectile.ownerId);
                applyDamage(
                    world,
                    projectile.ownerId,
                    hit,
                    PRIMARY.damage,
                    hit.x,
                    hit.z,
                    owner ? owner.rootId : null
                );
            }
            continue;
        }

        if (life <= 0) {
            if (projectile.kind === "fireball") explodeFireball(world, projectile.ownerId, x1, z1);
            continue;
        }

        projectile.x = x1;
        projectile.z = z1;
        projectile.life = life;
        next.push(projectile);
    }

    world.projectiles = next;
}

/** 推进地面区域：冰 / 木区域持续刷新减速；落雷区域寿命归零时结算范围伤害并消失。 */
function updateZones(world: World, dt: number): void {
    if (world.zones.length === 0) return;
    const next: ZoneState[] = [];
    const ice = ROOT_TUNING.ice;
    const wood = ROOT_TUNING.wood;
    const thunder = ROOT_TUNING.thunder;

    for (const zone of world.zones) {
        const owner = findPlayer(world, zone.ownerId);
        if (!owner) continue;
        zone.life = Math.max(0, zone.life - dt);

        if (zone.kind === "thunder") {
            if (zone.life > 0) {
                next.push(zone);
                continue;
            }
            world.events.push({
                type: "explode",
                ownerId: zone.ownerId,
                kind: "thunder",
                rootId: "thunder",
                x: zone.x,
                z: zone.z,
                radius: zone.radius,
            });
            for (const target of world.players) {
                if (target.id === zone.ownerId || !target.alive) continue;
                if (Math.hypot(target.x - zone.x, target.z - zone.z) > zone.radius) continue;
                applyDamage(world, zone.ownerId, target, thunder.damage, target.x, target.z, "thunder");
            }
            continue;
        }

        if (zone.life <= 0) continue;
        const slow = zone.kind === "ice" ? ice.slow : wood.slow;
        for (const target of world.players) {
            if (target.id === zone.ownerId || !target.alive) continue;
            if (target.spawnGuard > 0) continue;
            if (Math.hypot(target.x - zone.x, target.z - zone.z) > zone.radius) continue;
            applySlow(target, slow, 0.3);
        }
        next.push(zone);
    }

    world.zones = next;
}

/** 推进灵草：按倒计时补充（最多 GRASS.max 株）；存活玩家碰到后回血并充能，灵草消失。 */
function updatePickups(world: World, dt: number): void {
    world.grassTimer -= dt;
    if (world.grassTimer <= 0) {
        if (world.pickups.length < GRASS.max) {
            spawnGrass(world);
            world.grassTimer = GRASS.spawnEvery;
        } else {
            world.grassTimer = 1;
        }
    }
    if (world.pickups.length === 0) return;

    const collected = new Set<number>();
    for (const pickup of world.pickups) {
        if (collected.has(pickup.id)) continue;
        for (const player of world.players) {
            if (!player.alive) continue;
            if (Math.hypot(player.x - pickup.x, player.z - pickup.z) > GRASS.pickupRadius + PLAYER.radius) continue;
            player.hp = Math.min(PLAYER.maxHp, player.hp + GRASS.heal);
            player.energy = Math.min(ENERGY.max, player.energy + GRASS.energyGain);
            collected.add(pickup.id);
            world.events.push({
                type: "pickup",
                x: pickup.x,
                z: pickup.z,
                playerId: player.id,
                energy: GRASS.energyGain,
                heal: GRASS.heal,
            });
            break;
        }
    }
    if (collected.size > 0) {
        world.pickups = world.pickups.filter((pickup) => !collected.has(pickup.id));
    }
}

/** 处理存活玩家的普攻、灵根术法与通用奥义；所有边沿输入标记在这里被消费。 */
function updateActions(world: World): void {
    for (const player of world.players) {
        if (!player.alive) {
            player.input.skill = false;
            player.input.ultimate = false;
            continue;
        }

        if (player.input.fire && player.primaryCooldown <= 0) {
            const dir = aimDirection(player);
            const sx = player.x + dir.x * (PLAYER.radius + 0.25);
            const sz = player.z + dir.z * (PLAYER.radius + 0.25);
            const spawned = spawnProjectile(
                world,
                player,
                "bolt",
                sx,
                sz,
                dir.x * PRIMARY.speed,
                dir.z * PRIMARY.speed,
                PRIMARY.life,
                PRIMARY.radius
            );
            if (spawned) {
                player.primaryCooldown = PRIMARY.cooldown;
                world.events.push({ type: "shoot", ownerId: player.id, x: sx, z: sz });
            }
        }

        if (player.input.skill) {
            player.input.skill = false;
            const cast = player.skillCooldown <= 0 ? castRootSkill(world, player) : false;
            if (cast) player.skillCooldown = ROOT_TUNING[player.rootId].cooldown;
        }

        if (player.input.ultimate) {
            player.input.ultimate = false;
            if (player.energy >= ENERGY.max) {
                player.energy = 0;
                world.events.push({
                    type: "explode",
                    ownerId: player.id,
                    kind: "ultimate",
                    rootId: null,
                    x: player.x,
                    z: player.z,
                    radius: ULTIMATE.radius,
                });
                for (const other of world.players) {
                    if (other.id === player.id || !other.alive) continue;
                    const dx = other.x - player.x;
                    const dz = other.z - player.z;
                    const distance = Math.hypot(dx, dz);
                    if (distance > ULTIMATE.radius) continue;
                    applyDamage(world, player.id, other, ULTIMATE.damage, other.x, other.z, null);
                    if (other.alive && other.spawnGuard <= 0) {
                        const nx = distance > 0.001 ? dx / distance : 1;
                        const nz = distance > 0.001 ? dz / distance : 0;
                        other.x += nx * ULTIMATE.knockback;
                        other.z += nz * ULTIMATE.knockback;
                        resolvePlayerCollisions(other);
                        other.dashTime = 0;
                        other.dashX = 0;
                        other.dashZ = 0;
                    }
                }
            }
        }
    }
}

/** 阵亡玩家倒计时结束，在离存活敌人最远的出生点自动复活。 */
function updateRespawns(world: World, dt: number): void {
    for (const player of world.players) {
        if (player.alive) continue;
        player.respawnIn = Math.max(0, player.respawnIn - dt);
        if (player.respawnIn > 0) continue;
        const point = chooseSpawnPoint(world, player.id);
        placeAtSpawn(player, point, true);
        world.events.push({ type: "respawn", playerId: player.id, x: player.x, z: player.z });
    }
}

/** 排名比较：击败多者在前，其次阵亡少者，最后按配色索引稳定排序。 */
function comparePlayers(a: PlayerState, b: PlayerState): number {
    if (b.kills !== a.kills) return b.kills - a.kills;
    if (a.deaths !== b.deaths) return a.deaths - b.deaths;
    return a.colorIndex - b.colorIndex;
}

/** 检查胜负：有人达到 KILLS_TO_WIN 或时间归零即结束；时间到同击败同阵亡为平局。 */
function checkRoundEnd(world: World): void {
    if (world.phase !== "playing") return;
    const sorted = [...world.players].sort(comparePlayers);
    const top = sorted[0];
    const reachedKills = top !== undefined && top.kills >= KILLS_TO_WIN;
    const timeUp = world.timeLeft <= 0;
    if (!reachedKills && !timeUp) return;

    let winner: PlayerState | null = top ?? null;
    if (timeUp && !reachedKills && sorted.length > 1) {
        const second = sorted[1];
        if (second.kills === top.kills && second.deaths === top.deaths) winner = null;
    }
    world.phase = "over";
    world.winnerId = winner ? winner.id : null;
    world.winnerName = winner ? winner.name : "";
    world.events.push({
        type: "end",
        winnerId: world.winnerId,
        winnerName: world.winnerName,
        score: top ? top.kills : 0,
    });
}

/** 取走本帧事件并清空；调用方（client 做特效 / server 广播）负责转发。 */
export function drainEvents(world: World): GameEvent[] {
    if (world.events.length === 0) return [];
    const events = world.events;
    world.events = [];
    return events;
}

/** 浅视图：拷贝全部可变子对象，避免调用方持有 world 内部引用。 */
export function snapshot(world: World): Snapshot {
    return {
        time: world.time,
        timeLeft: world.timeLeft,
        phase: world.phase,
        winnerId: world.winnerId,
        winnerName: world.winnerName,
        players: world.players.map((player) => ({
            id: player.id,
            name: player.name,
            isBot: player.isBot,
            colorIndex: player.colorIndex,
            rootId: player.rootId,
            x: player.x,
            z: player.z,
            heading: player.heading,
            hp: player.hp,
            alive: player.alive,
            respawnIn: player.respawnIn,
            spawnGuard: player.spawnGuard,
            kills: player.kills,
            deaths: player.deaths,
            energy: player.energy,
            rootTime: player.rootTime,
            slowTime: player.slowTime,
            burnTime: player.burnTime,
            skillCooldown: player.skillCooldown,
            dashCooldown: player.dashCooldown,
        })),
        projectiles: world.projectiles.map((projectile) => ({
            id: projectile.id,
            ownerId: projectile.ownerId,
            kind: projectile.kind,
            x: projectile.x,
            z: projectile.z,
            radius: projectile.radius,
            life: projectile.life,
        })),
        zones: world.zones.map((zone) => ({
            id: zone.id,
            ownerId: zone.ownerId,
            kind: zone.kind,
            x: zone.x,
            z: zone.z,
            radius: zone.radius,
            life: zone.life,
            maxLife: zone.maxLife,
        })),
        pickups: world.pickups.map((pickup) => ({ ...pickup })),
    };
}

/**
 * 状态摘要（FNV-1a 32 位）。
 * 刻意排除 events：事件是一次性的，JSON 往返前后的消费时机不同，纳入会让摘要不稳定。
 * 同一份 world 经 JSON.parse(JSON.stringify(...)) 后必须得到相同摘要。
 */
export function hashState(world: World): string {
    const text = JSON.stringify({
        seed: world.seed,
        rng: world.rng.state,
        time: Math.round(world.time * 1e6),
        timeLeft: Math.round(world.timeLeft * 1e6),
        phase: world.phase,
        winnerId: world.winnerId,
        winnerName: world.winnerName,
        players: world.players,
        projectiles: world.projectiles,
        zones: world.zones,
        pickups: world.pickups,
        ticks: world.ticks,
        nextProjectileId: world.nextProjectileId,
        nextZoneId: world.nextZoneId,
        nextPickupId: world.nextPickupId,
        grassTimer: Math.round(world.grassTimer * 1e6),
    });

    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}
