/**
 * kernel · 世界数据与构造
 *
 * 定位：定义 World 的形状、创建世界、添加/移除玩家与刷怪。
 *       World 的全部字段都能 JSON 往返（TEMPLATE-SPEC §4），不含函数、不含循环引用；
 *       静态内容表 content 也挂在 world 上方便纯函数取用，但不会进入快照与状态摘要。
 *
 * 不在这里做的事：推进时间（rules.step）、渲染、输入采集、持久化 IO。
 */
import { resolvePosition } from "./collision.ts";
import type { Content, SpawnDef, Vec2 } from "./content.ts";
import { getMonsterDef, getRealmDef } from "./content.ts";
import { makeRng, rngRange, type Rng } from "./rng.ts";
import { recomputeStats } from "./stats.ts";

/** 地面平面上的二维点（与 content 的 Vec2 同构，复用导出）。 */
export type { Vec2 };

/** 玩家当前输入状态。客户端只能通过 applyIntent 改它。 */
export interface InputState {
    steerX: number;
    steerZ: number;
    moveTarget: Vec2 | null;
    autoChase: boolean;
}

/** 背包堆叠。 */
export interface InventoryStack {
    itemId: string;
    count: number;
}

/** 装备槽位：未装备为 null。 */
export interface EquipmentState {
    weapon: string | null;
    armor: string | null;
}

/** 进行中的任务：killProgress 与 objectives 下标一一对应。 */
export interface ActiveQuestState {
    questId: string;
    killProgress: number[];
    readyNotified: boolean;
}

/** 玩家任务状态：线性任务链下同时只有一个进行中任务。 */
export interface QuestState {
    active: ActiveQuestState | null;
    completed: string[];
}

/** 玩家状态：可 JSON 序列化，衍生属性（maxHp/atk）在改来源后重算。 */
export interface PlayerState {
    id: string;
    name: string;
    x: number;
    z: number;
    heading: number;
    hp: number;
    maxHp: number;
    atk: number;
    alive: boolean;
    /** 复活倒计时（秒）；alive 为 true 时为 0。 */
    respawnIn: number;
    realmIndex: number;
    exp: number;
    inventory: InventoryStack[];
    equipment: EquipmentState;
    quests: QuestState;
    input: InputState;
    targetId: number | null;
    attackCooldown: number;
    /** 脱战回血倒计时（秒）：归零后开始缓慢回复生命；造成/承受伤害时重置。 */
    combatCooldown: number;
    /** 技能 id → 剩余冷却（秒）。键集合由内容技能表决定。 */
    cooldowns: Record<string, number>;
}

/** 妖物状态：id 是运行时递增实体号，typeId 指向 monsters.json。 */
export interface MonsterState {
    id: number;
    typeId: string;
    homeX: number;
    homeZ: number;
    homeRadius: number;
    x: number;
    z: number;
    hp: number;
    maxHp: number;
    alive: boolean;
    respawnIn: number;
    targetId: string | null;
    attackCooldown: number;
    lastHitBy: string | null;
}

/** 地面掉落物。 */
export interface DropState {
    id: number;
    itemId: string;
    count: number;
    x: number;
    z: number;
    expireAt: number;
}

/**
 * 内核事件。
 *
 * 过滤约定（server 广播时使用）：
 *   - 带 playerId 的是**个人事件**，只发给该玩家（quest / loot / levelUp / notice / 死亡复活）。
 *   - 其余带 x/z 的是**世界事件**，发给观察半径内的玩家（伤害、技能、攻击、妖物死亡、治疗）。
 */
export type GameEvent =
    | { type: "damage"; x: number; z: number; amount: number; target: "monster" | "player"; targetId: number | string }
    | { type: "heal"; x: number; z: number; amount: number; actorId: string }
    | { type: "loot"; playerId: string; itemId: string; count: number; x: number; z: number }
    | { type: "attack"; actorId: string; x: number; z: number; heading: number; targetId: number }
    | { type: "skillCast"; actorId: string; skillId: string; x: number; z: number; heading: number; targetX: number; targetZ: number }
    | { type: "monsterDied"; x: number; z: number; monsterTypeId: string }
    | { type: "questAccepted"; playerId: string; questId: string }
    | { type: "questReady"; playerId: string; questId: string }
    | { type: "questCompleted"; playerId: string; questId: string; exp: number }
    | { type: "levelUp"; playerId: string; realmIndex: number; realmName: string; x: number; z: number }
    | { type: "playerDied"; playerId: string; x: number; z: number }
    | { type: "playerRespawned"; playerId: string; x: number; z: number }
    | { type: "notice"; playerId: string; text: string };

/** 完整世界状态。可变，但只能由 rules 里的函数修改。 */
export interface World {
    seed: number;
    rng: Rng;
    time: number;
    ticks: number;
    content: Content;
    players: Record<string, PlayerState>;
    monsters: MonsterState[];
    drops: DropState[];
    nextEntityId: number;
    events: GameEvent[];
}

/**
 * 创建一个新世界：按 zone.spawns 刷出全部妖物，玩家由 addPlayer 按连接加入。
 * 刷怪位置全部由 world.rng 决定，因此同 seed 的初始世界逐位一致。
 */
export function createWorld(opts: { seed: number; content: Content }): World {
    const seed = opts.seed >>> 0;
    const world: World = {
        seed,
        rng: makeRng(seed),
        time: 0,
        ticks: 0,
        content: opts.content,
        players: {},
        monsters: [],
        drops: [],
        nextEntityId: 1,
        events: [],
    };

    for (const spawn of opts.content.zone.spawns) {
        for (let i = 0; i < spawn.count; i += 1) {
            const monster = createMonster(world, spawn);
            world.monsters.push(monster);
        }
    }
    return world;
}

/** 在刷新区内按 rng 取一点（sqrt 分布保证圆内均匀），并做碰撞解算。 */
function randomPointInSpawn(world: World, spawn: SpawnDef, radius: number): Vec2 {
    const angle = rngRange(world.rng, 0, Math.PI * 2);
    const distance = Math.sqrt(rngRange(world.rng, 0, 1)) * spawn.radius;
    const x = spawn.x + Math.cos(angle) * distance;
    const z = spawn.z + Math.sin(angle) * distance;
    return resolvePosition(x, z, radius, world.content.zone);
}

/** 按刷新区造一只满血妖物；id 全局递增。 */
function createMonster(world: World, spawn: SpawnDef): MonsterState {
    const def = getMonsterDef(world.content, spawn.monsterId);
    const point = randomPointInSpawn(world, spawn, def.radius);
    return {
        id: world.nextEntityId++,
        typeId: spawn.monsterId,
        homeX: spawn.x,
        homeZ: spawn.z,
        homeRadius: spawn.radius,
        x: point.x,
        z: point.z,
        hp: def.maxHp,
        maxHp: def.maxHp,
        alive: true,
        respawnIn: 0,
        targetId: null,
        attackCooldown: 0,
        lastHitBy: null,
    };
}

/** 在刷新区复活一只妖物（位置重新由 rng 决定）。 */
export function respawnMonster(world: World, monster: MonsterState): void {
    const def = getMonsterDef(world.content, monster.typeId);
    const point = randomPointInSpawn(
        world,
        { monsterId: monster.typeId, count: 1, x: monster.homeX, z: monster.homeZ, radius: monster.homeRadius },
        def.radius
    );
    monster.x = point.x;
    monster.z = point.z;
    monster.hp = monster.maxHp;
    monster.alive = true;
    monster.respawnIn = 0;
    monster.targetId = null;
    monster.attackCooldown = 0;
    monster.lastHitBy = null;
}

/** 新增一名玩家到出生点：境界一重、满血、空背包、技能冷却全 0。 */
export function addPlayer(world: World, opts: { id: string; name: string }): PlayerState {
    const zone = world.content.zone;
    const realm = getRealmDef(world.content, 0);
    const cooldowns: Record<string, number> = {};
    for (const skill of world.content.skills.skills) cooldowns[skill.id] = 0;

    const player: PlayerState = {
        id: opts.id,
        name: opts.name,
        x: zone.spawn.x,
        z: zone.spawn.z,
        heading: 0,
        hp: realm.maxHp,
        maxHp: realm.maxHp,
        atk: realm.atk,
        alive: true,
        respawnIn: 0,
        realmIndex: 0,
        exp: 0,
        inventory: [],
        equipment: { weapon: null, armor: null },
        quests: { active: null, completed: [] },
        input: { steerX: 0, steerZ: 0, moveTarget: null, autoChase: false },
        targetId: null,
        attackCooldown: 0,
        combatCooldown: 0,
        cooldowns,
    };
    recomputeStats(world.content, player);
    player.hp = player.maxHp;
    world.players[player.id] = player;
    return player;
}

/** 从世界移除玩家（断线清理），并清掉妖物对他的仇恨。 */
export function removePlayer(world: World, playerId: string): void {
    delete world.players[playerId];
    for (const monster of world.monsters) {
        if (monster.targetId === playerId) monster.targetId = null;
    }
}
