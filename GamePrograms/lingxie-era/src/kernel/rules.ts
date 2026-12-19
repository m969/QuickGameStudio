/**
 * kernel · 规则推进
 *
 * 定位：五层架构里唯一"世界会变化"的地方。入口分工：
 *   applyIntent  外部意图写入世界（唯一的写入口，按 playerId 定位玩家）
 *   step         按固定步长推进一帧规则（潮汐 → 节点 → 玩家 → 怪物 → 投射物）
 *   drainEvents  取走本帧产出的一次性事件
 *   snapshot     给表现层 / 网络的浅视图
 *   hashState    逐 tick 摘要，用于复现对拍
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three / DOM / Math.random / Date / async。
 * 时间只能由调用方通过 step(world, dt) 传入。
 */
import {
    AOI_RADIUS,
    HUB,
    INPUT_TIMEOUT,
    INTERACT_RANGE,
    MODULE_COSTS,
    MODULE_SLOTS,
    MODULES,
    PLAYER_BASE,
    RIFT,
    TIDE,
    distance2D,
    getMonsterDef,
    getNodeDef,
    inHub,
} from "./config.ts";
import {
    grantExp,
    playerAttack,
    playerMaxHp,
    resolveSkill,
    rewardBossContributors,
} from "./skills.ts";
import {
    clampToBounds,
    resetMonster,
    type GameEvent,
    type MonsterState,
    type NodeState,
    type PlayerState,
    type ProjectileState,
    type TideState,
    type World,
} from "./world.ts";

/** 外部意图。必须是可 JSON 序列化的普通对象，且带 type 字段。 */
export type Intent =
    | { type: "steer"; x: number; z: number }
    | { type: "target"; entityId: number }
    | { type: "clearTarget" }
    | { type: "cycleTarget" }
    | { type: "cast"; index: 0 | 1 | 2 }
    | { type: "gather" }
    | { type: "toggleModule"; moduleId: string }
    | { type: "unlockModule"; moduleId: string };

/** 交给表现层 / 网络的浅视图：包含所有在线实体与进度，不含一次性事件。 */
export interface Snapshot {
    time: number;
    ticks: number;
    /** 全服在线人数（AOI 裁剪后 players 只含附近玩家，这个字段仍是全服总数）。 */
    online: number;
    /** 陨星傀是否存活（AOI 下 Boss 可能不在视野内，HUD 用它判断是否已被讨伐）。 */
    bossAlive: boolean;
    players: PlayerState[];
    monsters: MonsterState[];
    nodes: NodeState[];
    projectiles: ProjectileState[];
    tide: TideState;
}

/** 服务端解析客户端 POST 的意图：结构不合法返回 null（不让畸形 JSON 打崩权威世界）。 */
export function parseIntent(raw: unknown): Intent | null {
    if (!raw || typeof raw !== "object") return null;
    const data = raw as Record<string, unknown>;
    switch (data.type) {
        case "steer":
            if (typeof data.x !== "number" || !Number.isFinite(data.x)) return null;
            if (typeof data.z !== "number" || !Number.isFinite(data.z)) return null;
            return { type: "steer", x: data.x, z: data.z };
        case "target":
            if (typeof data.entityId !== "number" || !Number.isFinite(data.entityId)) return null;
            return { type: "target", entityId: Math.floor(data.entityId) };
        case "clearTarget":
            return { type: "clearTarget" };
        case "cycleTarget":
            return { type: "cycleTarget" };
        case "cast":
            if (data.index !== 0 && data.index !== 1 && data.index !== 2) return null;
            return { type: "cast", index: data.index };
        case "gather":
            return { type: "gather" };
        case "toggleModule":
            if (typeof data.moduleId !== "string" || data.moduleId.length > 32) return null;
            return { type: "toggleModule", moduleId: data.moduleId };
        case "unlockModule":
            if (typeof data.moduleId !== "string" || data.moduleId.length > 32) return null;
            return { type: "unlockModule", moduleId: data.moduleId };
        default:
            return null;
    }
}

/**
 * 应用一条意图。
 * client / server 都不能直接改 world 字段，一律走这里。
 */
export function applyIntent(world: World, playerId: string, intent: Intent): void {
    const player = world.players[playerId];
    if (!player) return;

    switch (intent.type) {
        case "steer":
            player.inputX = clampUnit(intent.x);
            player.inputZ = clampUnit(intent.z);
            player.inputAt = world.time;
            return;
        case "target": {
            const monster = world.monsters.find((entry) => entry.id === intent.entityId && entry.alive);
            if (!monster) return;
            const def = getMonsterDef(monster.typeId);
            if (distance2D(player.x, player.z, monster.x, monster.z) <= 30 + def.radius) {
                player.targetId = monster.id;
            }
            return;
        }
        case "clearTarget":
            player.targetId = null;
            return;
        case "cycleTarget":
            cycleTarget(world, player);
            return;
        case "cast":
            castSkill(world, player, intent.index);
            return;
        case "gather":
            gatherNode(world, player);
            return;
        case "toggleModule":
            toggleModule(world, player, intent.moduleId);
            return;
        case "unlockModule":
            unlockModule(world, player, intent.moduleId);
            return;
    }
}

/** 在 18 格范围内按距离轮换存活怪物目标；无目标则清空锁定。 */
function cycleTarget(world: World, player: PlayerState): void {
    const candidates = world.monsters
        .filter((monster) => monster.alive && distance2D(player.x, player.z, monster.x, monster.z) <= 18)
        .map((monster) => ({ id: monster.id, distance: distance2D(player.x, player.z, monster.x, monster.z) }))
        .sort((a, b) => a.distance - b.distance);
    if (candidates.length === 0) {
        player.targetId = null;
        return;
    }
    const currentIndex = candidates.findIndex((entry) => entry.id === player.targetId);
    const next = candidates[(currentIndex + 1) % candidates.length];
    player.targetId = next.id;
}

/** 装配 / 卸下灵械：校验归属、槽位数量与同功法槽冲突，结果用个人日志反馈。 */
function toggleModule(world: World, player: PlayerState, moduleId: string): void {
    const def = MODULES.find((module) => module.id === moduleId);
    if (!def) return;
    if (!player.ownedModules.includes(moduleId)) {
        world.events.push({ type: "log", playerId: player.id, tone: "warn", text: "尚未获得该灵械模块" });
        return;
    }

    const equippedIndex = player.equipped.indexOf(moduleId);
    if (equippedIndex >= 0) {
        player.equipped.splice(equippedIndex, 1);
        world.events.push({ type: "log", playerId: player.id, tone: "info", text: `已卸下「${def.name}」` });
        return;
    }

    if (player.equipped.length >= MODULE_SLOTS) {
        world.events.push({ type: "log", playerId: player.id, tone: "warn", text: `灵械槽已满（${MODULE_SLOTS} 件），请先卸下一件` });
        return;
    }

    if (def.slot !== "passive") {
        const conflict = player.equipped
            .map((id) => MODULES.find((module) => module.id === id))
            .find((module) => module !== undefined && module.slot === def.slot);
        if (conflict) {
            world.events.push({
                type: "log",
                playerId: player.id,
                tone: "warn",
                text: `与「${conflict.name}」占用同一功法槽，请先卸下`,
            });
            return;
        }
    }

    player.equipped.push(moduleId);
    world.events.push({ type: "log", playerId: player.id, tone: "good", text: `已装配「${def.name}」` });
}

/** 用灵械核心解锁一件未拥有的灵械：需回到天工城（灵械台）且核心足够。 */
function unlockModule(world: World, player: PlayerState, moduleId: string): void {
    const def = MODULES.find((module) => module.id === moduleId);
    if (!def) return;
    if (player.ownedModules.includes(moduleId)) return;

    if (!inHub(player.x, player.z)) {
        world.events.push({ type: "log", playerId: player.id, tone: "warn", text: "需要回到天工城灵械台才能解锁灵械" });
        return;
    }

    const cost = MODULE_COSTS[moduleId] ?? 0;
    if (player.cores < cost) {
        world.events.push({ type: "log", playerId: player.id, tone: "warn", text: `灵械核心不足，解锁「${def.name}」需要 ${cost} 核心` });
        return;
    }

    player.cores -= cost;
    player.ownedModules.push(moduleId);
    world.events.push({ type: "log", playerId: player.id, tone: "good", text: `已解锁「${def.name}」，点击卡片完成装配` });
    world.events.push({ type: "ring", x: player.x, z: player.z, kind: "levelup" });
}

/** 采集交互：找最近激活节点，给修为与灵械核心（稀有结晶额外计潮汐贡献），节点进入冷却。 */
function gatherNode(world: World, player: PlayerState): void {
    let best: NodeState | null = null;
    let bestDistance = INTERACT_RANGE;
    for (const node of world.nodes) {
        if (!node.active) continue;
        const def = getNodeDef(node.id);
        const distance = distance2D(player.x, player.z, node.x, node.z) - def.radius;
        if (distance <= bestDistance) {
            best = node;
            bestDistance = distance;
        }
    }
    if (!best) return;

    const def = getNodeDef(best.id);
    best.active = false;
    best.respawn = def.respawnSeconds;
    if (def.kind === "rich" && world.tide.phase === "tide") {
        world.tide.contributions[player.id] = (world.tide.contributions[player.id] ?? 0) + TIDE.richGatherContribution;
    }

    player.cores += def.cores;
    world.events.push({ type: "log", playerId: player.id, tone: "good", text: `采集${def.name}，修为 +${def.exp}，灵械核心 +${def.cores}` });
    world.events.push({ type: "ring", x: best.x, z: best.z, kind: "gather" });
    world.events.push({ type: "hit", x: best.x, z: best.z, kind: "gather" });
    world.events.push({ type: "float", x: best.x, z: best.z, text: `+${def.exp} 修为`, tone: "gain" });
    grantExp(world, player, def.exp);
}

/** 解析技能目标：已锁定的目标必须在施法距离内；未锁定 / 目标失效时自动找最近敌人。 */
function findSkillTarget(world: World, player: PlayerState, range: number): MonsterState | null {
    if (player.targetId !== null) {
        const selected = world.monsters.find((monster) => monster.id === player.targetId && monster.alive);
        if (!selected) {
            player.targetId = null;
        } else {
            const def = getMonsterDef(selected.typeId);
            const distance = distance2D(player.x, player.z, selected.x, selected.z) - def.radius;
            return distance <= range ? selected : null;
        }
    }

    let best: MonsterState | null = null;
    let bestDistance = range;
    for (const monster of world.monsters) {
        if (!monster.alive) continue;
        const def = getMonsterDef(monster.typeId);
        const distance = distance2D(player.x, player.z, monster.x, monster.z) - def.radius;
        if (distance <= bestDistance) {
            best = monster;
            bestDistance = distance;
        }
    }
    if (best) player.targetId = best.id;
    return best;
}

/** 施放某个槽位的技能：结算由 resolveSkill 给出最终形态，这里是唯一改怪物血量与冷却的地方。 */
function castSkill(world: World, player: PlayerState, slot: 0 | 1 | 2): void {
    if (player.cooldowns[slot] > 0) return;
    const spec = resolveSkill(player, slot);

    if (spec.id === "heal") {
        const maxHp = playerMaxHp(player);
        const before = player.hp;
        player.hp = Math.min(maxHp, player.hp + maxHp * spec.healRatio);
        const healed = player.hp - before;
        if (healed > 0.5) {
            world.events.push({ type: "float", x: player.x, z: player.z, text: `+${Math.round(healed)}`, tone: "heal" });
        }
        if (spec.shieldRatio > 0) {
            const shieldAmount = maxHp * spec.shieldRatio;
            player.shield = Math.max(player.shield, shieldAmount);
            player.shieldTime = spec.shieldSeconds;
            world.events.push({ type: "float", x: player.x, z: player.z, text: `护盾 +${Math.round(shieldAmount)}`, tone: "gain" });
        }
        player.cooldowns[slot] = spec.cooldown;
        world.events.push({ type: "ring", x: player.x, z: player.z, kind: "heal" });
        return;
    }

    const target = findSkillTarget(world, player, spec.range);
    if (!target) return;

    const dx = target.x - player.x;
    const dz = target.z - player.z;
    const distToTarget = Math.hypot(dx, dz);
    if (distToTarget > 0.001) player.heading = Math.atan2(dx, dz);
    const attack = playerAttack(player);

    if (spec.kind === "rail") {
        // 磁轨飞剑：沿玩家→目标方向的直线贯穿，命中路径上所有怪物。
        const ux = dx / Math.max(distToTarget, 0.001);
        const uz = dz / Math.max(distToTarget, 0.001);
        const maxRange = spec.range + 2;
        const hits: Array<{ monster: MonsterState; along: number }> = [];
        for (const monster of world.monsters) {
            if (!monster.alive) continue;
            const def = getMonsterDef(monster.typeId);
            const rx = monster.x - player.x;
            const rz = monster.z - player.z;
            const along = rx * ux + rz * uz;
            if (along < -0.5 || along > maxRange + def.radius) continue;
            const perpendicular = Math.abs(rx * uz - rz * ux);
            if (perpendicular > 1.15 + def.radius) continue;
            hits.push({ monster, along });
        }
        hits.sort((a, b) => a.along - b.along);
        player.cooldowns[slot] = spec.cooldown;
        world.events.push({
            type: "hit",
            x: player.x + ux * maxRange,
            z: player.z + uz * maxRange,
            kind: "rail",
        });
        for (const hit of hits) {
            damageMonster(world, hit.monster, attack * spec.damageMult, player.id, "rail");
        }
        return;
    }

    if (spec.kind === "chain") {
        // 链式雷网：从主目标开始，反复弹到最近的未命中目标。
        const hitIds: number[] = [];
        let current: MonsterState | null = target;
        const chainLimit = Math.max(1, spec.chainTargets);
        while (current && hitIds.length < chainLimit) {
            hitIds.push(current.id);
            damageMonster(world, current, attack * spec.damageMult, player.id, "chain");
            let next: MonsterState | null = null;
            let bestDistance = 6;
            for (const monster of world.monsters) {
                if (!monster.alive || hitIds.includes(monster.id)) continue;
                const def = getMonsterDef(monster.typeId);
                const distance = distance2D(current.x, current.z, monster.x, monster.z) - def.radius;
                if (distance <= bestDistance) {
                    next = monster;
                    bestDistance = distance;
                }
            }
            current = next;
        }
        player.cooldowns[slot] = spec.cooldown;
        return;
    }

    if (spec.kind === "swarm") {
        // 子母追魂剑：三枚追踪飞剑从不同偏移位置出发，结算为独立投射物。
        const ux = dx / Math.max(distToTarget, 0.001);
        const uz = dz / Math.max(distToTarget, 0.001);
        const px = -uz;
        const pz = ux;
        player.cooldowns[slot] = spec.cooldown;
        for (let i = 0; i < 3; i += 1) {
            const offset = (i - 1) * 0.55;
            world.projectiles.push({
                id: world.nextEntityId,
                ownerId: player.id,
                kind: "swarm",
                x: player.x + px * offset,
                z: player.z + pz * offset,
                heading: Math.atan2(ux, uz),
                targetId: target.id,
                damage: attack * spec.damageMult,
                speed: 23 + i * 1.4,
                life: 2,
            });
            world.nextEntityId += 1;
        }
        return;
    }

    // 御剑术（基础）：单枚追踪灵剑。
    player.cooldowns[slot] = spec.cooldown;
    world.projectiles.push({
        id: world.nextEntityId,
        ownerId: player.id,
        kind: "sword",
        x: player.x,
        z: player.z,
        heading: Math.atan2(dx / Math.max(distToTarget, 0.001), dz / Math.max(distToTarget, 0.001)),
        targetId: target.id,
        damage: attack * spec.damageMult,
        speed: 24,
        life: 1.6,
    });
    world.nextEntityId += 1;
}

/** 对怪物造成伤害：记录仇恨与 Boss 贡献，扣血归零时结算死亡、掉落经验与潮汐奖励。 */
function damageMonster(
    world: World,
    monster: MonsterState,
    amount: number,
    ownerId: string,
    hitKind: "sword" | "swarm" | "rail" | "thunder" | "chain"
): void {
    if (!monster.alive) return;
    const damage = Math.max(1, Math.round(amount));
    monster.hp = Math.max(0, monster.hp - damage);

    if (monster.typeId === "boss" && world.tide.phase === "tide") {
        world.tide.contributions[ownerId] = (world.tide.contributions[ownerId] ?? 0) + damage;
    }
    world.events.push({ type: "hit", x: monster.x, z: monster.z, kind: hitKind });
    world.events.push({ type: "float", x: monster.x, z: monster.z, text: String(damage), tone: "damage" });

    if (monster.hp > 0) {
        const attacker = world.players[ownerId];
        if (attacker && !inHub(attacker.x, attacker.z)) monster.aggroId = ownerId;
        return;
    }

    // 死亡结算
    monster.alive = false;
    monster.hp = 0;
    monster.aggroId = null;
    const def = getMonsterDef(monster.typeId);

    if (monster.typeId === "boss") {
        monster.respawn = 0;
        world.events.push({ type: "log", tone: "gold", text: "陨星傀崩解，灵脉潮汐为之震荡！" });
        world.events.push({ type: "ring", x: monster.x, z: monster.z, kind: "bossDown" });
        rewardBossContributors(world, ownerId);
    } else {
        monster.respawn = def.respawnSeconds;
        const killer = world.players[ownerId];
        if (killer) {
            killer.cores += def.cores;
            world.events.push({ type: "log", playerId: killer.id, tone: "good", text: `击败${def.name}，修为 +${def.exp}，灵械核心 +${def.cores}` });
            grantExp(world, killer, def.exp);
        }
    }

    for (const player of Object.values(world.players)) {
        if (player.targetId === monster.id) player.targetId = null;
    }
}

/** 对玩家造成伤害：护盾先吸收，生命归零时在安全区重塑灵体。 */
function damagePlayer(world: World, player: PlayerState, amount: number): void {
    let remaining = Math.max(0, amount);
    if (player.shield > 0) {
        const absorbed = Math.min(player.shield, remaining);
        player.shield -= absorbed;
        remaining -= absorbed;
    }
    if (remaining > 0) player.hp -= remaining;
    world.events.push({ type: "hit", x: player.x, z: player.z, kind: "monster" });
    world.events.push({ type: "float", x: player.x, z: player.z, text: `-${Math.round(amount)}`, tone: "hurt" });

    if (player.hp <= 0) {
        const oldX = player.x;
        const oldZ = player.z;
        const maxHp = playerMaxHp(player);
        player.x = HUB.x;
        player.z = HUB.z;
        player.hp = maxHp;
        player.shield = 0;
        player.shieldTime = 0;
        player.targetId = null;
        player.cooldowns = [0, 0, 0];
        player.inputX = 0;
        player.inputZ = 0;
        player.inputAt = -10;
        for (const monster of world.monsters) {
            if (monster.aggroId === player.id) monster.aggroId = null;
        }
        world.events.push({ type: "ring", x: oldX, z: oldZ, kind: "death" });
        world.events.push({ type: "log", playerId: player.id, tone: "warn", text: "你被击倒，灵体已在天工城重塑" });
    }
}

/** 潮汐阶段推进：平静 → 潮汐（激活稀有结晶 + 召出 Boss）→ 平静（清场）。 */
function stepTide(world: World, dt: number): void {
    const tide = world.tide;
    tide.timeLeft -= dt;
    if (tide.timeLeft > 0) return;

    if (tide.phase === "calm") {
        tide.phase = "tide";
        tide.timeLeft = TIDE.tideDuration;
        tide.cycle += 1;
        tide.contributions = {};
        for (const node of world.nodes) {
            if (node.kind === "rich") {
                node.active = true;
                node.respawn = 0;
            }
        }
        const boss = world.monsters.find((monster) => monster.typeId === "boss");
        if (boss) {
            resetMonster(boss);
            world.events.push({ type: "ring", x: boss.x, z: boss.z, kind: "boss" });
        }
        world.events.push({ type: "log", tone: "gold", text: "灵脉潮汐开启！坠星残境的灵脉结晶涌现，陨星傀现身。" });
        world.events.push({ type: "ring", x: RIFT.x, z: RIFT.z, kind: "tide" });
        return;
    }

    tide.phase = "calm";
    tide.timeLeft = TIDE.calmSeconds;
    tide.contributions = {};
    for (const node of world.nodes) {
        if (node.kind === "rich") {
            node.active = false;
            node.respawn = 0;
        }
    }
    const boss = world.monsters.find((monster) => monster.typeId === "boss");
    if (boss) {
        boss.alive = false;
        boss.hp = 0;
        boss.aggroId = null;
        boss.respawn = 0;
    }
    world.events.push({ type: "log", tone: "info", text: "灵脉潮汐退去，坠星残境恢复寂静。" });
    world.events.push({ type: "ring", x: RIFT.x, z: RIFT.z, kind: "tide" });
}

/** 节点复活计时：稀有结晶只在潮汐期间刷新，退潮立即沉睡。 */
function stepNodes(world: World, dt: number): void {
    const tideActive = world.tide.phase === "tide";
    for (const node of world.nodes) {
        if (node.kind === "rich" && !tideActive) {
            node.active = false;
            node.respawn = 0;
            continue;
        }
        if (!node.active) {
            node.respawn -= dt;
            if (node.respawn <= 0) node.active = true;
        }
    }
}

/** 玩家推进：冷却 / 护盾计时 / 移动 / 安全区回血。 */
function stepPlayers(world: World, dt: number): void {
    for (const player of Object.values(world.players)) {
        for (let i = 0; i < 3; i += 1) {
            if (player.cooldowns[i] > 0) player.cooldowns[i] = Math.max(0, player.cooldowns[i] - dt);
        }
        if (player.shieldTime > 0) {
            player.shieldTime -= dt;
            if (player.shieldTime <= 0) {
                player.shieldTime = 0;
                player.shield = 0;
            }
        }

        if (world.time - player.inputAt <= INPUT_TIMEOUT) {
            const length = Math.hypot(player.inputX, player.inputZ);
            if (length > 0.001) {
                const scale = Math.min(1, length) / length;
                const ux = player.inputX * scale;
                const uz = player.inputZ * scale;
                const move = PLAYER_BASE.speed * dt;
                const next = clampToBounds(player.x + ux * move, player.z + uz * move, PLAYER_BASE.radius);
                player.x = next.x;
                player.z = next.z;
                player.heading = Math.atan2(ux, uz);
            }
        }

        if (inHub(player.x, player.z)) {
            const maxHp = playerMaxHp(player);
            if (player.hp < maxHp) {
                player.hp = Math.min(maxHp, player.hp + maxHp * PLAYER_BASE.hubHealRatio * dt);
            }
        }
        const maxHp = playerMaxHp(player);
        if (player.hp > maxHp) player.hp = maxHp;
    }
}

/** 怪物推进：死亡复活计时 → 索敌 / 脱战 → 追击 / 攻击 / 归位。 */
function stepMonsters(world: World, dt: number): void {
    for (const monster of world.monsters) {
        const def = getMonsterDef(monster.typeId);
        if (!monster.alive) {
            if (monster.typeId === "boss") continue;
            monster.respawn -= dt;
            if (monster.respawn <= 0) resetMonster(monster);
            continue;
        }

        if (monster.attackCooldown > 0) monster.attackCooldown = Math.max(0, monster.attackCooldown - dt);

        let target: PlayerState | null = monster.aggroId !== null ? world.players[monster.aggroId] ?? null : null;
        if (target) {
            const homeDistance = distance2D(monster.x, monster.z, monster.homeX, monster.homeZ);
            if (inHub(target.x, target.z) || homeDistance > def.leashRadius) {
                monster.aggroId = null;
                target = null;
            }
        }

        if (!target) {
            let best: PlayerState | null = null;
            let bestDistance = def.aggroRadius;
            for (const player of Object.values(world.players)) {
                if (inHub(player.x, player.z)) continue;
                const distance = distance2D(monster.x, monster.z, player.x, player.z);
                if (distance <= bestDistance) {
                    best = player;
                    bestDistance = distance;
                }
            }
            if (best) {
                monster.aggroId = best.id;
                target = best;
            }
        }

        if (target) {
            const dx = target.x - monster.x;
            const dz = target.z - monster.z;
            const distance = Math.hypot(dx, dz);
            if (distance > 0.001) monster.heading = Math.atan2(dx, dz);

            if (distance > def.attackRange) {
                const move = Math.min(def.speed * dt, Math.max(0, distance - def.attackRange * 0.85));
                if (distance > 0.001) {
                    const next = clampToBounds(
                        monster.x + (dx / distance) * move,
                        monster.z + (dz / distance) * move,
                        def.radius
                    );
                    monster.x = next.x;
                    monster.z = next.z;
                }
            } else if (monster.attackCooldown <= 0) {
                monster.attackCooldown = def.attackInterval;
                damagePlayer(world, target, def.attack);
            }
            continue;
        }

        // 脱战后缓慢走回刷点
        const hx = monster.homeX - monster.x;
        const hz = monster.homeZ - monster.z;
        const homeDistance = Math.hypot(hx, hz);
        if (homeDistance > 0.4) {
            const move = Math.min(def.speed * 0.6 * dt, homeDistance);
            monster.x += (hx / homeDistance) * move;
            monster.z += (hz / homeDistance) * move;
            monster.heading = Math.atan2(hx, hz);
        }
    }
}

/** 投射物推进：追踪目标、命中结算、寿命到期消散。 */
function stepProjectiles(world: World, dt: number): void {
    const alive: ProjectileState[] = [];
    for (const projectile of world.projectiles) {
        projectile.life -= dt;
        if (projectile.life <= 0) continue;

        const target = world.monsters.find((monster) => monster.id === projectile.targetId && monster.alive);
        if (!target) continue;

        const dx = target.x - projectile.x;
        const dz = target.z - projectile.z;
        const distance = Math.hypot(dx, dz);
        const stepLength = projectile.speed * dt;
        const hitRadius = 0.55 + getMonsterDef(target.typeId).radius;
        if (distance > 0.001) projectile.heading = Math.atan2(dx, dz);

        if (distance <= stepLength + hitRadius) {
            damageMonster(
                world,
                target,
                projectile.damage,
                projectile.ownerId,
                projectile.kind === "swarm" ? "swarm" : "sword"
            );
            continue;
        }

        projectile.x += (dx / distance) * stepLength;
        projectile.z += (dz / distance) * stepLength;
        alive.push(projectile);
    }
    world.projectiles = alive;
}

/** 清理指向已死亡 / 不存在怪物的锁定目标。 */
function cleanupTargets(world: World): void {
    for (const player of Object.values(world.players)) {
        if (player.targetId === null) continue;
        const exists = world.monsters.some((monster) => monster.id === player.targetId && monster.alive);
        if (!exists) player.targetId = null;
    }
}

/**
 * 推进一个固定步长。
 * 顺序固定：潮汐 → 节点 → 玩家 → 怪物 → 投射物 → 目标清理。改顺序会影响判定边界，谨慎。
 */
export function step(world: World, dt: number): void {
    world.ticks += 1;
    world.time += dt;

    stepTide(world, dt);
    stepNodes(world, dt);
    stepPlayers(world, dt);
    stepMonsters(world, dt);
    stepProjectiles(world, dt);
    cleanupTargets(world);
}

/** 取走本帧事件并清空；调用方（client 做特效 / server 广播）负责转发。 */
export function drainEvents(world: World): GameEvent[] {
    if (world.events.length === 0) return [];
    const events = world.events;
    world.events = [];
    return events;
}

/** 浅视图：拷贝所有可变数组与子对象，避免调用方持有 world 内部引用。 */
export function snapshot(world: World): Snapshot {
    const online = Object.keys(world.players).length;
    const boss = world.monsters.find((monster) => monster.typeId === "boss");
    return {
        time: world.time,
        ticks: world.ticks,
        online,
        bossAlive: boss?.alive === true,
        players: Object.values(world.players).map((player) => ({
            ...player,
            ownedModules: [...player.ownedModules],
            equipped: [...player.equipped],
            cooldowns: [player.cooldowns[0], player.cooldowns[1], player.cooldowns[2]],
        })),
        monsters: world.monsters.map((monster) => ({ ...monster })),
        nodes: world.nodes.map((node) => ({ ...node })),
        projectiles: world.projectiles.map((projectile) => ({ ...projectile })),
        tide: {
            phase: world.tide.phase,
            timeLeft: world.tide.timeLeft,
            cycle: world.tide.cycle,
            contributions: { ...world.tide.contributions },
        },
    };
}

/**
 * 面向单个观察者的 AOI 快照：只含自己与半径内的玩家 / 怪物 / 节点 / 投射物，
 * 但保留全服在线人数与 Boss 存活标记，避免 HUD 误判。
 */
export function snapshotFor(world: World, viewerId: string, radius: number = AOI_RADIUS): Snapshot {
    const viewer = world.players[viewerId];
    if (!viewer) return snapshot(world);
    const near = (x: number, z: number): boolean => distance2D(viewer.x, viewer.z, x, z) <= radius;
    const online = Object.keys(world.players).length;
    const boss = world.monsters.find((monster) => monster.typeId === "boss");
    return {
        time: world.time,
        ticks: world.ticks,
        online,
        bossAlive: boss?.alive === true,
        players: Object.values(world.players)
            .filter((player) => player.id === viewerId || near(player.x, player.z))
            .map((player) => ({
                ...player,
                ownedModules: [...player.ownedModules],
                equipped: [...player.equipped],
                cooldowns: [player.cooldowns[0], player.cooldowns[1], player.cooldowns[2]],
            })),
        monsters: world.monsters.filter((monster) => near(monster.x, monster.z)).map((monster) => ({ ...monster })),
        nodes: world.nodes.filter((node) => near(node.x, node.z)).map((node) => ({ ...node })),
        projectiles: world.projectiles.filter((projectile) => near(projectile.x, projectile.z)).map((projectile) => ({ ...projectile })),
        tide: {
            phase: world.tide.phase,
            timeLeft: world.tide.timeLeft,
            cycle: world.tide.cycle,
            contributions: { ...world.tide.contributions },
        },
    };
}

/**
 * 状态摘要（FNV-1a 32 位）。
 * 刻意排除 events（一次性事件）并把时间取整到微秒，保证同一份 world 经 JSON 往返后摘要一致。
 */
export function hashState(world: World): string {
    const text = JSON.stringify({
        ...world,
        events: [],
        time: Math.round(world.time * 1e6),
    });

    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

/** 把输入分量裁到 [-1, 1]，容忍外部传入的轻微越界。 */
function clampUnit(value: number): number {
    if (value > 1) return 1;
    if (value < -1) return -1;
    return value;
}
