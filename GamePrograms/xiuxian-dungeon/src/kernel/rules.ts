/**
 * kernel · 战斗推进
 *
 * 定位：五层架构里唯一"世界会变化"的地方。入口分工：
 *   applyIntent  外部意图（移动 / 技能 / 重开）
 *   step         固定步长推进：玩家、普攻、Boss 状态机、胜负
 *   drainEvents  取走本帧事件（表现层据此放飘字与特效）
 *   snapshot     给表现层/联机的浅视图
 *   hashState    逐 tick 摘要
 *
 * 战斗数值的取舍：技能在 applyIntent 里**立即结算**（动作游戏的手感要求按键即出伤害），
 * Boss 的冲撞走"前摇 → 冲刺 → 硬直"状态机，判定用 Boss 的实际位置而不是预警条。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three / DOM / Math.random / Date / async。
 */
import { AUTO_ATTACK, BOSS, BOSS_SKILLS, BOSS_STATS, PLAYER, ROUND_SECONDS, SKILLS } from "./config.ts";
import {
    canBeHit,
    clampToArena,
    distance,
    inCone,
    resetWorld,
    type BossAction,
    type GameEvent,
    type HazardState,
    type PlayerState,
    type Vec2,
    type World,
} from "./world.ts";

/** 外部意图。必须是可 JSON 序列化的普通对象，且带 type 字段。 */
export type Intent =
    | { type: "move"; x: number; z: number }
    | { type: "skill"; slot: number; facing?: number }
    | { type: "restart" };

/** 交给表现层/联机的浅视图。 */
export interface Snapshot {
    phase: World["phase"];
    time: number;
    timeLeft: number;
    players: PlayerState[];
    boss: {
        x: number;
        z: number;
        facing: number;
        hp: number;
        maxHp: number;
        action: BossAction["kind"];
        /** 前摇/冲刺剩余比例 0..1，供渲染层做收缩动画。 */
        actionRatio: number;
    };
    hazards: HazardState[];
}

/** 暴击概率与倍率（用 world.rng，保证可复现）。 */
const CRIT_CHANCE = 0.08;
const CRIT_MULTIPLIER = 1.6;

/**
 * 应用一条意图。
 * 移动只写入意图（由 step 消费）；技能立即结算——按键就出伤害，动作游戏不能等下一帧。
 */
export function applyIntent(world: World, intent: Intent, playerId = "p1"): void {
    const player = world.players.find((p) => p.id === playerId);
    if (!player) return;

    switch (intent.type) {
        case "move": {
            // 归一化：斜着走不该更快。零向量表示停手。
            const length = Math.hypot(intent.x, intent.z);
            player.moveX = length > 0.001 ? intent.x / length : 0;
            player.moveZ = length > 0.001 ? intent.z / length : 0;
            if (length > 0.001) player.facing = Math.atan2(player.moveX, player.moveZ);
            return;
        }
        case "skill": {
            if (world.phase !== "fighting" || !player.alive) return;
            castSkill(world, player, intent.slot, intent.facing);
            return;
        }
        case "restart": {
            resetWorld(world, 0);
            world.events.push({ type: "restart" });
            return;
        }
    }
}

/**
 * 推进一个固定步长。
 * 顺序：计时 → 玩家（冷却/移动/普攻）→ Boss 状态机 → 胜负。
 */
export function step(world: World, dt: number): void {
    if (world.phase !== "fighting") return;

    world.ticks += 1;
    world.time += dt;
    world.timeLeft = Math.max(0, world.timeLeft - dt);

    for (const player of world.players) advancePlayer(world, player, dt);
    advanceBoss(world, dt);

    if (world.boss.hp <= 0) {
        world.boss.hp = 0;
        world.phase = "victory";
        world.events.push({ type: "victory" });
        return;
    }
    // 空房间（刚创建、还没人加入）不算团灭。
    if (world.players.length > 0 && world.players.every((p) => !p.alive)) {
        world.phase = "defeat";
        world.events.push({ type: "defeat" });
        return;
    }
    if (world.timeLeft === 0) {
        world.phase = "defeat";
        world.events.push({ type: "defeat" });
    }
}

/** 取走本帧事件并清空。 */
export function drainEvents(world: World): GameEvent[] {
    if (world.events.length === 0) return [];
    const events = world.events;
    world.events = [];
    return events;
}

/** 浅视图：拷贝可变子对象，避免调用方持有 world 内部引用。 */
export function snapshot(world: World): Snapshot {
    const action = world.boss.action;
    const total =
        action.kind === "warmup"
            ? BOSS_SKILLS[0].warmup
            : action.kind === "dash"
              ? BOSS_SKILLS[0].active
              : action.kind === "recover"
                ? BOSS_STATS.recover
                : 1.6;

    return {
        phase: world.phase,
        time: world.time,
        timeLeft: world.timeLeft,
        players: world.players.map((p) => ({ ...p, cds: [...p.cds] })),
        boss: {
            x: world.boss.x,
            z: world.boss.z,
            facing: world.boss.facing,
            hp: world.boss.hp,
            maxHp: world.boss.maxHp,
            action: action.kind,
            actionRatio: Math.min(Math.max(action.timer / total, 0), 1),
        },
        hazards: world.hazards.map((h) => ({ ...h })),
    };
}

/** 状态摘要（FNV-1a 32 位）。浮点统一取 1e-3，避免末位抖动。 */
export function hashState(world: World): string {
    const round = (value: number): number => Math.round(value * 1e3);
    const text = JSON.stringify({
        seed: world.seed,
        rng: world.rng.state,
        phase: world.phase,
        time: round(world.time),
        timeLeft: round(world.timeLeft),
        players: world.players.map((p) => ({
            id: p.id,
            x: round(p.x),
            z: round(p.z),
            hp: round(p.hp),
            alive: p.alive,
            cds: p.cds.map(round),
        })),
        boss: {
            x: round(world.boss.x),
            z: round(world.boss.z),
            hp: round(world.boss.hp),
            action: world.boss.action,
        },
        hazards: world.hazards.map((h) => ({ id: h.id, warmup: round(h.warmup) })),
        ticks: world.ticks,
    });

    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

/** 玩家每帧：冷却递减 → 位移 → 自动普攻。 */
function advancePlayer(world: World, player: PlayerState, dt: number): void {
    player.invuln = Math.max(0, player.invuln - dt);
    player.autoCd = Math.max(0, player.autoCd - dt);
    for (let i = 0; i < player.cds.length; i += 1) {
        player.cds[i] = Math.max(0, player.cds[i] - dt);
    }

    if (!player.alive) return;

    movePlayer(world, player, dt);

    // 自动普攻：距离够近就自己挥，玩家只需要专注走位和技能。
    if (player.autoCd <= 0) {
        const gap = distance(player.x, player.z, world.boss.x, world.boss.z);
        if (gap <= AUTO_ATTACK.range + BOSS.radius) {
            player.autoCd = AUTO_ATTACK.interval;
            damageBoss(world, player, AUTO_ATTACK.multiplier);
        }
    }
}

/** 位移：按意图移动、夹进场地、并且不与 Boss 重叠（推开而不是穿过去）。 */
function movePlayer(world: World, player: PlayerState, dt: number): void {
    if (player.moveX === 0 && player.moveZ === 0) return;

    const next = clampToArena(player.x + player.moveX * PLAYER.speed * dt, player.z + player.moveZ * PLAYER.speed * dt, PLAYER.radius);

    // 与 Boss 的圆形碰撞：把玩家推到接触点外，避免"站在 Boss 身体里"。
    const minGap = PLAYER.radius + BOSS.radius;
    const gap = distance(next.x, next.z, world.boss.x, world.boss.z);
    if (gap < minGap) {
        const nx = (next.x - world.boss.x) / (gap || 1);
        const nz = (next.z - world.boss.z) / (gap || 1);
        player.x = world.boss.x + nx * minGap;
        player.z = world.boss.z + nz * minGap;
        return;
    }

    player.x = next.x;
    player.z = next.z;
}

/** 施放主动技能：校验冷却 → 立即生效 → 起 CD。 */
function castSkill(world: World, player: PlayerState, slot: number, facing?: number): void {
    const skill = SKILLS[slot];
    if (!skill) return;
    if (player.cds[slot] > 0) return;

    // 朝向优先级：显式传入 > 最近的敌人 > 当前朝向。
    // 自动瞄准是动作小游戏的标配——玩家该操心走位，不该操心剑指哪边。
    const angle = facing ?? aimAtBoss(world, player) ?? player.facing;
    player.facing = angle;
    player.cds[slot] = skill.cd;
    world.events.push({ type: "cast", playerId: player.id, skill: skill.id, x: player.x, z: player.z, angle });

    if (skill.kind === "dash") {
        // 御剑：沿朝向位移，位移期间无敌，路径上的 Boss 也吃伤害。
        player.invuln = skill.invuln ?? 0;
        const next = clampToArena(player.x + Math.sin(angle) * skill.reach, player.z + Math.cos(angle) * skill.reach, PLAYER.radius);
        const hitsBoss = inCone(
            player.x,
            player.z,
            angle,
            skill.reach,
            0.7,
            Math.PI,
            world.boss.x,
            world.boss.z,
            BOSS.radius
        );
        player.x = next.x;
        player.z = next.z;
        if (hitsBoss) damageBoss(world, player, skill.multiplier);
        return;
    }

    if (skill.kind === "line") {
        const hitsBoss = inCone(
            player.x,
            player.z,
            angle,
            skill.reach,
            skill.width ?? 1,
            Math.PI / 4,
            world.boss.x,
            world.boss.z,
            BOSS.radius
        );
        if (hitsBoss) damageBoss(world, player, skill.multiplier);
        return;
    }

    // circle：以自身为圆心
    if (distance(player.x, player.z, world.boss.x, world.boss.z) <= skill.reach + BOSS.radius) {
        damageBoss(world, player, skill.multiplier);
    }
}

/** 对 Boss 造成伤害（含暴击），产出飘字事件。 */
function damageBoss(world: World, player: PlayerState, multiplier: number): void {
    const crit = world.rng.state % 100 < CRIT_CHANCE * 100;
    // 用 rng 推进一步，保证"同种子同结果"。
    world.rng.state = (Math.imul(world.rng.state, 1664525) + 1013904223) >>> 0;

    const amount = Math.round(player.realm.atk * multiplier * (crit ? CRIT_MULTIPLIER : 1));
    world.boss.hp = Math.max(0, world.boss.hp - amount);
    world.events.push({ type: "hit", x: world.boss.x, z: world.boss.z, amount, crit, target: "boss" });
}

/**
 * Boss 状态机：待机 → 前摇（地面预警）→ 冲刺 → 硬直 → 待机。
 *
 * 前摇时就锁定朝向：玩家看到预警条指向哪，就知道往哪边闪，不能追着人拐弯。
 */
function advanceBoss(world: World, dt: number): void {
    const boss = world.boss;
    for (const id of Object.keys(boss.cds)) {
        boss.cds[id] = Math.max(0, boss.cds[id] ?? 0) - dt;
    }

    const action = boss.action;

    if (action.kind === "idle") {
        // 待机时缓慢靠近玩家，避免远程站桩无风险。
        const target = pickTarget(world);
        if (target) {
            const gap = distance(boss.x, boss.z, target.x, target.z);
            if (gap > BOSS.radius + PLAYER.radius + 0.8) {
                const nx = (target.x - boss.x) / (gap || 1);
                const nz = (target.z - boss.z) / (gap || 1);
                const next = clampToArena(boss.x + nx * BOSS.speed * dt, boss.z + nz * BOSS.speed * dt, BOSS.radius);
                boss.x = next.x;
                boss.z = next.z;
                boss.facing = Math.atan2(nx, nz);
            }
        }

        action.timer -= dt;
        if (action.timer > 0) return;

        const skill = BOSS_SKILLS[0];
        if ((boss.cds[skill.id] ?? 0) > 0) {
            action.timer = 0.4;
            return;
        }

        // 进前摇：锁定方向 + 生成地面预警
        const angle = target ? Math.atan2(target.x - boss.x, target.z - boss.z) : boss.facing;
        boss.facing = angle;
        boss.action = { kind: "warmup", skill: skill.id, timer: skill.warmup, angle };
        boss.cds[skill.id] = skill.cd;

        world.hazards.push({
            id: world.nextHazardId,
            kind: "charge",
            x: boss.x,
            z: boss.z,
            angle,
            length: skill.length,
            halfWidth: skill.halfWidth,
            warmup: skill.warmup,
            warmupTotal: skill.warmup,
            resolved: false,
        });
        world.nextHazardId += 1;
        world.events.push({ type: "bossWarmup", skill: skill.id, x: boss.x, z: boss.z, angle });
        return;
    }

    if (action.kind === "warmup") {
        action.timer -= dt;
        for (const hazard of world.hazards) hazard.warmup = Math.max(0, hazard.warmup - dt);

        if (action.timer > 0) return;

        // 前摇结束：预警撤掉，开始冲刺
        world.hazards = [];
        boss.action = { kind: "dash", skill: action.skill, timer: BOSS_SKILLS[0].active, angle: action.angle, travelled: 0, hitPlayers: [] };
        world.events.push({ type: "bossDash", x: boss.x, z: boss.z });
        return;
    }

    if (action.kind === "dash") {
        const skill = BOSS_SKILLS[0];
        const stepLength = skill.speed * dt;
        const next = clampToArena(
            boss.x + Math.sin(action.angle) * stepLength,
            boss.z + Math.cos(action.angle) * stepLength,
            BOSS.radius
        );
        boss.x = next.x;
        boss.z = next.z;
        action.travelled += stepLength;
        action.timer -= dt;
        boss.facing = action.angle;

        // 冲刺期间撞到人就打一次：同一次冲刺里每个玩家只吃一发（之前漏了这个判断，一撞就秒）。
        for (const player of world.players) {
            if (!canBeHit(player)) continue;
            if (action.hitPlayers.includes(player.id)) continue;

            const gap = distance(boss.x, boss.z, player.x, player.z);
            if (gap > BOSS.radius + PLAYER.radius) continue;

            hitPlayer(world, player, skill.damage, action.angle, skill.knockback);
            action.hitPlayers.push(player.id);
        }

        if (action.timer <= 0 || action.travelled >= skill.length) {
            boss.action = { kind: "recover", timer: BOSS_STATS.recover };
        }
        return;
    }

    // recover
    action.timer -= dt;
    if (action.timer <= 0) {
        boss.action = { kind: "idle", timer: 1.6 };
    }
}

/** 面向 Boss 的角度（技能自动瞄准用）；Boss 已死时返回 null。 */
function aimAtBoss(world: World, player: PlayerState): number | null {
    if (world.boss.hp <= 0) return null;
    return Math.atan2(world.boss.x - player.x, world.boss.z - player.z);
}

/** 选一个活着的玩家当目标（联机时挑最近的）。 */
function pickTarget(world: World): PlayerState | null {
    let best: PlayerState | null = null;
    let bestGap = Infinity;

    for (const player of world.players) {
        if (!player.alive) continue;
        const gap = distance(player.x, player.z, world.boss.x, world.boss.z);
        if (gap < bestGap) {
            bestGap = gap;
            best = player;
        }
    }

    return best;
}

/** 对玩家造成伤害：扣血、击退、可能阵亡。 */
function hitPlayer(world: World, player: PlayerState, amount: number, angle: number, knockback: number): void {
    player.hp = Math.max(0, player.hp - amount);
    world.events.push({ type: "hit", x: player.x, z: player.z, amount, crit: false, target: "player" });

    if (knockback > 0) {
        const next = clampToArena(
            player.x + Math.sin(angle) * knockback,
            player.z + Math.cos(angle) * knockback,
            PLAYER.radius
        );
        player.x = next.x;
        player.z = next.z;
    }

    if (player.hp <= 0 && player.alive) {
        player.alive = false;
        world.events.push({ type: "playerDown", playerId: player.id });
    }
}

/** 供表现层用的技能表（与内核同源，避免两边条目错位）。 */
export { SKILLS };

/** 玩家的移动意图清零（松手时调用）。 */
export function stopPlayer(world: World, playerId = "p1"): void {
    const player = world.players.find((p) => p.id === playerId);
    if (!player) return;
    player.moveX = 0;
    player.moveZ = 0;
}

/** 兼容：把 Vec2 直接当移动意图。 */
export function moveTo(world: World, point: Vec2, playerId = "p1"): void {
    applyIntent(world, { type: "move", x: point.x, z: point.z }, playerId);
}

/** 剩余时间与场地半径给表现层。 */
export const ROUND_LIMIT = ROUND_SECONDS;
