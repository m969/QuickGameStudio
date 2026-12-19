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
 * 禁令（TEMPLATE-SPEC §3）：不引 three / DOM / Math.random / Date / async。
 * 时间只能由调用方通过 step(world, dt) 传入。
 */
import {
    ARENA_RADIUS,
    BOLT,
    DASH,
    KILLS_TO_WIN,
    OBSTACLES,
    PITCH_MAX,
    PITCH_MIN,
    PLAYER,
} from "./config.ts";
import { resetRound, type BulletState, type GameEvent, type Phase, type PlayerState, type World } from "./world.ts";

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
          ads: boolean;
      }
    | { type: "dash"; playerId: string }
    | { type: "restart"; playerId: string };

/** 快照里的玩家视图（只含每帧会变或渲染需要的字段）。 */
export interface SnapshotPlayer {
    id: string;
    name: string;
    isBot: boolean;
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
    kills: number;
    deaths: number;
}

/** 快照里的子弹视图。 */
export interface SnapshotBullet {
    id: number;
    ownerId: string;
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
    time: number;
    timeLeft: number;
    phase: Phase;
    winnerId: string | null;
    winnerName: string;
    players: SnapshotPlayer[];
    bullets: SnapshotBullet[];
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
    if (data.type !== "input") return null;

    const moveX = data.moveX;
    const moveZ = data.moveZ;
    const yaw = data.yaw;
    const pitch = data.pitch;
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
    return {
        type: "input",
        playerId,
        moveX,
        moveZ,
        yaw,
        pitch,
        fire: data.fire === true,
        ads: data.ads === true,
    };
}

/** 按 id 查玩家。 */
function findPlayer(world: World, playerId: string): PlayerState | null {
    for (const player of world.players) {
        if (player.id === playerId) return player;
    }
    return null;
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
            player.input.ads = intent.ads;
            player.yaw = normalizeAngle(intent.yaw);
            player.pitch = clamp(intent.pitch, PITCH_MIN, PITCH_MAX);
            return;
        }
        case "dash": {
            if (world.phase === "playing" && player.alive) player.input.dash = true;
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
 * 顺序：计时/冷却 → 机器人 AI → 玩家移动 → 玩家分离 → 现有子弹 → 开火 → 重生 → 胜负。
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
    for (const player of world.players) updateFire(world, player);
    updateRespawns(world, dt);
    checkRoundEnd(world);
}

/** 冷却与保护计时递减。 */
function tickTimers(world: World, dt: number): void {
    for (const player of world.players) {
        player.fireCooldown = Math.max(0, player.fireCooldown - dt);
        player.dashCooldown = Math.max(0, player.dashCooldown - dt);
        player.spawnGuard = Math.max(0, player.spawnGuard - dt);
    }
}

/**
 * 本地演练用机器人 AI（确定性，不碰 rng，只依赖世界时间）。
 * 在线房间的真人玩家 isBot=false，不会进入这段分支。
 */
function updateBots(world: World): void {
    for (const bot of world.players) {
        if (!bot.isBot) continue;
        if (!bot.alive) {
            bot.input.moveX = 0;
            bot.input.moveZ = 0;
            bot.input.fire = false;
            bot.input.dash = false;
            continue;
        }

        let target: PlayerState | null = null;
        let nearest = Number.POSITIVE_INFINITY;
        for (const other of world.players) {
            if (other.id === bot.id || !other.alive) continue;
            const distance = Math.hypot(other.x - bot.x, other.z - bot.z);
            if (distance < nearest) {
                nearest = distance;
                target = other;
            }
        }

        if (!target) {
            bot.input.moveX = 0;
            bot.input.moveZ = 0;
            bot.input.fire = false;
            bot.input.dash = false;
            bot.yaw += 0.01;
            continue;
        }

        const dx = target.x - bot.x;
        const dz = target.z - bot.z;
        const distance = Math.max(nearest, 0.001);
        const nx = dx / distance;
        const nz = dz / distance;

        // 瞄准带一点正弦摆动，避免机器人枪枪爆头（约 ±4°）
        const wobble = Math.sin(world.time * 1.9 + bot.colorIndex * 2.3) * 0.07;
        bot.yaw = normalizeAngle(Math.atan2(dx, dz) + wobble);
        bot.pitch = clamp(
            Math.atan2(1.15 - BOLT.muzzleHeight, Math.max(distance, 1.5)) +
                Math.sin(world.time * 2.7 + bot.colorIndex * 1.3) * 0.015,
            PITCH_MIN,
            PITCH_MAX
        );

        // 走位：远则压近，近则后撤，中距离绕圈横向拉扯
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
        bot.input.ads = false;
        bot.input.fire = distance < 20;
        bot.input.dash = false;
    }
}

/** 移动单个玩家：冲刺优先，其次按输入方向走，最后处理碰撞。 */
function movePlayer(world: World, player: PlayerState, dt: number): void {
    if (!player.alive) {
        player.input.dash = false;
        return;
    }

    // 冲刺：请求只在冷却结束时生效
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
        const step = Math.min(dt, player.dashTime);
        player.x += player.dashX * DASH.speed * step;
        player.z += player.dashZ * DASH.speed * step;
        player.dashTime = Math.max(0, player.dashTime - dt);
    } else {
        const speed = PLAYER.speed * (player.input.ads ? PLAYER.adsSpeedScale : 1);
        player.x += player.input.moveX * speed * dt;
        player.z += player.input.moveZ * speed * dt;
    }

    resolveCollisions(player);
}

/** 把玩家从场地边界、掩体里推出来。 */
function resolveCollisions(player: PlayerState): void {
    const arena = clampArena(player.x, player.z, PLAYER.radius);
    player.x = arena.x;
    player.z = arena.z;

    for (const obstacle of OBSTACLES) {
        const dx = player.x - obstacle.x;
        const dz = player.z - obstacle.z;
        const distance = Math.hypot(dx, dz);
        const minDistance = obstacle.r + PLAYER.radius;
        if (distance >= minDistance) continue;
        if (distance < 0.0001) {
            // 完全重合时沿 +X 推出，保证确定性
            player.x = obstacle.x + minDistance;
            continue;
        }
        const push = minDistance - distance;
        player.x += (dx / distance) * push;
        player.z += (dz / distance) * push;
    }

    const clamped = clampArena(player.x, player.z, PLAYER.radius);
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
        if (player.alive) resolveCollisions(player);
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
 * 推进所有子弹（扫掠判定，避免 30Hz 高速穿透）：
 * 取本步线段 p0→p1，分别与场地边界、地面、掩体、玩家求最近命中。
 */
function updateBullets(world: World, dt: number): void {
    if (world.bullets.length === 0) return;
    const next: BulletState[] = [];

    for (const bullet of world.bullets) {
        const x0 = bullet.x;
        const y0 = bullet.y;
        const z0 = bullet.z;
        const x1 = x0 + bullet.vx * dt;
        const y1 = y0 + bullet.vy * dt;
        const z1 = z0 + bullet.vz * dt;

        let bestT = 2;
        let bestKind: "player" | "obstacle" | "wall" = "wall";
        let bestPlayer: PlayerState | null = null;

        // 场地边界墙
        const arenaT = segmentArenaT(x0, z0, x1, z1, ARENA_RADIUS);
        if (arenaT >= 0 && arenaT < bestT) {
            bestT = arenaT;
            bestKind = "wall";
        }
        // 地面
        if (y1 <= 0.05 && y0 > 0.05) {
            const groundT = clamp((y0 - 0.05) / (y0 - y1), 0, 1);
            if (groundT < bestT) {
                bestT = groundT;
                bestKind = "wall";
            }
        }

        // 掩体（圆柱：XZ 圆 + 高度）
        for (const obstacle of OBSTACLES) {
            const t = segmentCircleT(x0, z0, x1, z1, obstacle.x, obstacle.z, obstacle.r + BOLT.radius);
            if (t < 0 || t >= bestT) continue;
            const y = y0 + (y1 - y0) * t;
            if (y > obstacle.h) continue;
            bestT = t;
            bestKind = "obstacle";
            bestPlayer = null;
        }

        // 玩家（圆柱命中体积）
        for (const player of world.players) {
            if (!player.alive || player.id === bullet.ownerId) continue;
            const t = segmentCircleT(x0, z0, x1, z1, player.x, player.z, PLAYER.radius + BOLT.radius);
            if (t < 0 || t >= bestT) continue;
            const y = y0 + (y1 - y0) * t;
            if (y < BOLT.hitMinY || y > BOLT.hitMaxY) continue;
            bestT = t;
            bestKind = "player";
            bestPlayer = player;
        }

        if (bestKind === "player" && bestPlayer) {
            const hx = x0 + (x1 - x0) * bestT;
            const hy = y0 + (y1 - y0) * bestT;
            const hz = z0 + (z1 - z0) * bestT;
            applyBoltHit(world, bullet.ownerId, bestPlayer, hx, hy, hz);
            continue;
        }
        if (bestT <= 1) {
            const hx = x0 + (x1 - x0) * bestT;
            const hy = y0 + (y1 - y0) * bestT;
            const hz = z0 + (z1 - z0) * bestT;
            world.events.push({ type: "impact", x: hx, y: hy, z: hz, kind: bestKind === "wall" ? "wall" : "obstacle" });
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

/** 结算一次子弹命中：扣血 / 击杀 / 重生保护减伤。 */
function applyBoltHit(world: World, ownerId: string, target: PlayerState, x: number, y: number, z: number): void {
    if (target.spawnGuard > 0) {
        world.events.push({ type: "hit", ownerId, targetId: target.id, x, y, z, damage: 0 });
        return;
    }

    target.hp = Math.max(0, target.hp - BOLT.damage);
    world.events.push({ type: "hit", ownerId, targetId: target.id, x, y, z, damage: BOLT.damage });
    if (target.hp > 0) return;

    target.alive = false;
    target.hp = 0;
    target.respawnIn = PLAYER.respawnSeconds;
    target.deaths += 1;
    target.input.moveX = 0;
    target.input.moveZ = 0;
    target.input.fire = false;
    target.input.dash = false;
    target.dashTime = 0;

    const killer = findPlayer(world, ownerId);
    if (killer && killer.id !== target.id) killer.kills += 1;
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

/** 存活玩家按住开火且冷却归零时发射能量弹。 */
function updateFire(world: World, player: PlayerState): void {
    if (!player.alive || !player.input.fire) return;
    if (player.fireCooldown > 0) return;
    if (world.bullets.length >= BOLT.maxCount) return;

    const cosPitch = Math.cos(player.pitch);
    const fx = Math.sin(player.yaw) * cosPitch;
    const fy = Math.sin(player.pitch);
    const fz = Math.cos(player.yaw) * cosPitch;
    // 屏幕右侧向量（与镜头公式同一推导）：(-cos yaw, 0, sin yaw)
    const rx = -Math.cos(player.yaw);
    const rz = Math.sin(player.yaw);

    const x = player.x + rx * BOLT.muzzleSide + fx * BOLT.muzzleForward;
    const y = BOLT.muzzleHeight + fy * BOLT.muzzleForward;
    const z = player.z + rz * BOLT.muzzleSide + fz * BOLT.muzzleForward;
    const vx = fx * BOLT.speed;
    const vy = fy * BOLT.speed;
    const vz = fz * BOLT.speed;

    world.bullets.push({
        id: world.nextBulletId,
        ownerId: player.id,
        x,
        y,
        z,
        vx,
        vy,
        vz,
        life: BOLT.life,
    });
    world.nextBulletId += 1;
    // 机器人射速放慢，给真人留反应窗口
    player.fireCooldown = BOLT.fireCooldown * (player.isBot ? 2.8 : 1);
    world.events.push({ type: "shot", ownerId: player.id, x, y, z, vx, vy, vz });
}

/** 阵亡玩家倒计时结束自动重生。 */
function updateRespawns(world: World, dt: number): void {
    for (const player of world.players) {
        if (player.alive) continue;
        player.respawnIn = Math.max(0, player.respawnIn - dt);
        if (player.respawnIn > 0) continue;

        // 用固定顺序挑一个远离存活玩家的出生点（不消耗 rng，保证可复现）
        const spot = pickBotSpawn(world);
        player.x = spot.x;
        player.z = spot.z;
        player.hp = PLAYER.maxHp;
        player.alive = true;
        player.spawnGuard = PLAYER.spawnGuard;
        player.fireCooldown = 0;
        player.dashCooldown = 0;
        player.dashTime = 0;
        player.pitch = 0;
        player.yaw = Math.atan2(-spot.x, -spot.z);
        player.input.moveX = 0;
        player.input.moveZ = 0;
        player.input.fire = false;
        player.input.ads = false;
        player.input.dash = false;
        world.events.push({ type: "respawn", playerId: player.id, x: spot.x, z: spot.z });
    }
}

/** 从出生点里挑一个离存活玩家最远的点（固定顺序，不消耗 rng，保证可复现）。 */
function pickBotSpawn(world: World): { x: number; z: number } {
    let best = { x: 0, z: 0 };
    let bestScore = -1;
    for (let i = 0; i < PLAYER.spawnCount; i += 1) {
        const angle = (i * Math.PI * 2) / PLAYER.spawnCount;
        const point = { x: Math.cos(angle) * PLAYER.spawnRadius, z: Math.sin(angle) * PLAYER.spawnRadius };
        let nearest = Number.POSITIVE_INFINITY;
        for (const other of world.players) {
            if (!other.alive) continue;
            const distance = Math.hypot(other.x - point.x, other.z - point.z);
            if (distance < nearest) nearest = distance;
        }
        if (nearest > bestScore) {
            bestScore = nearest;
            best = point;
        }
    }
    return best;
}

/** 胜负判定：达到击败数或时间耗尽。 */
function checkRoundEnd(world: World): void {
    if (world.phase !== "playing") return;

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

    const reachedLimit = world.players.some((player) => player.kills >= KILLS_TO_WIN);
    if (!reachedLimit && world.timeLeft > 0) return;

    world.phase = "over";
    const hasWinner = leader !== null && leader.kills > 0;
    world.winnerId = hasWinner ? leader!.id : null;
    world.winnerName = hasWinner ? leader!.name : "";
    world.events.push({ type: "end", winnerId: world.winnerId, winnerName: world.winnerName });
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
            x: player.x,
            z: player.z,
            yaw: player.yaw,
            pitch: player.pitch,
            hp: player.hp,
            alive: player.alive,
            respawnIn: player.respawnIn,
            spawnGuard: player.spawnGuard,
            dashTime: player.dashTime,
            kills: player.kills,
            deaths: player.deaths,
        })),
        bullets: world.bullets.map((bullet) => ({
            id: bullet.id,
            ownerId: bullet.ownerId,
            x: bullet.x,
            y: bullet.y,
            z: bullet.z,
            vx: bullet.vx,
            vy: bullet.vy,
            vz: bullet.vz,
            life: bullet.life,
        })),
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
        bullets: world.bullets,
        nextBulletId: world.nextBulletId,
        ticks: world.ticks,
    });

    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

/** 把坐标夹进圆形场地。 */
function clampArena(x: number, z: number, radius: number): { x: number; z: number } {
    const limit = ARENA_RADIUS - radius;
    const distance = Math.hypot(x, z);
    if (distance <= limit || distance === 0) return { x, z };
    const scale = limit / distance;
    return { x: x * scale, z: z * scale };
}
