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
 * 玩法：剑气（三种可选武器：拂云 / 镇岳 / 流光）、五行灵器（五选一，主动 + 被动；金木水火土生克互动）、
 *       天雷诀（范围法术，不参与五行）、御风（冲刺）；防御法器与五行灵器阵亡时与武器一起重选；
 *       支持自由混战（ffa）与 4v4 四象对阵（team4v4）两种模式，队伍有阵营与友军免伤。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three / DOM / Math.random / Date / async。
 * 时间只能由调用方通过 step(world, dt) 传入。
 */
import {
    AIM,
    ARTIFACTS,
    BOT_SPIRIT_COOLDOWN_SCALE,
    DASH,
    MAX_BULLETS,
    MAX_ZONES,
    MODE_CONFIGS,
    PITCH_MAX,
    PITCH_MIN,
    PLAYER,
    SPIRIT_TUNING,
    SWORD,
    THUNDER,
    WEAPONS,
    arenaRadiusFor,
    isArtifactId,
    isSpiritId,
    isWeaponId,
    obstaclePose,
    obstaclesFor,
    spawnPointsFor,
    type ArtifactId,
    type GameModeId,
    type SpiritId,
    type TeamId,
    type WeaponId,
} from "./config.ts";
import {
    clampToArena,
    resetRound,
    type AimRay,
    type BulletState,
    type GameEvent,
    type Phase,
    type PlayerState,
    type ProjectileKind,
    type World,
    type ZoneKind,
    type ZoneState,
} from "./world.ts";

/** 地面命中平面高度（与飞行物地面碰撞判定保持一致）。 */
const GROUND_HIT_Y = 0.05;

/** 外部意图。必须是可 JSON 序列化的普通对象，且带 type 字段。 */
export type Intent =
    | {
          type: "input";
          playerId: string;
          moveX: number;
          moveZ: number;
          yaw: number;
          pitch: number;
          fire: boolean;
          spirit: boolean;
          thunder: boolean;
          /** 准星射线（相机位置 + 单位视线方向），五行灵器主动 / 天雷按其与地面 / 掩体交点释放。 */
          aim: AimRay;
      }
    | { type: "dash"; playerId: string }
    | { type: "loadout"; playerId: string; weaponId: WeaponId; artifactId: ArtifactId; spiritId: SpiritId }
    | { type: "restart"; playerId: string };

/** 快照里的玩家视图（只含每帧会变或渲染需要的字段）。 */
export interface SnapshotPlayer {
    id: string;
    name: string;
    isBot: boolean;
    team: TeamId | null;
    weaponId: WeaponId;
    artifactId: ArtifactId;
    spiritId: SpiritId;
    shield: number;
    colorIndex: number;
    x: number;
    z: number;
    yaw: number;
    pitch: number;
    hp: number;
    alive: boolean;
    respawnIn: number;
    spawnGuard: number;
    dashTime: number;
    fireCooldown: number;
    spiritCooldown: number;
    thunderCooldown: number;
    dashCooldown: number;
    burnTime: number;
    rootTime: number;
    kills: number;
    deaths: number;
}

/** 快照里的飞行物视图。 */
export interface SnapshotBullet {
    id: number;
    ownerId: string;
    kind: ProjectileKind;
    weaponId: WeaponId | null;
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    life: number;
}

/** 交给表现层/网络的浅视图：只含每帧会变的字段，静态配置不重复携带。 */
export interface Snapshot {
    mode: GameModeId;
    time: number;
    timeLeft: number;
    phase: Phase;
    winnerId: string | null;
    winnerName: string;
    winnerTeam: TeamId | null;
    players: SnapshotPlayer[];
    bullets: SnapshotBullet[];
    /** 五行灵器地面区域 / 延迟落石（供渲染与插入表现）。 */
    zones: ZoneState[];
}

/** 把角度收进 (-π, π]。 */
function normalizeAngle(angle: number): number {
    let value = angle;
    while (value > Math.PI) value -= Math.PI * 2;
    while (value <= -Math.PI) value += Math.PI * 2;
    return value;
}

/** 数值夹紧。 */
function clamp(value: number, min: number, max: number): number {
    if (value < min) return min;
    if (value > max) return max;
    return value;
}

/** 把输入移动向量裁进单位圆。 */
function clampMove(x: number, z: number): { x: number; z: number } {
    const length = Math.hypot(x, z);
    if (length > 1) return { x: x / length, z: z / length };
    return { x, z };
}

/** 从原始网络/外部数据解析意图；字段非法返回 null（输入边界校验）。 */
export function parseIntent(raw: unknown): Intent | null {
    if (!raw || typeof raw !== "object") return null;
    const data = raw as Record<string, unknown>;
    const playerId = typeof data.playerId === "string" ? data.playerId : "";
    if (data.type === "dash") return { type: "dash", playerId };
    if (data.type === "restart") return { type: "restart", playerId };
    if (data.type === "loadout") {
        if (!isWeaponId(data.weaponId) || !isArtifactId(data.artifactId) || !isSpiritId(data.spiritId)) return null;
        return {
            type: "loadout",
            playerId,
            weaponId: data.weaponId,
            artifactId: data.artifactId,
            spiritId: data.spiritId,
        };
    }
    if (data.type !== "input") return null;

    const moveX = data.moveX;
    const moveZ = data.moveZ;
    const yaw = data.yaw;
    const pitch = data.pitch;
    const rawAim = data.aim;
    if (
        typeof moveX !== "number" ||
        typeof moveZ !== "number" ||
        typeof yaw !== "number" ||
        typeof pitch !== "number" ||
        !Number.isFinite(moveX) ||
        !Number.isFinite(moveZ) ||
        !Number.isFinite(yaw) ||
        !Number.isFinite(pitch)
    ) {
        return null;
    }
    if (!rawAim || typeof rawAim !== "object") return null;
    const aimData = rawAim as Record<string, unknown>;
    const aimX = aimData.x;
    const aimY = aimData.y;
    const aimZ = aimData.z;
    const aimDx = aimData.dx;
    const aimDy = aimData.dy;
    const aimDz = aimData.dz;
    if (
        typeof aimX !== "number" ||
        typeof aimY !== "number" ||
        typeof aimZ !== "number" ||
        typeof aimDx !== "number" ||
        typeof aimDy !== "number" ||
        typeof aimDz !== "number" ||
        !Number.isFinite(aimX) ||
        !Number.isFinite(aimY) ||
        !Number.isFinite(aimZ) ||
        !Number.isFinite(aimDx) ||
        !Number.isFinite(aimDy) ||
        !Number.isFinite(aimDz) ||
        Math.hypot(aimDx, aimDy, aimDz) < 1e-6
    ) {
        return null;
    }
    return {
        type: "input",
        playerId,
        moveX,
        moveZ,
        yaw,
        pitch,
        fire: data.fire === true,
        spirit: data.spirit === true,
        thunder: data.thunder === true,
        aim: { x: aimX, y: aimY, z: aimZ, dx: aimDx, dy: aimDy, dz: aimDz },
    };
}

/** 按 id 查玩家。 */
function findPlayer(world: World, playerId: string): PlayerState | null {
    for (const player of world.players) {
        if (player.id === playerId) return player;
    }
    return null;
}

/** 两支是否同队（仅 4v4 生效；自由混战所有人互为敌人）。 */
function sameTeam(a: PlayerState, b: PlayerState): boolean {
    return a.team !== null && b.team !== null && a.team === b.team;
}

/**
 * 应用一条意图。
 * 这是**唯一**允许从外部改世界的入口：client / server 都不能直接改 world 字段。
 */
export function applyIntent(world: World, intent: Intent): void {
    const player = findPlayer(world, intent.playerId);
    if (!player) return;

    switch (intent.type) {
        case "input": {
            const move = clampMove(intent.moveX, intent.moveZ);
            player.input.moveX = move.x;
            player.input.moveZ = move.z;
            player.input.fire = intent.fire;
            player.input.spirit = intent.spirit;
            player.input.thunder = intent.thunder;
            player.yaw = normalizeAngle(intent.yaw);
            player.pitch = clamp(intent.pitch, PITCH_MIN, PITCH_MAX);
            const aim = intent.aim;
            const aimLength = Math.hypot(aim.dx, aim.dy, aim.dz);
            player.input.aim =
                aimLength > 1e-6
                    ? { x: aim.x, y: aim.y, z: aim.z, dx: aim.dx / aimLength, dy: aim.dy / aimLength, dz: aim.dz / aimLength }
                    : null;
            return;
        }
        case "dash": {
            if (world.phase === "playing" && player.alive) player.input.dash = true;
            return;
        }
        case "loadout": {
            // 只在阵亡等待重生期间允许更换武器 / 防御法器 / 五行灵器，防止战斗中即时换装
            if (world.phase !== "playing" || player.alive) return;
            if (!isWeaponId(intent.weaponId) || !isArtifactId(intent.artifactId) || !isSpiritId(intent.spiritId)) return;
            player.weaponId = intent.weaponId;
            player.artifactId = intent.artifactId;
            player.spiritId = intent.spiritId;
            return;
        }
        case "restart": {
            if (world.phase === "over") resetRound(world);
            return;
        }
    }
}


/**
 * 推进一个固定步长。
 * 顺序：计时/冷却 → 机器人 AI → 玩家移动 → 玩家分离 → 现有飞行物 → 施放法宝 → 重生 → 胜负。
 */
export function step(world: World, dt: number): void {
    if (world.phase !== "playing") return;

    world.ticks += 1;
    world.time += dt;
    world.timeLeft = Math.max(0, world.timeLeft - dt);

    tickTimers(world, dt);
    updateBots(world);

    for (const player of world.players) movePlayer(world, player, dt);
    separatePlayers(world);
    updateBullets(world, dt);
    updateZones(world, dt);
    updateBurns(world, dt);
    for (const player of world.players) updateCasts(world, player);
    updateRespawns(world, dt);
    checkRoundEnd(world);
}

/** 冷却与保护计时递减。 */
function tickTimers(world: World, dt: number): void {
    for (const player of world.players) {
        player.fireCooldown = Math.max(0, player.fireCooldown - dt);
        player.spiritCooldown = Math.max(0, player.spiritCooldown - dt);
        player.thunderCooldown = Math.max(0, player.thunderCooldown - dt);
        player.dashCooldown = Math.max(0, player.dashCooldown - dt);
        player.spawnGuard = Math.max(0, player.spawnGuard - dt);
        player.rootTime = Math.max(0, player.rootTime - dt);
        player.vineRootLock = Math.max(0, player.vineRootLock - dt);
    }
}

/** 机器人准星射线：从胸口高度指向目标脚下地面（五行灵器落点即目标位置附近）。 */
function botAimAtGround(bot: PlayerState, target: PlayerState): AimRay {
    const dx = target.x - bot.x;
    const dy = GROUND_HIT_Y - 1.45;
    const dz = target.z - bot.z;
    const length = Math.max(Math.hypot(dx, dy, dz), 1e-4);
    return { x: bot.x, y: 1.45, z: bot.z, dx: dx / length, dy: dy / length, dz: dz / length };
}

/**
 * 本地演练用机器人 AI（确定性，不碰 rng，只依赖世界时间与玩家位置）。
 * 在线房间的真人玩家 isBot=false，不会进入这段分支。
 */
function updateBots(world: World): void {
    for (const bot of world.players) {
        if (!bot.isBot) continue;
        if (!bot.alive) {
            bot.input.moveX = 0;
            bot.input.moveZ = 0;
            bot.input.fire = false;
            bot.input.spirit = false;
            bot.input.thunder = false;
            bot.input.dash = false;
            bot.input.aim = null;
            continue;
        }

        // 视线遮挡 + 阵营：只对视线可达的最近敌人出手；无可见敌人时朝最近敌人绕近。
        let visibleTarget: PlayerState | null = null;
        let visibleDistance = Number.POSITIVE_INFINITY;
        let nearestEnemy: PlayerState | null = null;
        let nearestEnemyDistance = Number.POSITIVE_INFINITY;
        for (const other of world.players) {
            if (other.id === bot.id || !other.alive || sameTeam(bot, other)) continue;
            const distance = Math.hypot(other.x - bot.x, other.z - bot.z);
            if (distance < nearestEnemyDistance) {
                nearestEnemyDistance = distance;
                nearestEnemy = other;
            }
            if (
                distance < visibleDistance &&
                hasLineOfSight(bot.x, bot.z, other.x, other.z, world.time, world.mode)
            ) {
                visibleDistance = distance;
                visibleTarget = other;
            }
        }

        if (!visibleTarget) {
            bot.input.fire = false;
            bot.input.spirit = false;
            bot.input.thunder = false;
            bot.input.dash = false;
            bot.input.aim = null;
            if (nearestEnemy) {
                const dxAny = nearestEnemy.x - bot.x;
                const dzAny = nearestEnemy.z - bot.z;
                const distAny = Math.max(Math.hypot(dxAny, dzAny), 0.001);
                const nxAny = dxAny / distAny;
                const nzAny = dzAny / distAny;
                const side = Math.sin(world.time * 0.55 + bot.colorIndex * 1.7) >= 0 ? 1 : -1;
                let mxAny = nxAny - nzAny * side * 0.85;
                let mzAny = nzAny + nxAny * side * 0.85;
                const lenAny = Math.hypot(mxAny, mzAny);
                if (lenAny > 1) {
                    mxAny /= lenAny;
                    mzAny /= lenAny;
                }
                bot.input.moveX = mxAny;
                bot.input.moveZ = mzAny;
                bot.yaw = normalizeAngle(Math.atan2(nxAny, nzAny));
                bot.pitch = 0;
            } else {
                bot.input.moveX = 0;
                bot.input.moveZ = 0;
                bot.yaw += 0.01;
            }
            continue;
        }

        const target = visibleTarget;
        const dx = target.x - bot.x;
        const dz = target.z - bot.z;
        const distance = Math.max(visibleDistance, 0.001);
        const nx = dx / distance;
        const nz = dz / distance;

        const wobble = Math.sin(world.time * 1.9 + bot.colorIndex * 2.3) * 0.07;
        bot.yaw = normalizeAngle(Math.atan2(dx, dz) + wobble);
        bot.pitch = clamp(
            Math.atan2(1.15 - SWORD.muzzleHeight, Math.max(distance, 1.5)) +
                Math.sin(world.time * 2.7 + bot.colorIndex * 1.3) * 0.015,
            PITCH_MIN,
            PITCH_MAX
        );

        let mx = 0;
        let mz = 0;
        if (distance > 10) {
            mx = nx;
            mz = nz;
        } else if (distance < 5.5) {
            mx = -nx;
            mz = -nz;
        } else {
            const side = Math.sin(world.time * 1.1 + bot.colorIndex * 1.9) >= 0 ? 1 : -1;
            mx = -nz * side + nx * 0.15;
            mz = nx * side + nz * 0.15;
        }
        const length = Math.hypot(mx, mz);
        if (length > 1) {
            mx /= length;
            mz /= length;
        }

        bot.input.moveX = mx;
        bot.input.moveZ = mz;
        bot.input.fire = distance < 20;
        // 机器人按当前灵器冷却决定是否按主动键；落点复用指向目标脚下的准星射线
        bot.input.spirit =
            distance > 4 &&
            distance < 18 &&
            bot.spiritCooldown <= 0 &&
            Math.sin(world.time * 0.8 + bot.colorIndex * 1.7) > 0.9;
        bot.input.thunder = false;
        bot.input.dash = false;
        bot.input.aim = botAimAtGround(bot, target);
    }
}

/**
 * 敌我判断：自由混战除自己外都是敌人；4v4 同队不算敌人。
 */
function isEnemy(a: PlayerState, b: PlayerState): boolean {
    return a.id !== b.id && !sameTeam(a, b);
}

/** 青木缚中心定身：敌方玩家站在藤蔓中心且未在锁定时间内时，重置定身与锁定。 */
function checkVineRoot(world: World, player: PlayerState): void {
    if (player.vineRootLock > 0) return;
    for (const zone of world.zones) {
        if (zone.kind !== "vines") continue;
        const owner = findPlayer(world, zone.ownerId);
        if (!owner || !isEnemy(owner, player)) continue;
        if (Math.hypot(player.x - zone.x, player.z - zone.z) > SPIRIT_TUNING.wood.rootRadius) continue;
        player.rootTime = Math.max(player.rootTime, SPIRIT_TUNING.wood.rootSeconds);
        player.vineRootLock = SPIRIT_TUNING.wood.rootLockout;
        return;
    }
}

/**
 * 当前帧的移动速度系数：
 *   - 自身五行水被动 +4%；
 *   - 敌方青木缚 / 玄水寒潮范围内减速，水脉被动减免 30%；自身灵器区域不影响自己；
 *   - 减速取最强的一处，不叠加。
 */
function moveSpeedScale(world: World, player: PlayerState): number {
    let scale = player.spiritId === "water" ? 1 + SPIRIT_TUNING.water.moveBonus : 1;
    let slow = 0;
    for (const zone of world.zones) {
        if (zone.kind !== "vines" && zone.kind !== "ice") continue;
        if (zone.ownerId === player.id) continue;
        const owner = findPlayer(world, zone.ownerId);
        if (!owner || !isEnemy(owner, player)) continue;
        if (Math.hypot(player.x - zone.x, player.z - zone.z) > zone.radius) continue;
        const zoneSlow = zone.kind === "ice" ? SPIRIT_TUNING.water.slow : SPIRIT_TUNING.wood.slow;
        if (zoneSlow > slow) slow = zoneSlow;
    }
    if (slow > 0) {
        const resist = player.spiritId === "water" ? SPIRIT_TUNING.water.slowResist : 0;
        scale *= 1 - slow * (1 - resist);
    }
    return scale;
}

/** 移动单个玩家：御风冲刺优先，其次按输入方向走，最后处理碰撞。 */
function movePlayer(world: World, player: PlayerState, dt: number): void {
    if (!player.alive) {
        player.input.dash = false;
        return;
    }

    checkVineRoot(world, player);
    if (player.rootTime > 0) {
        // 定身 / 击倒：本步不能移动也不能御风，消费掉冲刺边沿避免解锁后补冲
        player.input.dash = false;
        player.dashTime = 0;
        player.dashX = 0;
        player.dashZ = 0;
        return;
    }

    if (player.input.dash) {
        player.input.dash = false;
        if (player.dashCooldown <= 0) {
            let dx = player.input.moveX;
            let dz = player.input.moveZ;
            const length = Math.hypot(dx, dz);
            if (length < 0.1) {
                dx = Math.sin(player.yaw);
                dz = Math.cos(player.yaw);
            } else {
                dx /= length;
                dz /= length;
            }
            player.dashX = dx;
            player.dashZ = dz;
            player.dashTime = DASH.duration;
            player.dashCooldown = DASH.cooldown;
            world.events.push({ type: "dash", playerId: player.id, x: player.x, z: player.z });
        }
    }

    if (player.dashTime > 0) {
        const stepTime = Math.min(dt, player.dashTime);
        player.x += player.dashX * DASH.speed * stepTime;
        player.z += player.dashZ * DASH.speed * stepTime;
        player.dashTime = Math.max(0, player.dashTime - dt);
    } else {
        const speedScale = moveSpeedScale(world, player);
        player.x += player.input.moveX * PLAYER.speed * speedScale * dt;
        player.z += player.input.moveZ * PLAYER.speed * speedScale * dt;
    }

    resolveCollisions(player, world.time, world.mode);
}

/** 把玩家从场地边界、当前模式的掩体（含移动掩体当前位姿）里推出来。 */
function resolveCollisions(player: PlayerState, time: number, mode: GameModeId): void {
    const arena = clampToArena(player.x, player.z, PLAYER.radius, mode);
    player.x = arena.x;
    player.z = arena.z;

    for (const obstacle of obstaclesFor(mode)) {
        const pose = obstaclePose(obstacle, time);
        const dx = player.x - pose.x;
        const dz = player.z - pose.z;
        const distance = Math.hypot(dx, dz);
        const minDistance = obstacle.r + PLAYER.radius;
        if (distance >= minDistance) continue;
        if (distance < 0.0001) {
            player.x = pose.x + minDistance;
            continue;
        }
        const push = minDistance - distance;
        player.x += (dx / distance) * push;
        player.z += (dz / distance) * push;
    }

    const clamped = clampToArena(player.x, player.z, PLAYER.radius, mode);
    player.x = clamped.x;
    player.z = clamped.z;
}

/** 玩家之间软推开，避免叠成一个人。 */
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
            if (distance < 0.0001) {
                a.x -= 0.01;
                b.x += 0.01;
                continue;
            }
            const push = (minDistance - distance) * 0.5;
            const nx = dx / distance;
            const nz = dz / distance;
            a.x -= nx * push;
            a.z -= nz * push;
            b.x += nx * push;
            b.z += nz * push;
        }
    }
    for (const player of world.players) {
        if (player.alive) resolveCollisions(player, world.time, world.mode);
    }
}

/** 线段（XZ 平面）到圆心的最近距离参数 t（0..1）；不相交返回 -1。 */
function segmentCircleT(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    cx: number,
    cz: number,
    radius: number
): number {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const lengthSq = dx * dx + dz * dz;
    if (lengthSq < 1e-8) {
        return Math.hypot(cx - x0, cz - z0) <= radius ? 0 : -1;
    }
    const t = clamp(((cx - x0) * dx + (cz - z0) * dz) / lengthSq, 0, 1);
    const px = x0 + dx * t;
    const pz = z0 + dz * t;
    return Math.hypot(cx - px, cz - pz) <= radius ? t : -1;
}

/**
 * 视线判定：两点（XZ 平面中心线）之间是否有当前模式的任意掩体（含移动掩体当前位姿）遮挡。
 * 掩体高度均高于角色视线高度，因此只需在 XZ 平面做线段与圆柱截面圆求交。
 */
export function hasLineOfSight(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    time: number,
    mode: GameModeId = "ffa"
): boolean {
    for (const obstacle of obstaclesFor(mode)) {
        const pose = obstaclePose(obstacle, time);
        if (segmentCircleT(x0, z0, x1, z1, pose.x, pose.z, obstacle.r) >= 0) return false;
    }
    return true;
}

/** 线段与圆形场地边界的交点参数 t（0..1）；两端都在场内返回 -1。 */
function segmentArenaT(x0: number, z0: number, x1: number, z1: number, radius: number): number {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const a = dx * dx + dz * dz;
    if (a < 1e-8) return -1;
    const b = 2 * (x0 * dx + z0 * dz);
    const c = x0 * x0 + z0 * z0 - radius * radius;
    const disc = b * b - 4 * a * c;
    if (disc < 0) return -1;
    const root = (-b + Math.sqrt(disc)) / (2 * a);
    if (root < 0 || root > 1) return -1;
    return root;
}

/**
 * 推进所有飞行物（扫掠判定，避免 30 Hz 下高速穿透）：
 * 取本步线段 p0→p1，分别与场地边界、地面、当前模式掩体、玩家求最近命中。
 * 飞行物当前只有剑气：按所携带的武器类型结算单体伤害；
 * 4v4 模式下会穿过同队玩家且不会误伤队友。
 */
function updateBullets(world: World, dt: number): void {
    if (world.bullets.length === 0) return;
    const next: BulletState[] = [];
    const arenaRadius = arenaRadiusFor(world.mode);
    const obstacles = obstaclesFor(world.mode);

    for (const bullet of world.bullets) {
        const owner = findPlayer(world, bullet.ownerId);
        const weapon = bullet.weaponId ? WEAPONS[bullet.weaponId] : WEAPONS.qingfeng;
        const collisionRadius = weapon.radius;
        // 金脉被动「庚金锐意」：只提高剑气伤害（不影响灵器主动与天雷）
        let damage = weapon.damage;
        if (owner && owner.spiritId === "metal") damage *= 1 + SPIRIT_TUNING.metal.swordQiBonus;

        const x0 = bullet.x;
        const y0 = bullet.y;
        const z0 = bullet.z;
        const x1 = x0 + bullet.vx * dt;
        const y1 = y0 + bullet.vy * dt;
        const z1 = z0 + bullet.vz * dt;

        let bestT = 2;
        let bestKind: "player" | "obstacle" | "wall" = "wall";
        let bestPlayer: PlayerState | null = null;

        const arenaT = segmentArenaT(x0, z0, x1, z1, arenaRadius);
        if (arenaT >= 0 && arenaT < bestT) {
            bestT = arenaT;
            bestKind = "wall";
        }
        if (y1 <= GROUND_HIT_Y && y0 > GROUND_HIT_Y) {
            const groundT = clamp((y0 - GROUND_HIT_Y) / (y0 - y1), 0, 1);
            if (groundT < bestT) {
                bestT = groundT;
                bestKind = "wall";
            }
        }

        for (const obstacle of obstacles) {
            const pose = obstaclePose(obstacle, world.time);
            const t = segmentCircleT(x0, z0, x1, z1, pose.x, pose.z, obstacle.r + collisionRadius);
            if (t < 0 || t >= bestT) continue;
            const y = y0 + (y1 - y0) * t;
            if (y > obstacle.h) continue;
            bestT = t;
            bestKind = "obstacle";
            bestPlayer = null;
        }

        for (const player of world.players) {
            if (!player.alive || player.id === bullet.ownerId) continue;
            // 4v4：同队玩家不挡己方剑气 / 五行灵器
            if (world.mode === "team4v4" && owner !== null && sameTeam(owner, player)) continue;
            const t = segmentCircleT(x0, z0, x1, z1, player.x, player.z, PLAYER.radius + collisionRadius);
            if (t < 0 || t >= bestT) continue;
            const y = y0 + (y1 - y0) * t;
            if (y < SWORD.hitMinY || y > SWORD.hitMaxY) continue;
            bestT = t;
            bestKind = "player";
            bestPlayer = player;
        }

        if (bestT <= 1) {
            const hx = x0 + (x1 - x0) * bestT;
            const hy = y0 + (y1 - y0) * bestT;
            const hz = z0 + (z1 - z0) * bestT;
            if (bestKind === "player" && bestPlayer) {
                applyDamage(world, bullet.ownerId, bestPlayer, damage, hx, hy, hz);
            } else {
                world.events.push({
                    type: "impact",
                    x: hx,
                    y: hy,
                    z: hz,
                    kind: bestKind === "wall" ? "wall" : "obstacle",
                });
            }
            continue;
        }

        const life = bullet.life - dt;
        if (life <= 0) continue;
        bullet.x = x1;
        bullet.y = y1;
        bullet.z = z1;
        bullet.life = life;
        next.push(bullet);
    }

    world.bullets = next;
}

/** 回血（受木脉被动「生生不息」治疗加成；击杀回血与藤蔓回复共用）。 */
function healPlayer(target: PlayerState, rawHeal: number): void {
    if (!target.alive || rawHeal <= 0) return;
    let value = rawHeal;
    if (target.spiritId === "wood") value *= 1 + SPIRIT_TUNING.wood.healBonus;
    target.hp = Math.min(PLAYER.maxHp, target.hp + value);
}

/** 结算一次伤害：防御法器减伤 → 土脉被动减伤 → 火脉被动对灼烧目标增伤 → 护盾吸收 → 扣血 / 击杀 / 回血。 */
function applyDamage(
    world: World,
    ownerId: string,
    target: PlayerState,
    rawDamage: number,
    x: number,
    y: number,
    z: number,
    isBurnTick = false
): void {
    if (target.spawnGuard > 0) {
        world.events.push({ type: "hit", ownerId, targetId: target.id, x, y, z, damage: 0 });
        return;
    }

    const artifact = ARTIFACTS[target.artifactId] ?? ARTIFACTS.huyu;
    let scaled = rawDamage * artifact.damageScale;
    // 土脉被动「厚土」：与防御法器减伤乘算叠加
    if (target.spiritId === "earth") scaled *= 1 - SPIRIT_TUNING.earth.damageReduction;
    // 火脉被动「焚心」：对处于灼烧状态的敌人造成的伤害提高（灼烧跳伤本身不重复加成）
    const owner = findPlayer(world, ownerId);
    if (!isBurnTick && owner && owner.spiritId === "fire" && target.burnTime > 0 && owner.id !== target.id) {
        scaled *= 1 + SPIRIT_TUNING.fire.burnBonus;
    }
    let damage = Math.max(1, Math.round(scaled));
    const shownDamage = damage;
    if (target.shield > 0) {
        const absorbed = Math.min(target.shield, damage);
        target.shield -= absorbed;
        damage -= absorbed;
    }
    target.hp = Math.max(0, target.hp - damage);
    world.events.push({ type: "hit", ownerId, targetId: target.id, x, y, z, damage: shownDamage });
    if (target.hp > 0) return;

    target.alive = false;
    target.hp = 0;
    target.shield = 0;
    target.respawnIn = PLAYER.respawnSeconds;
    target.deaths += 1;
    target.burnTime = 0;
    target.burnTick = 0;
    target.burnOwnerId = "";
    target.rootTime = 0;
    target.input.moveX = 0;
    target.input.moveZ = 0;
    target.input.fire = false;
    target.input.spirit = false;
    target.input.thunder = false;
    target.input.dash = false;
    target.dashTime = 0;

    const killer = findPlayer(world, ownerId);
    if (killer && killer.id !== target.id) {
        killer.kills += 1;
        const killerArtifact = ARTIFACTS[killer.artifactId] ?? ARTIFACTS.huyu;
        if (killerArtifact.killHeal > 0 && killer.alive) {
            healPlayer(killer, killerArtifact.killHeal);
        }
    }
    world.events.push({
        type: "kill",
        killerId: ownerId,
        killerName: killer ? killer.name : "",
        victimId: target.id,
        victimName: target.name,
        x: target.x,
        z: target.z,
    });
}

/** 计算飞行物出生点与方向（与相机同一套右向量推导）。 */
function castOrigin(
    player: PlayerState,
    yaw: number,
    pitch: number,
    muzzleHeight: number,
    side: number,
    forward: number
): { x: number; y: number; z: number; fx: number; fy: number; fz: number } {
    const cosPitch = Math.cos(pitch);
    const fx = Math.sin(yaw) * cosPitch;
    const fy = Math.sin(pitch);
    const fz = Math.cos(yaw) * cosPitch;
    const rx = -Math.cos(player.yaw);
    const rz = Math.sin(player.yaw);
    return {
        fx,
        fy,
        fz,
        x: player.x + rx * side + fx * forward,
        y: muzzleHeight + fy * forward,
        z: player.z + rz * side + fz * forward,
    };
}

/** 准星射线求交结果：命中地面 / 掩体时的世界坐标。 */
interface AimHit {
    x: number;
    y: number;
    z: number;
}

/**
 * 计算准星射线与地面 / 当前模式掩体（含移动掩体当前位姿）的最近交点。
 * 地面为水平面 y = GROUND_HIT_Y；掩体按高度 h 的有限竖直圆柱（侧面 + 顶面）求交。
 * 射线在 AIM.maxRange 内无交点（指向天空）时返回 null。
 */
function intersectAimRay(world: World, ray: AimRay): AimHit | null {
    const EPS = 1e-4;
    let bestT = AIM.maxRange;
    let hit: AimHit | null = null;

    if (ray.dy < -1e-6) {
        const t = (GROUND_HIT_Y - ray.y) / ray.dy;
        if (t > EPS && t < bestT) {
            bestT = t;
            hit = { x: ray.x + ray.dx * t, y: GROUND_HIT_Y, z: ray.z + ray.dz * t };
        }
    }

    for (const obstacle of obstaclesFor(world.mode)) {
        const pose = obstaclePose(obstacle, world.time);
        const r = obstacle.r;
        const ox = ray.x - pose.x;
        const oz = ray.z - pose.z;
        const a = ray.dx * ray.dx + ray.dz * ray.dz;
        if (a > 1e-8) {
            const b = 2 * (ox * ray.dx + oz * ray.dz);
            const c = ox * ox + oz * oz - r * r;
            const disc = b * b - 4 * a * c;
            if (disc >= 0) {
                const root = Math.sqrt(disc);
                const t1 = (-b - root) / (2 * a);
                const t2 = (-b + root) / (2 * a);
                const entry = t1 > EPS ? t1 : t2;
                if (entry > EPS && entry < bestT) {
                    const y = ray.y + ray.dy * entry;
                    if (y >= 0 && y <= obstacle.h) {
                        bestT = entry;
                        hit = { x: ray.x + ray.dx * entry, y, z: ray.z + ray.dz * entry };
                    }
                }
            }
        }
        // 顶面：竖直射线分量与 y = h 的交点，且落在圆柱截面内
        if (Math.abs(ray.dy) > 1e-6) {
            const t = (obstacle.h - ray.y) / ray.dy;
            if (t > EPS && t < bestT) {
                const px = ray.x + ray.dx * t;
                const pz = ray.z + ray.dz * t;
                const dx = px - pose.x;
                const dz = pz - pose.z;
                if (dx * dx + dz * dz <= r * r) {
                    bestT = t;
                    hit = { x: px, y: obstacle.h, z: pz };
                }
            }
        }
    }
    return hit;
}

/**
 * 求五行灵器 / 天雷落点：优先取准星射线与地面 / 掩体的最近交点；
 * 射线指向天空（无交点）或尚未收到准星射线时，回退到沿水平朝向 fallbackRange 处的地面。
 * 落点 x/z 会夹进当前场地（保留 AIM.clampMargin 边缘）。
 */
function resolveAimTarget(world: World, player: PlayerState, fallbackRange: number): AimHit {
    const ray = player.input.aim;
    const hit = ray ? intersectAimRay(world, ray) : null;
    if (hit) {
        const clamped = clampToArena(hit.x, hit.z, AIM.clampMargin, world.mode);
        return { x: clamped.x, y: hit.y, z: clamped.z };
    }
    const clamped = clampToArena(
        player.x + Math.sin(player.yaw) * fallbackRange,
        player.z + Math.cos(player.yaw) * fallbackRange,
        AIM.clampMargin,
        world.mode
    );
    return { x: clamped.x, y: GROUND_HIT_Y, z: clamped.z };
}

/** 推入一条五行灵器事件（cast = 施法 / 预警；impact = 命中 / 爆裂 / 落地）。 */
function spiritEvent(
    world: World,
    ownerId: string,
    spiritId: SpiritId,
    phase: "cast" | "impact",
    x: number,
    y: number,
    z: number,
    radius: number
): void {
    world.events.push({ type: "spirit", ownerId, spiritId, phase, x, y, z, radius });
}

/** 新建一块地面区域（id 自增；调用方已保证总数未超 MAX_ZONES）。 */
function pushZone(
    world: World,
    kind: ZoneKind,
    ownerId: string,
    x: number,
    z: number,
    radius: number,
    life: number,
    extra: Partial<Omit<ZoneState, "id" | "kind" | "ownerId" | "x" | "z" | "radius" | "life" | "maxLife">> = {}
): ZoneState {
    const zone: ZoneState = {
        id: world.nextZoneId,
        kind,
        ownerId,
        x,
        z,
        radius,
        life,
        maxLife: life,
        remaining: extra.remaining ?? 0,
        damageScale: extra.damageScale ?? 1,
        tick: extra.tick ?? 0,
        affectsAllies: extra.affectsAllies === true,
    };
    world.nextZoneId += 1;
    world.zones.push(zone);
    return zone;
}

/** 区域是否影响某玩家：永远不影响施法者本人；队友仅在 affectsAllies（点燃藤蔓的火区）时受影响。 */
function zoneHitsOwnerSide(owner: PlayerState, target: PlayerState, affectsAllies: boolean): boolean {
    if (target.id === owner.id) return false;
    return !sameTeam(owner, target) || affectsAllies;
}

/** 目标是否与施法者敌对（施法者本人不算敌人）。 */
function isEnemyOf(owner: PlayerState, target: PlayerState): boolean {
    return target.id !== owner.id && !sameTeam(owner, target);
}

/** 给目标附加 / 刷新灼烧（由离火符爆炸与火区周期施加）。 */
function applyBurn(target: PlayerState, ownerId: string, duration: number, interval: number): void {
    if (!target.alive) return;
    const wasBurning = target.burnTime > 0;
    target.burnOwnerId = ownerId;
    target.burnTime = Math.max(target.burnTime, duration);
    if (!wasBurning) target.burnTick = interval;
}

/**
 * 施放五行灵器主动（落点已由准星射线解算并夹进场地）：
 *   金 · 庚金剑阵：斩断范围内藤蔓（金克木），布剑阵依次刺向最近敌人；被火区 / 灼烧削弱（火克金）。
 *   木 · 青木缚：生藤减速 + 中心定身 + 施法者站藤回血。
 *   水 · 玄水寒潮：冰面减速，熄灭重叠火区并清除己方灼烧（水克火）。
 *   火 · 离火符：范围伤害 + 灼烧；点燃藤蔓扩大燃烧范围（木生火），削弱重叠剑阵（火克金）。
 *   土 · 戊土落石：预警后砸落（伤害 / 击退 / 击倒，砸碎冰面，藤蔓缓冲：木克土）。
 */
function castSpirit(world: World, player: PlayerState, spiritId: SpiritId, x: number, y: number, z: number): void {
    switch (spiritId) {
        case "metal": {
            const tuning = SPIRIT_TUNING.metal;
            // 金克木：剑阵斩断重叠的青木缚藤蔓
            for (const zone of world.zones) {
                if (zone.kind !== "vines" || zone.life <= 0) continue;
                if (Math.hypot(zone.x - x, zone.z - z) > tuning.searchRadius + zone.radius) continue;
                zone.life = 0;
                spiritEvent(world, player.id, "metal", "impact", zone.x, 0.6, zone.z, zone.radius);
            }
            // 火克金：落在火区里的剑阵初始即被削弱
            let damageScale = 1;
            for (const zone of world.zones) {
                if (zone.kind !== "fire" || zone.life <= 0) continue;
                if (Math.hypot(zone.x - x, zone.z - z) > zone.radius) continue;
                damageScale = Math.min(damageScale, SPIRIT_TUNING.fire.metalDamageScale);
            }
            pushZone(world, "swordArray", player.id, x, z, tuning.searchRadius, tuning.holdSeconds, {
                remaining: tuning.swords,
                damageScale,
                tick: 0,
            });
            spiritEvent(world, player.id, "metal", "cast", x, y, z, tuning.searchRadius);
            break;
        }
        case "wood": {
            const tuning = SPIRIT_TUNING.wood;
            pushZone(world, "vines", player.id, x, z, tuning.radius, tuning.duration, {
                tick: tuning.regenEvery,
            });
            spiritEvent(world, player.id, "wood", "cast", x, y, z, tuning.radius);
            break;
        }
        case "water": {
            const tuning = SPIRIT_TUNING.water;
            // 水克火：熄灭重叠火区
            for (const zone of world.zones) {
                if (zone.kind !== "fire" || zone.life <= 0) continue;
                if (Math.hypot(zone.x - x, zone.z - z) > tuning.radius + zone.radius) continue;
                zone.life = 0;
                spiritEvent(world, player.id, "water", "impact", zone.x, 0.3, zone.z, zone.radius);
            }
            // 清除范围内己方（含自己）灼烧
            for (const target of world.players) {
                if (!target.alive || target.burnTime <= 0) continue;
                if (!(target.id === player.id || sameTeam(player, target))) continue;
                if (target.id !== player.id && Math.hypot(target.x - x, target.z - z) > tuning.radius) continue;
                target.burnTime = 0;
                target.burnTick = 0;
                target.burnOwnerId = "";
            }
            pushZone(world, "ice", player.id, x, z, tuning.radius, tuning.duration);
            spiritEvent(world, player.id, "water", "cast", x, y, z, tuning.radius);
            break;
        }
        case "fire": {
            const tuning = SPIRIT_TUNING.fire;
            let radius: number = tuning.radius;
            let ignited = false;
            // 木生火：落在青木缚藤蔓上时点燃藤蔓，扩大燃烧范围
            for (const zone of world.zones) {
                if (zone.kind !== "vines" || zone.life <= 0) continue;
                if (Math.hypot(zone.x - x, zone.z - z) > zone.radius) continue;
                zone.life = 0;
                ignited = true;
                radius = Math.max(radius, zone.radius + tuning.vineFireRadiusBonus);
                spiritEvent(world, player.id, "fire", "impact", zone.x, 0.6, zone.z, zone.radius);
            }
            // 火克金：削弱重叠的庚金剑阵
            for (const zone of world.zones) {
                if (zone.kind !== "swordArray" || zone.life <= 0) continue;
                if (Math.hypot(zone.x - x, zone.z - z) > radius) continue;
                zone.damageScale = Math.min(zone.damageScale, tuning.metalDamageScale);
            }
            spiritEvent(world, player.id, "fire", "cast", x, y, z, radius);
            for (const target of world.players) {
                if (!target.alive || !isEnemyOf(player, target)) continue;
                if (Math.hypot(target.x - x, target.z - z) > radius) continue;
                applyDamage(world, player.id, target, tuning.damage, target.x, 1.1, target.z);
                if (target.alive) applyBurn(target, player.id, tuning.burnDuration, tuning.burnInterval);
            }
            pushZone(world, "fire", player.id, x, z, radius, ignited ? tuning.vineFireLife : tuning.zoneLife, {
                tick: tuning.burnInterval,
                affectsAllies: ignited,
            });
            break;
        }
        case "earth": {
            const tuning = SPIRIT_TUNING.earth;
            pushZone(world, "rockfall", player.id, x, z, tuning.radius, tuning.delay, { tick: tuning.delay });
            spiritEvent(world, player.id, "earth", "cast", x, y, z, tuning.radius);
            break;
        }
    }
    // 清掉本帧由相克互动提前结束的区域（新推入的区域仍在寿命内）
    world.zones = world.zones.filter((zone) => zone.life > 0);
}

/** 戊土落石砸落：范围伤害、击退与短暂击倒；砸碎冰面（土克水）；藤蔓内目标受缓冲（木克土）。 */
function resolveRockfall(world: World, owner: PlayerState, zone: ZoneState): void {
    const tuning = SPIRIT_TUNING.earth;
    spiritEvent(world, owner.id, "earth", "impact", zone.x, 0.05, zone.z, zone.radius);
    // 土克水：砸碎重叠冰面
    for (const other of world.zones) {
        if (other.kind !== "ice" || other.life <= 0) continue;
        if (Math.hypot(other.x - zone.x, other.z - zone.z) > tuning.radius + other.radius) continue;
        other.life = 0;
        spiritEvent(world, owner.id, "earth", "impact", other.x, 0.2, other.z, other.radius);
    }
    for (const target of world.players) {
        if (!target.alive || !isEnemyOf(owner, target)) continue;
        const dx = target.x - zone.x;
        const dz = target.z - zone.z;
        const distance = Math.hypot(dx, dz);
        if (distance > tuning.radius) continue;
        // 木克土：站在藤蔓里的目标被缓冲，落石伤害降低
        let cushioned = false;
        for (const other of world.zones) {
            if (other.kind !== "vines" || other.life <= 0) continue;
            if (Math.hypot(target.x - other.x, target.z - other.z) <= other.radius) {
                cushioned = true;
                break;
            }
        }
        const damage = cushioned ? tuning.damage * tuning.vineCushion : tuning.damage;
        applyDamage(world, owner.id, target, damage, target.x, 1.1, target.z);
        if (!target.alive) continue;
        const nx = distance > 0.001 ? dx / distance : 1;
        const nz = distance > 0.001 ? dz / distance : 0;
        target.x += nx * tuning.knockback;
        target.z += nz * tuning.knockback;
        resolveCollisions(target, world.time, world.mode);
        target.rootTime = Math.max(target.rootTime, tuning.knockdown);
        target.dashTime = 0;
        target.dashX = 0;
        target.dashZ = 0;
        target.input.dash = false;
    }
}

/**
 * 推进五行灵器地面区域：
 *   寿命递减；戊土落石到期砸落；火区周期续灼烧；剑阵周期出剑；藤蔓给站在上面的施法者周期回血。
 */
function updateZones(world: World, dt: number): void {
    if (world.zones.length === 0) return;
    for (const zone of [...world.zones]) {
        if (zone.life <= 0) continue;
        zone.life -= dt;
        const owner = findPlayer(world, zone.ownerId);
        if (!owner) {
            zone.life = 0;
            continue;
        }
        if (zone.kind === "rockfall") {
            if (zone.life > 0) continue;
            resolveRockfall(world, owner, zone);
            continue;
        }
        if (zone.life <= 0) continue;
        switch (zone.kind) {
            case "vines": {
                // 木脉主动：施法者站在自己的藤蔓上缓慢回血
                if (owner.alive && Math.hypot(owner.x - zone.x, owner.z - zone.z) <= zone.radius) {
                    zone.tick -= dt;
                    if (zone.tick <= 0) {
                        zone.tick += SPIRIT_TUNING.wood.regenEvery;
                        healPlayer(owner, SPIRIT_TUNING.wood.regenHeal);
                    }
                }
                break;
            }
            case "fire": {
                zone.tick -= dt;
                if (zone.tick > 0) break;
                zone.tick += SPIRIT_TUNING.fire.burnInterval;
                for (const target of world.players) {
                    if (!target.alive || !zoneHitsOwnerSide(owner, target, zone.affectsAllies)) continue;
                    if (Math.hypot(target.x - zone.x, target.z - zone.z) > zone.radius) continue;
                    applyBurn(
                        target,
                        owner.id,
                        SPIRIT_TUNING.fire.burnDuration,
                        SPIRIT_TUNING.fire.burnInterval
                    );
                }
                break;
            }
            case "swordArray": {
                if (zone.remaining <= 0) {
                    zone.life = 0;
                    break;
                }
                zone.tick -= dt;
                if (zone.tick > 0) break;
                // 剑阵：锁定阵内最近的敌人，无敌人时驻留等待
                let target: PlayerState | null = null;
                let bestDistance = Number.POSITIVE_INFINITY;
                for (const other of world.players) {
                    if (!other.alive || !isEnemyOf(owner, other)) continue;
                    const distance = Math.hypot(other.x - zone.x, other.z - zone.z);
                    if (distance > zone.radius || distance >= bestDistance) continue;
                    bestDistance = distance;
                    target = other;
                }
                if (!target) {
                    zone.tick = 0;
                    break;
                }
                // 火克金：被灼烧的目标使剑阵后续伤害降低
                if (target.burnTime > 0) {
                    zone.damageScale = Math.min(zone.damageScale, SPIRIT_TUNING.fire.metalDamageScale);
                }
                const damage = SPIRIT_TUNING.metal.damage * zone.damageScale;
                spiritEvent(world, owner.id, "metal", "impact", target.x, 1.1, target.z, 0.8);
                applyDamage(world, owner.id, target, damage, target.x, 1.1, target.z);
                zone.remaining -= 1;
                zone.tick = SPIRIT_TUNING.metal.strikeInterval;
                if (zone.remaining <= 0) zone.life = 0;
                break;
            }
            case "ice":
                break;
        }
    }
    world.zones = world.zones.filter((zone) => zone.life > 0);
}

/** 推进灼烧状态：到期自然熄灭，按间隔造成跳伤（跳伤本身不吃火脉被动增伤）。 */
function updateBurns(world: World, dt: number): void {
    for (const player of world.players) {
        if (!player.alive) {
            player.burnTime = 0;
            player.burnTick = 0;
            continue;
        }
        if (player.burnTime <= 0) {
            player.burnTick = 0;
            continue;
        }
        player.burnTime = Math.max(0, player.burnTime - dt);
        player.burnTick -= dt;
        if (player.burnTick <= 0) {
            player.burnTick += SPIRIT_TUNING.fire.burnInterval;
            applyDamage(
                world,
                player.burnOwnerId,
                player,
                SPIRIT_TUNING.fire.burnTickDamage,
                player.x,
                1.35,
                player.z,
                true
            );
        }
        if (player.burnTime <= 0) {
            player.burnTick = 0;
            player.burnOwnerId = "";
        }
    }
}

/** 存活玩家按住对应输入且冷却归零时，施放当前武器剑气 / 五行灵器主动 / 天雷诀。 */
function updateCasts(world: World, player: PlayerState): void {
    if (!player.alive) return;

    // 剑气：按当前武器表（拂云 / 镇岳 / 流光），每扳机可发多发
    if (player.input.fire && player.fireCooldown <= 0 && world.bullets.length < MAX_BULLETS) {
        const weapon = WEAPONS[player.weaponId] ?? WEAPONS.qingfeng;
        let first: { x: number; y: number; z: number; vx: number; vy: number; vz: number } | null = null;
        const count = Math.max(1, weapon.count);
        for (let i = 0; i < count; i += 1) {
            if (world.bullets.length >= MAX_BULLETS) break;
            const yawOffset = count > 1 ? (i - (count - 1) / 2) * weapon.spread : 0;
            const origin = castOrigin(
                player,
                player.yaw + yawOffset,
                0, // 剑气只沿水平面飞行：强制俯仰为 0（不随视角低头 / 抬头射向地面或天空）
                SWORD.muzzleHeight,
                SWORD.muzzleSide,
                SWORD.muzzleForward
            );
            const vx = origin.fx * weapon.speed;
            const vy = origin.fy * weapon.speed;
            const vz = origin.fz * weapon.speed;
            world.bullets.push({
                id: world.nextBulletId,
                ownerId: player.id,
                kind: "sword",
                weaponId: weapon.id,
                x: origin.x,
                y: origin.y,
                z: origin.z,
                vx,
                vy,
                vz,
                life: weapon.life,
            });
            world.nextBulletId += 1;
            if (!first) first = { x: origin.x, y: origin.y, z: origin.z, vx, vy, vz };
        }
        if (first) {
            player.fireCooldown = weapon.cooldown * (player.isBot ? 2.8 : 1);
            world.events.push({
                type: "shot",
                ownerId: player.id,
                kind: "sword",
                weaponId: weapon.id,
                x: first.x,
                y: first.y,
                z: first.z,
                vx: first.vx,
                vy: first.vy,
                vz: first.vz,
            });
        }
    }

    // 五行灵器主动：按右键 / 1 键，在准星射线与地面 / 掩体的交点处施放
    if (player.input.spirit && player.spiritCooldown <= 0 && world.zones.length < MAX_ZONES) {
        const spiritId = player.spiritId;
        const tuning = SPIRIT_TUNING[spiritId];
        const target = resolveAimTarget(world, player, tuning.fallbackRange);
        player.spiritCooldown = tuning.cooldown * (player.isBot ? BOT_SPIRIT_COOLDOWN_SCALE : 1);
        castSpirit(world, player, spiritId, target.x, target.y, target.z);
    }

    // 天雷诀：按 Q / 2 键，在准星射线与地面 / 掩体的交点处落雷，瞬间范围伤害
    if (player.input.thunder && player.thunderCooldown <= 0) {
        const target = resolveAimTarget(world, player, THUNDER.fallbackRange);
        player.thunderCooldown = THUNDER.cooldown;
        world.events.push({ type: "thunder", ownerId: player.id, x: target.x, z: target.z, radius: THUNDER.radius });
        for (const other of world.players) {
            if (!other.alive || other.id === player.id) continue;
            if (world.mode === "team4v4" && sameTeam(player, other)) continue;
            if (Math.hypot(other.x - target.x, other.z - target.z) > THUNDER.radius) continue;
            applyDamage(world, player.id, other, THUNDER.damage, other.x, 1.1, other.z);
        }
    }
}

/** 阵亡玩家倒计时结束自动重生（按模式 / 队伍选点，并按当前防御法器重置护盾）。 */
function updateRespawns(world: World, dt: number): void {
    for (const player of world.players) {
        if (player.alive) continue;
        player.respawnIn = Math.max(0, player.respawnIn - dt);
        if (player.respawnIn > 0) continue;

        const spot = pickRespawnPoint(world, player);
        player.x = spot.x;
        player.z = spot.z;
        player.hp = PLAYER.maxHp;
        player.alive = true;
        player.shield = (ARTIFACTS[player.artifactId] ?? ARTIFACTS.huyu).shield;
        player.spawnGuard = PLAYER.spawnGuard;
        player.fireCooldown = 0;
        player.spiritCooldown = 0;
        player.thunderCooldown = 0;
        player.dashCooldown = 0;
        player.dashTime = 0;
        player.burnTime = 0;
        player.burnTick = 0;
        player.burnOwnerId = "";
        player.rootTime = 0;
        player.vineRootLock = 0;
        player.pitch = 0;
        player.yaw = Math.atan2(-spot.x, -spot.z);
        player.input.moveX = 0;
        player.input.moveZ = 0;
        player.input.fire = false;
        player.input.spirit = false;
        player.input.thunder = false;
        player.input.dash = false;
        player.input.aim = null;
        world.events.push({ type: "respawn", playerId: player.id, x: spot.x, z: spot.z });
    }
}

/** 从当前模式 / 队伍出生点里挑一个离存活敌人最远的点（固定顺序，不消耗 rng）。 */
function pickRespawnPoint(world: World, player: PlayerState): { x: number; z: number } {
    const points = spawnPointsFor(world.mode, player.team);
    let best = points[0];
    let bestScore = -1;
    for (const point of points) {
        let nearest = Number.POSITIVE_INFINITY;
        for (const other of world.players) {
            if (!other.alive) continue;
            if (world.mode === "team4v4" && sameTeam(player, other)) continue;
            const distance = Math.hypot(other.x - point.x, other.z - point.z);
            if (distance < nearest) nearest = distance;
        }
        if (nearest > bestScore) {
            bestScore = nearest;
            best = point;
        }
    }
    return { x: best.x, z: best.z };
}

/** 胜负判定：自由混战按个人击败；4v4 按队伍累计击败（达到目标或时间到）。 */
function checkRoundEnd(world: World): void {
    if (world.phase !== "playing") return;
    const mode = MODE_CONFIGS[world.mode];

    if (mode.teamMode) {
        let killsA = 0;
        let killsB = 0;
        for (const player of world.players) {
            if (player.team === "A") killsA += player.kills;
            else if (player.team === "B") killsB += player.kills;
        }
        const reachedLimit = killsA >= mode.killsToWin || killsB >= mode.killsToWin;
        if (!reachedLimit && world.timeLeft > 0) return;

        world.phase = "over";
        const winnerTeam: TeamId | null = killsA > killsB ? "A" : killsB > killsA ? "B" : null;
        world.winnerTeam = winnerTeam;
        world.winnerId = null;
        world.winnerName = winnerTeam === null ? "" : `${winnerTeam} 队`;
        world.events.push({ type: "end", winnerId: null, winnerName: world.winnerName, winnerTeam });
        return;
    }

    let leader: PlayerState | null = null;
    for (const player of world.players) {
        if (!leader) {
            leader = player;
            continue;
        }
        if (player.kills > leader.kills || (player.kills === leader.kills && player.deaths < leader.deaths)) {
            leader = player;
        }
    }

    const reachedLimit = world.players.some((player) => player.kills >= mode.killsToWin);
    if (!reachedLimit && world.timeLeft > 0) return;

    world.phase = "over";
    const hasWinner = leader !== null && leader.kills > 0;
    world.winnerTeam = null;
    world.winnerId = hasWinner ? leader!.id : null;
    world.winnerName = hasWinner ? leader!.name : "";
    world.events.push({ type: "end", winnerId: world.winnerId, winnerName: world.winnerName, winnerTeam: null });
}

/** 取走本帧事件并清空；调用方（client 做特效 / server 广播）负责转发。 */
export function drainEvents(world: World): GameEvent[] {
    if (world.events.length === 0) return [];
    const events = world.events;
    world.events = [];
    return events;
}

/** 浅视图：拷贝可变子对象，避免调用方持有 world 内部引用。 */
export function snapshot(world: World): Snapshot {
    return {
        mode: world.mode,
        time: world.time,
        timeLeft: world.timeLeft,
        phase: world.phase,
        winnerId: world.winnerId,
        winnerName: world.winnerName,
        winnerTeam: world.winnerTeam,
        players: world.players.map((player) => ({
            id: player.id,
            name: player.name,
            isBot: player.isBot,
            team: player.team,
            weaponId: player.weaponId,
            artifactId: player.artifactId,
            spiritId: player.spiritId,
            shield: player.shield,
            colorIndex: player.colorIndex,
            x: player.x,
            z: player.z,
            yaw: player.yaw,
            pitch: player.pitch,
            hp: player.hp,
            alive: player.alive,
            respawnIn: player.respawnIn,
            spawnGuard: player.spawnGuard,
            dashTime: player.dashTime,
            fireCooldown: player.fireCooldown,
            spiritCooldown: player.spiritCooldown,
            thunderCooldown: player.thunderCooldown,
            dashCooldown: player.dashCooldown,
            burnTime: player.burnTime,
            rootTime: player.rootTime,
            kills: player.kills,
            deaths: player.deaths,
        })),
        bullets: world.bullets.map((bullet) => ({
            id: bullet.id,
            ownerId: bullet.ownerId,
            kind: bullet.kind,
            weaponId: bullet.weaponId,
            x: bullet.x,
            y: bullet.y,
            z: bullet.z,
            vx: bullet.vx,
            vy: bullet.vy,
            vz: bullet.vz,
            life: bullet.life,
        })),
        zones: world.zones.map((zone) => ({ ...zone })),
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
        mode: world.mode,
        rng: world.rng.state,
        time: Math.round(world.time * 1e6),
        timeLeft: Math.round(world.timeLeft * 1e6),
        phase: world.phase,
        winnerId: world.winnerId,
        winnerName: world.winnerName,
        winnerTeam: world.winnerTeam,
        players: world.players,
        bullets: world.bullets,
        zones: world.zones,
        nextBulletId: world.nextBulletId,
        nextZoneId: world.nextZoneId,
        ticks: world.ticks,
    });

    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}
