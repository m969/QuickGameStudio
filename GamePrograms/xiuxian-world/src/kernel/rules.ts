/**
 * kernel · 规则推进
 *
 * 定位：五层架构里唯一"世界会变化"的地方。入口分工：
 *   applyIntent  外部意图写入世界（唯一的写入口）
 *   step         按固定步长推进一帧规则（玩家、妖物、掉落、复活）
 *   drainEvents  取走本帧产出的一次性事件
 *   snapshot     单个观察者的浅视图（模板契约入口）
 *   snapshotFor  按观察者裁剪的浅视图（网络快照 / AOI 用）
 *   hashState    逐 tick 摘要，用于复现对拍
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three / DOM / Math.random / Date / async。
 * 时间只能由调用方通过 step(world, dt) 传入；随机只来自 world.rng。
 */
import {
    AOI_RADIUS,
    DROP_LIFETIME,
    PLAYER_ATTACK_INTERVAL,
    PLAYER_ATTACK_RANGE,
    PLAYER_RADIUS,
    PLAYER_REGEN_DELAY,
    PLAYER_REGEN_RATE,
    PLAYER_SPEED,
    PICKUP_RADIUS,
    RESPAWN_DELAY,
} from "./config.ts";
import { clampToBounds, distance2D, resolvePosition } from "./collision.ts";
import type { SkillDef } from "./content.ts";
import { getMonsterDef } from "./content.ts";
import { equipItem, unequipSlot, useConsumable } from "./inventory.ts";
import { acceptQuest, onMonsterKilled, turnInQuest } from "./quests.ts";
import { grantExp, grantItems } from "./rewards.ts";
import { expToNextFor } from "./stats.ts";
import { respawnMonster, type GameEvent, type MonsterState, type PlayerState, type World } from "./world.ts";
import { rngNext, rngRange } from "./rng.ts";

/** 外部意图。必须是可 JSON 序列化的普通对象，且带 type 字段。 */
export type Intent =
    | { type: "steer"; x: number; z: number }
    | { type: "moveTo"; x: number; z: number }
    | { type: "target"; entityId: number; chase: boolean }
    | { type: "clearTarget" }
    | { type: "useSkill"; skillId: string }
    | { type: "acceptQuest"; questId: string }
    | { type: "turnInQuest"; questId: string }
    | { type: "equipItem"; itemId: string }
    | { type: "unequipSlot"; slot: "weapon" | "armor" }
    | { type: "useItem"; itemId: string };

/** 其它玩家可见的公开字段。 */
export interface PlayerPublicView {
    id: string;
    name: string;
    x: number;
    z: number;
    heading: number;
    hp: number;
    maxHp: number;
    realmIndex: number;
    alive: boolean;
}

/** 自己可见的完整字段。 */
export interface SelfView extends PlayerPublicView {
    exp: number;
    expToNext: number;
    respawnIn: number;
    atk: number;
    inventory: { itemId: string; count: number }[];
    equipment: { weapon: string | null; armor: string | null };
    quests: {
        active: { questId: string; killProgress: number[]; readyNotified: boolean } | null;
        completed: string[];
    };
    cooldowns: Record<string, number>;
    targetId: number | null;
}

/** 妖物在快照里的视图。 */
export interface MonsterView {
    id: number;
    typeId: string;
    x: number;
    z: number;
    hp: number;
    maxHp: number;
    alive: boolean;
    targetId: string | null;
}

/** 掉落物在快照里的视图。 */
export interface DropView {
    id: number;
    itemId: string;
    count: number;
    x: number;
    z: number;
}

/** 交给表现层/网络的浅视图：不含静态内容表与事件。 */
export interface Snapshot {
    tick: number;
    time: number;
    self: SelfView;
    players: PlayerPublicView[];
    monsters: MonsterView[];
    drops: DropView[];
}

/** 判断是不是有限数字（输入校验用）。 */
function isFiniteNumber(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

/**
 * 把网络收到的未知 JSON 校验成 Intent；不合法返回 null。
 * 只校验结构，数值范围由 applyIntent 统一裁剪，规则层不信任任何客户端输入。
 */
export function parseIntent(raw: unknown): Intent | null {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const data = raw as Record<string, unknown>;

    switch (data.type) {
        case "steer":
            if (!isFiniteNumber(data.x) || !isFiniteNumber(data.z)) return null;
            return { type: "steer", x: data.x, z: data.z };
        case "moveTo":
            if (!isFiniteNumber(data.x) || !isFiniteNumber(data.z)) return null;
            return { type: "moveTo", x: data.x, z: data.z };
        case "target":
            if (!isFiniteNumber(data.entityId) || typeof data.chase !== "boolean") return null;
            return { type: "target", entityId: data.entityId, chase: data.chase };
        case "clearTarget":
            return { type: "clearTarget" };
        case "useSkill":
            if (typeof data.skillId !== "string") return null;
            return { type: "useSkill", skillId: data.skillId };
        case "acceptQuest":
            if (typeof data.questId !== "string") return null;
            return { type: "acceptQuest", questId: data.questId };
        case "turnInQuest":
            if (typeof data.questId !== "string") return null;
            return { type: "turnInQuest", questId: data.questId };
        case "equipItem":
            if (typeof data.itemId !== "string") return null;
            return { type: "equipItem", itemId: data.itemId };
        case "unequipSlot":
            if (data.slot !== "weapon" && data.slot !== "armor") return null;
            return { type: "unequipSlot", slot: data.slot };
        case "useItem":
            if (typeof data.itemId !== "string") return null;
            return { type: "useItem", itemId: data.itemId };
        default:
            return null;
    }
}

/** 把输入分量裁到 [-1, 1]。 */
function clampUnit(value: number): number {
    if (value > 1) return 1;
    if (value < -1) return -1;
    return value;
}

/**
 * 应用一条意图。
 * 这是**唯一**允许从外部改世界的入口：client 直接调它（本地模式），server 收到 POST 后调它（联机模式）。
 */
export function applyIntent(world: World, playerId: string, intent: Intent): void {
    const player = world.players[playerId];
    // 断线后迟到的输入直接忽略：这是外部输入边界，不是对内部状态的防御。
    if (!player) return;

    switch (intent.type) {
        case "steer": {
            if (!Number.isFinite(intent.x) || !Number.isFinite(intent.z)) return;
            let x = clampUnit(intent.x);
            let z = clampUnit(intent.z);
            const length = Math.hypot(x, z);
            if (length > 1) {
                x /= length;
                z /= length;
            }
            player.input.steerX = x;
            player.input.steerZ = z;
            // 有方向键输入时取消点地与自动追击，避免两套输入互相拉扯。
            if (length > 0.001) {
                player.input.moveTarget = null;
                player.input.autoChase = false;
            }
            return;
        }
        case "moveTo": {
            if (!player.alive) return;
            if (!Number.isFinite(intent.x) || !Number.isFinite(intent.z)) return;
            const point = clampToBounds(intent.x, intent.z, PLAYER_RADIUS, world.content.zone);
            player.input.moveTarget = point;
            player.input.autoChase = false;
            return;
        }
        case "target": {
            const monster = findMonster(world, intent.entityId);
            if (!monster) return;
            player.targetId = monster.id;
            player.input.autoChase = intent.chase;
            if (intent.chase) player.input.moveTarget = null;
            return;
        }
        case "clearTarget":
            player.targetId = null;
            player.input.autoChase = false;
            return;
        case "useSkill":
            castSkill(world, player, intent.skillId);
            return;
        case "acceptQuest": {
            const result = acceptQuest(world, player, intent.questId);
            if (!result.ok) pushNotice(world, player, result.reason);
            return;
        }
        case "turnInQuest": {
            const result = turnInQuest(world, player, intent.questId);
            if (!result.ok) pushNotice(world, player, result.reason);
            return;
        }
        case "equipItem": {
            const result = equipItem(world.content, player, intent.itemId);
            if (!result.ok) pushNotice(world, player, result.reason);
            return;
        }
        case "unequipSlot": {
            const result = unequipSlot(world.content, player, intent.slot);
            if (!result.ok) pushNotice(world, player, result.reason);
            return;
        }
        case "useItem": {
            const result = useConsumable(world.content, player, intent.itemId);
            if (!result.ok) {
                pushNotice(world, player, result.reason);
                return;
            }
            world.events.push({ type: "heal", x: player.x, z: player.z, amount: result.amount ?? 0, actorId: player.id });
            return;
        }
    }
}

/** 产出 personal notice 事件（右侧日志展示）。 */
function pushNotice(world: World, player: PlayerState, text: string | undefined): void {
    if (!text) return;
    world.events.push({ type: "notice", playerId: player.id, text });
}

/** 按实体号找妖物。 */
function findMonster(world: World, id: number): MonsterState | null {
    for (const monster of world.monsters) {
        if (monster.id === id) return monster;
    }
    return null;
}

/**
 * 推进一个固定步长。
 * 顺序固定：玩家冷却与复活 → 玩家移动与普攻 → 妖物 AI → 掉落物过期与拾取。
 */
export function step(world: World, dt: number): void {
    world.ticks += 1;
    world.time += dt;

    for (const id of Object.keys(world.players)) {
        const player = world.players[id];
        for (const skillId of Object.keys(player.cooldowns)) {
            player.cooldowns[skillId] = Math.max(0, player.cooldowns[skillId] - dt);
        }
        player.attackCooldown = Math.max(0, player.attackCooldown - dt);
        player.combatCooldown = Math.max(0, player.combatCooldown - dt);

        if (!player.alive) {
            player.respawnIn = Math.max(0, player.respawnIn - dt);
            if (player.respawnIn <= 0) respawnPlayer(world, player);
            continue;
        }

        // 脱战一段时间后缓慢回血，降低长距离跑图与连续作战的挫败感。
        if (player.combatCooldown <= 0 && player.hp < player.maxHp) {
            player.hp = Math.min(player.maxHp, player.hp + player.maxHp * PLAYER_REGEN_RATE * dt);
        }

        movePlayer(world, player, dt);
        tryAutoAttack(world, player);
    }

    for (const monster of world.monsters) {
        updateMonster(world, monster, dt);
    }
    separateMonsters(world);

    updateDrops(world);
}

/** 玩家移动：方向键 > 自动追击 > 点地移动；都不做惯性。 */
function movePlayer(world: World, player: PlayerState, dt: number): void {
    const input = player.input;

    if (input.autoChase) {
        const target = player.targetId === null ? null : findMonster(world, player.targetId);
        if (!target || !target.alive) {
            input.autoChase = false;
            player.targetId = null;
        }
    }

    const steerLength = Math.hypot(input.steerX, input.steerZ);
    if (steerLength > 0.001) {
        const ux = input.steerX / steerLength;
        const uz = input.steerZ / steerLength;
        movePlayerBy(world, player, ux * PLAYER_SPEED * dt, uz * PLAYER_SPEED * dt);
        player.heading = Math.atan2(ux, uz);
        return;
    }

    if (input.autoChase && player.targetId !== null) {
        const target = findMonster(world, player.targetId);
        if (!target) return;
        const dx = target.x - player.x;
        const dz = target.z - player.z;
        const distance = Math.hypot(dx, dz);
        if (distance <= PLAYER_ATTACK_RANGE) {
            player.heading = Math.atan2(dx, dz);
            return;
        }
        const stepLength = Math.min(PLAYER_SPEED * dt, distance - (PLAYER_ATTACK_RANGE - 0.25));
        if (stepLength <= 0) return;
        movePlayerBy(world, player, (dx / distance) * stepLength, (dz / distance) * stepLength);
        player.heading = Math.atan2(dx, dz);
        return;
    }

    if (input.moveTarget) {
        const dx = input.moveTarget.x - player.x;
        const dz = input.moveTarget.z - player.z;
        const distance = Math.hypot(dx, dz);
        if (distance <= 0.15) {
            input.moveTarget = null;
            return;
        }
        const stepLength = Math.min(PLAYER_SPEED * dt, distance);
        movePlayerBy(world, player, (dx / distance) * stepLength, (dz / distance) * stepLength);
        player.heading = Math.atan2(dx, dz);
        if (stepLength >= distance - 1e-6) input.moveTarget = null;
    }
}

/** 按位移移动并做碰撞解算。 */
function movePlayerBy(world: World, player: PlayerState, dx: number, dz: number): void {
    const resolved = resolvePosition(player.x + dx, player.z + dz, PLAYER_RADIUS, world.content.zone);
    player.x = resolved.x;
    player.z = resolved.z;
}

/** 自动普攻：选中目标且在射程内时按固定间隔出手。 */
function tryAutoAttack(world: World, player: PlayerState): void {
    if (player.targetId === null) return;
    const monster = findMonster(world, player.targetId);
    if (!monster || !monster.alive) {
        player.targetId = null;
        player.input.autoChase = false;
        return;
    }
    const dx = monster.x - player.x;
    const dz = monster.z - player.z;
    const distance = Math.hypot(dx, dz);
    if (distance > PLAYER_ATTACK_RANGE) return;
    if (player.attackCooldown > 0) return;

    player.heading = Math.atan2(dx, dz);
    player.attackCooldown = PLAYER_ATTACK_INTERVAL;
    player.combatCooldown = PLAYER_REGEN_DELAY;
    const damage = Math.max(1, Math.round(player.atk * rngRange(world.rng, 0.9, 1.1)));
    world.events.push({
        type: "attack",
        actorId: player.id,
        x: player.x,
        z: player.z,
        heading: player.heading,
        targetId: monster.id,
    });
    strikeMonster(world, player, monster, damage);
}

/** 施放技能：校验存活、冷却与目标/治疗条件，成功才进入冷却。 */
function castSkill(world: World, player: PlayerState, skillId: string): void {
    if (!player.alive) {
        pushNotice(world, player, "魂未归位，无法施法");
        return;
    }
    const skill: SkillDef | undefined = world.content.skills.skills.find((entry) => entry.id === skillId);
    if (!skill) return;

    const remaining = player.cooldowns[skill.id] ?? 0;
    if (remaining > 0) {
        pushNotice(world, player, `${skill.name}冷却中（${remaining.toFixed(1)} 秒）`);
        return;
    }

    if (skill.kind === "damage") {
        const picked = pickSkillTarget(world, player, skill);
        if (!picked.ok) {
            pushNotice(world, player, picked.reason);
            return;
        }
        const target = picked.target;
        const dx = target.x - player.x;
        const dz = target.z - player.z;
        player.heading = Math.atan2(dx, dz);
        player.cooldowns[skill.id] = skill.cooldown;
        player.combatCooldown = PLAYER_REGEN_DELAY;
        world.events.push({
            type: "skillCast",
            actorId: player.id,
            skillId: skill.id,
            x: player.x,
            z: player.z,
            heading: player.heading,
            targetX: target.x,
            targetZ: target.z,
        });
        const damage = Math.max(1, Math.round(player.atk * skill.damageMul * rngRange(world.rng, 0.92, 1.08)));
        strikeMonster(world, player, target, damage);
        return;
    }

    const actual = Math.min(player.maxHp - player.hp, Math.round(player.maxHp * skill.healRatio));
    if (actual <= 0) {
        pushNotice(world, player, "气血充盈，无需回春");
        return;
    }
    player.hp += actual;
    player.cooldowns[skill.id] = skill.cooldown;
    world.events.push({
        type: "skillCast",
        actorId: player.id,
        skillId: skill.id,
        x: player.x,
        z: player.z,
        heading: player.heading,
        targetX: player.x,
        targetZ: player.z,
    });
    world.events.push({ type: "heal", x: player.x, z: player.z, amount: actual, actorId: player.id });
}

/** 为伤害技能挑选目标：优先选中目标，其次射程内最近的妖物。 */
function pickSkillTarget(
    world: World,
    player: PlayerState,
    skill: Extract<SkillDef, { kind: "damage" }>
): { ok: true; target: MonsterState } | { ok: false; reason: string } {
    if (player.targetId !== null) {
        const selected = findMonster(world, player.targetId);
        if (selected && selected.alive) {
            if (distance2D(player.x, player.z, selected.x, selected.z) > skill.castRange) {
                return { ok: false, reason: "目标超出施法距离" };
            }
            return { ok: true, target: selected };
        }
    }

    let best: MonsterState | null = null;
    let bestDistance = skill.castRange;
    for (const monster of world.monsters) {
        if (!monster.alive) continue;
        const distance = distance2D(player.x, player.z, monster.x, monster.z);
        if (distance <= bestDistance) {
            best = monster;
            bestDistance = distance;
        }
    }
    if (!best) return { ok: false, reason: "施法范围内没有目标" };
    return { ok: true, target: best };
}

/** 对妖物造成伤害；归零时结算死亡（修为、掉落、任务进度）。 */
function strikeMonster(world: World, player: PlayerState, monster: MonsterState, amount: number): void {
    if (!monster.alive) return;
    monster.hp = Math.max(0, monster.hp - amount);
    monster.lastHitBy = player.id;
    if (monster.targetId === null) {
        monster.targetId = player.id;
        // 刚被偷袭时给半秒反应时间，不立刻反击。
        monster.attackCooldown = Math.max(monster.attackCooldown, 0.5);
    }
    world.events.push({ type: "damage", x: monster.x, z: monster.z, amount, target: "monster", targetId: monster.id });

    if (monster.hp <= 0) handleMonsterDeath(world, monster, player);
}

/** 妖物死亡：置死亡状态与刷新计时，发修为、掷掉落表、推进击杀类任务。 */
function handleMonsterDeath(world: World, monster: MonsterState, killer: PlayerState): void {
    const def = getMonsterDef(world.content, monster.typeId);
    monster.alive = false;
    monster.respawnIn = def.respawn;
    monster.targetId = null;
    monster.attackCooldown = 0;

    world.events.push({ type: "monsterDied", x: monster.x, z: monster.z, monsterTypeId: monster.typeId });
    grantExp(world, killer, def.exp);

    for (const entry of def.loot) {
        if (rngNext(world.rng) > entry.chance) continue;
        const count = Math.floor(rngRange(world.rng, entry.min, entry.max + 1));
        if (count <= 0) continue;
        world.drops.push({
            id: world.nextEntityId++,
            itemId: entry.itemId,
            count,
            x: monster.x + rngRange(world.rng, -0.6, 0.6),
            z: monster.z + rngRange(world.rng, -0.6, 0.6),
            expireAt: world.time + DROP_LIFETIME,
        });
    }

    onMonsterKilled(world, killer, monster.typeId);
}

/** 妖物攻击玩家：扣血，归零则陨落并进入复活倒计时。 */
function hurtPlayer(world: World, monster: MonsterState, player: PlayerState, amount: number): void {
    if (!player.alive) return;
    player.hp = Math.max(0, player.hp - amount);
    player.combatCooldown = PLAYER_REGEN_DELAY;
    world.events.push({ type: "damage", x: player.x, z: player.z, amount, target: "player", targetId: player.id });

    if (player.hp > 0) return;
    player.alive = false;
    player.respawnIn = RESPAWN_DELAY;
    player.input = { steerX: 0, steerZ: 0, moveTarget: null, autoChase: false };
    player.targetId = null;
    monster.targetId = null;
    world.events.push({ type: "playerDied", playerId: player.id, x: player.x, z: player.z });
}

/** 玩家复活：回出生点、满血、清空输入与目标。 */
function respawnPlayer(world: World, player: PlayerState): void {
    const spawn = world.content.zone.spawn;
    player.x = spawn.x;
    player.z = spawn.z;
    player.heading = 0;
    player.hp = player.maxHp;
    player.alive = true;
    player.respawnIn = 0;
    player.input = { steerX: 0, steerZ: 0, moveTarget: null, autoChase: false };
    player.targetId = null;
    player.attackCooldown = 0;
    world.events.push({ type: "playerRespawned", playerId: player.id, x: player.x, z: player.z });
}

/** 妖物每帧 AI：死亡刷新 / 验证仇恨 / 索敌 / 追击与攻击 / 脱战回家。 */
function updateMonster(world: World, monster: MonsterState, dt: number): void {
    if (!monster.alive) {
        monster.respawnIn -= dt;
        if (monster.respawnIn <= 0) respawnMonster(world, monster);
        return;
    }

    const def = getMonsterDef(world.content, monster.typeId);
    monster.attackCooldown = Math.max(0, monster.attackCooldown - dt);

    let target: PlayerState | null = monster.targetId === null ? null : world.players[monster.targetId] ?? null;
    if (target) {
        const tooFarFromMonster = distance2D(monster.x, monster.z, target.x, target.z) > def.aggroRange * 1.8;
        const tooFarFromHome = distance2D(monster.x, monster.z, monster.homeX, monster.homeZ) > def.leashRange;
        if (!target.alive || tooFarFromMonster || tooFarFromHome) {
            target = null;
            monster.targetId = null;
        }
    }

    if (!target) {
        let best: PlayerState | null = null;
        let bestDistance = def.aggroRange;
        for (const id of Object.keys(world.players)) {
            const candidate = world.players[id];
            if (!candidate.alive) continue;
            const distance = distance2D(monster.x, monster.z, candidate.x, candidate.z);
            if (distance <= bestDistance) {
                best = candidate;
                bestDistance = distance;
            }
        }
        if (best) {
            target = best;
            monster.targetId = best.id;
            // 刚发现玩家时给半秒起步时间，避免贴脸零帧出手。
            monster.attackCooldown = Math.max(monster.attackCooldown, 0.5);
        }
    }

    if (!target) {
        const homeDistance = distance2D(monster.x, monster.z, monster.homeX, monster.homeZ);
        if (homeDistance > 0.5) {
            const stepLength = Math.min(def.speed * 0.8 * dt, homeDistance);
            const resolved = resolvePosition(
                monster.x + ((monster.homeX - monster.x) / homeDistance) * stepLength,
                monster.z + ((monster.homeZ - monster.z) / homeDistance) * stepLength,
                def.radius,
                world.content.zone
            );
            monster.x = resolved.x;
            monster.z = resolved.z;
        } else if (monster.hp < monster.maxHp) {
            monster.hp = Math.min(monster.maxHp, monster.hp + monster.maxHp * 0.15 * dt);
        }
        return;
    }

    const dx = target.x - monster.x;
    const dz = target.z - monster.z;
    const distance = Math.hypot(dx, dz);
    if (distance <= def.attackRange) {
        if (monster.attackCooldown <= 0) {
            monster.attackCooldown = def.attackInterval;
            const amount = Math.max(1, Math.round(def.atk * rngRange(world.rng, 0.9, 1.1)));
            hurtPlayer(world, monster, target, amount);
            if (!target.alive) monster.targetId = null;
        }
        return;
    }

    const stepLength = Math.min(def.speed * dt, Math.max(0, distance - def.attackRange * 0.85));
    if (stepLength <= 0) return;
    const resolved = resolvePosition(
        monster.x + (dx / distance) * stepLength,
        monster.z + (dz / distance) * stepLength,
        def.radius,
        world.content.zone
    );
    monster.x = resolved.x;
    monster.z = resolved.z;
}

/**
 * 妖物之间的轻量分离：互相重叠时各推开一半，避免多只妖物叠在同一个点、名字牌糊成一片。
 * O(n²) 在 14~数十只规模下开销可忽略；推完再统一做一次地形碰撞解算。
 */
function separateMonsters(world: World): void {
    for (let i = 0; i < world.monsters.length; i += 1) {
        const a = world.monsters[i];
        if (!a.alive) continue;
        const defA = getMonsterDef(world.content, a.typeId);
        for (let j = i + 1; j < world.monsters.length; j += 1) {
            const b = world.monsters[j];
            if (!b.alive) continue;
            const defB = getMonsterDef(world.content, b.typeId);
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const distance = Math.hypot(dx, dz);
            const minimum = (defA.radius + defB.radius) * 0.9;
            if (distance >= minimum || distance < 1e-6) continue;
            const push = (minimum - distance) / 2;
            const nx = dx / distance;
            const nz = dz / distance;
            a.x -= nx * push;
            a.z -= nz * push;
            b.x += nx * push;
            b.z += nz * push;
        }
    }
    for (const monster of world.monsters) {
        if (!monster.alive) continue;
        const def = getMonsterDef(world.content, monster.typeId);
        const point = resolvePosition(monster.x, monster.z, def.radius, world.content.zone);
        monster.x = point.x;
        monster.z = point.z;
    }
}

/** 掉落物：过期移除；存活玩家进入拾取半径后自动拾取（按观察者顺序先到先得）。 */
function updateDrops(world: World): void {
    for (let i = world.drops.length - 1; i >= 0; i -= 1) {
        const drop = world.drops[i];
        if (drop.expireAt <= world.time) {
            world.drops.splice(i, 1);
            continue;
        }

        for (const id of Object.keys(world.players)) {
            const player = world.players[id];
            if (!player.alive) continue;
            if (distance2D(player.x, player.z, drop.x, drop.z) > PICKUP_RADIUS) continue;
            grantItems(world, player, [{ itemId: drop.itemId, count: drop.count }]);
            world.drops.splice(i, 1);
            break;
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

/** 把玩家状态拷贝成公开视图。 */
function publicPlayerView(player: PlayerState): PlayerPublicView {
    return {
        id: player.id,
        name: player.name,
        x: player.x,
        z: player.z,
        heading: player.heading,
        hp: player.hp,
        maxHp: player.maxHp,
        realmIndex: player.realmIndex,
        alive: player.alive,
    };
}

/** 按观察者裁剪快照：自己总是完整下发；其它实体只保留观察半径内（AOI）。 */
export function snapshotFor(world: World, viewerId: string, radius: number = AOI_RADIUS): Snapshot {
    const viewer = world.players[viewerId];
    if (!viewer) throw new Error(`快照观察者不存在：${viewerId}`);

    const self: SelfView = {
        ...publicPlayerView(viewer),
        exp: viewer.exp,
        expToNext: expToNextFor(world.content, viewer.realmIndex),
        respawnIn: viewer.respawnIn,
        atk: viewer.atk,
        inventory: viewer.inventory.map((stack) => ({ itemId: stack.itemId, count: stack.count })),
        equipment: { weapon: viewer.equipment.weapon, armor: viewer.equipment.armor },
        quests: {
            active:
                viewer.quests.active === null
                    ? null
                    : {
                          questId: viewer.quests.active.questId,
                          killProgress: [...viewer.quests.active.killProgress],
                          readyNotified: viewer.quests.active.readyNotified,
                      },
            completed: [...viewer.quests.completed],
        },
        cooldowns: { ...viewer.cooldowns },
        targetId: viewer.targetId,
    };

    const players: PlayerPublicView[] = [];
    for (const id of Object.keys(world.players).sort()) {
        const player = world.players[id];
        if (player.id !== viewerId && distance2D(viewer.x, viewer.z, player.x, player.z) > radius) continue;
        players.push(publicPlayerView(player));
    }

    const monsters: MonsterView[] = [];
    for (const monster of world.monsters) {
        if (distance2D(viewer.x, viewer.z, monster.x, monster.z) > radius) continue;
        monsters.push({
            id: monster.id,
            typeId: monster.typeId,
            x: monster.x,
            z: monster.z,
            hp: monster.hp,
            maxHp: monster.maxHp,
            alive: monster.alive,
            targetId: monster.targetId,
        });
    }

    const drops: DropView[] = [];
    for (const drop of world.drops) {
        if (distance2D(viewer.x, viewer.z, drop.x, drop.z) > radius) continue;
        drops.push({ id: drop.id, itemId: drop.itemId, count: drop.count, x: drop.x, z: drop.z });
    }

    return { tick: world.ticks, time: world.time, self, players, monsters, drops };
}

/** 模板契约入口：无观察者参数时取字典序第一个玩家作为观察者。 */
export function snapshot(world: World): Snapshot {
    const ids = Object.keys(world.players).sort();
    if (ids.length === 0) throw new Error("世界内没有玩家，无法生成快照");
    return snapshotFor(world, ids[0]);
}

/**
 * 状态摘要（FNV-1a 32 位）。
 * 刻意排除 content（静态）与 events（一次性），玩家键按字典序序列化，保证 JSON 往返前后一致。
 */
export function hashState(world: World): string {
    const players: Record<string, PlayerState> = {};
    for (const id of Object.keys(world.players).sort()) players[id] = world.players[id];

    const text = JSON.stringify({
        seed: world.seed,
        rng: world.rng.state,
        time: Math.round(world.time * 1e6),
        ticks: world.ticks,
        nextEntityId: world.nextEntityId,
        players,
        monsters: world.monsters,
        drops: world.drops,
    });

    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

