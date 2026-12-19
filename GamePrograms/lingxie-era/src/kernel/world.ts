/**
 * kernel · 世界数据与构造
 *
 * 定位：定义 World 的形状、创建世界与玩家进出场（玩家集合 / 怪物 / 节点 / 投射物 / 潮汐状态）。
 *       World 的全部字段都能 JSON 往返（TEMPLATE-SPEC §4），因此不含函数、不含循环引用。
 * 不在这里做的事：推进时间（rules.step）、渲染、输入采集。
 */
import {
    DEFAULT_EQUIPPED,
    DEFAULT_OWNED,
    HUB,
    MAX_NAME_LENGTH,
    MONSTERS,
    NODES,
    PLAYER_BASE,
    REALMS,
    TIDE,
    WORLD_BOUNDS,
    getMonsterDef,
    type Vec2,
} from "./config.ts";
import { makeRng, type Rng } from "./rng.ts";

export type { Vec2 };

/** 玩家等级与状态。除输入相关字段外都会随存档落盘。 */
export interface PlayerState {
    id: string;
    name: string;
    x: number;
    z: number;
    /** 朝向弧度（atan2(ux, uz)），只用于表现与技能朝向。 */
    heading: number;
    hp: number;
    /** 护盾剩余值；伤害先扣护盾。 */
    shield: number;
    /** 护盾剩余秒数；归零时护盾清空。 */
    shieldTime: number;
    /** 境界等级，对应 REALMS 下标。 */
    realm: number;
    /** 当前境界内的修为进度。 */
    exp: number;
    /** 灵械核心：击杀怪物 / 采集 / 讨伐 Boss 获得，回天工城解锁灵械用。 */
    cores: number;
    /** 已拥有的灵械模块 id。 */
    ownedModules: string[];
    /** 已装配的灵械模块 id，最多 MODULE_SLOTS 件。 */
    equipped: string[];
    /** 三个技能槽的剩余冷却（秒），顺序同 SKILLS。 */
    cooldowns: [number, number, number];
    /** 当前锁定的怪物 id；null 表示未选中。 */
    targetId: number | null;
    /** 最近一次方向输入（世界坐标，未归一化）与收到时刻（世界时间）。 */
    inputX: number;
    inputZ: number;
    inputAt: number;
}

/** 怪物实例状态（固定刷点，死亡后按 respawn 计时复活；Boss 由潮汐开关控制）。 */
export interface MonsterState {
    id: number;
    typeId: string;
    x: number;
    z: number;
    heading: number;
    hp: number;
    maxHp: number;
    alive: boolean;
    /** 死亡后的复活倒计时（秒）；Boss 不使用。 */
    respawn: number;
    /** 当前仇恨目标玩家 id；null 表示待机。 */
    aggroId: string | null;
    /** 下次普攻剩余冷却（秒）。 */
    attackCooldown: number;
    homeX: number;
    homeZ: number;
}

/** 灵机节点状态（稀有节点只在灵脉潮汐期间激活）。 */
export interface NodeState {
    id: string;
    kind: "spirit" | "rich";
    x: number;
    z: number;
    active: boolean;
    /** 采集后重新激活的倒计时（秒）。 */
    respawn: number;
}

/** 追踪投射物状态（御剑术 / 子母追魂剑）。 */
export interface ProjectileState {
    id: number;
    ownerId: string;
    kind: "sword" | "swarm";
    x: number;
    z: number;
    heading: number;
    targetId: number;
    damage: number;
    speed: number;
    /** 剩余寿命（秒），到 0 自动消散。 */
    life: number;
}

/** 灵脉潮汐状态。 */
export interface TideState {
    phase: "calm" | "tide";
    /** 当前阶段剩余秒数。 */
    timeLeft: number;
    cycle: number;
    /** 本次潮汐中每个玩家对公共 Boss / 结晶的贡献值。 */
    contributions: Record<string, number>;
}

/** 本帧事件（由 present 消费成特效 / 消息，不参与存档与摘要）。 */
export type GameEvent =
    | {
          type: "hit";
          x: number;
          z: number;
          kind: "sword" | "swarm" | "rail" | "thunder" | "chain" | "monster" | "gather" | "boss";
      }
    | {
          type: "ring";
          x: number;
          z: number;
          kind: "heal" | "levelup" | "tide" | "boss" | "bossDown" | "death" | "gather";
      }
    | {
          /** 飘字：伤害 / 受击 / 治疗 / 增益，由 present 生成 HUD 浮字。 */
          type: "float";
          x: number;
          z: number;
          text: string;
          tone: "damage" | "hurt" | "heal" | "gain";
      }
    | {
          type: "log";
          text: string;
          tone: "info" | "good" | "warn" | "gold";
          /** 有 playerId 时只给该玩家看（客户端/present 过滤）；没有则是全服公告。 */
          playerId?: string;
      };

/** 完整世界状态。可变，但只能由 rules / skills 里的函数修改。 */
export interface World {
    seed: number;
    rng: Rng;
    time: number;
    ticks: number;
    /** 在线玩家表，key 是服务端会话 id / 单机的 "solo"。 */
    players: Record<string, PlayerState>;
    monsters: MonsterState[];
    nodes: NodeState[];
    projectiles: ProjectileState[];
    tide: TideState;
    /** 投射物 / 实体自增 id。 */
    nextEntityId: number;
    /** 待消费事件；drainEvents 之后清空。 */
    events: GameEvent[];
}

/** 构造一只固定刷点的怪物。Boss 初始为未激活，等潮汐开启。 */
function createMonster(id: number, typeId: string, spawn: Vec2): MonsterState {
    const def = getMonsterDef(typeId);
    const isBoss = typeId === "boss";
    return {
        id,
        typeId,
        x: spawn.x,
        z: spawn.z,
        heading: 0,
        hp: isBoss ? 0 : def.maxHp,
        maxHp: def.maxHp,
        alive: !isBoss,
        respawn: 0,
        aggroId: null,
        attackCooldown: 0,
        homeX: spawn.x,
        homeZ: spawn.z,
    };
}

/**
 * 创建一个新世界：所有怪物回到固定刷点，普通灵机矿可用，稀有节点沉睡等待潮汐。
 * 潮汐从平静阶段开始，首次等待较短（TIDE.firstCalmSeconds），让单局很快能见到公共事件。
 */
export function createWorld(opts: { seed: number }): World {
    const seed = opts.seed >>> 0;
    let nextEntityId = 1;
    const monsters: MonsterState[] = [];
    for (const def of MONSTERS) {
        for (const spawn of def.spawns) {
            monsters.push(createMonster(nextEntityId, def.typeId, spawn));
            nextEntityId += 1;
        }
    }

    const nodes: NodeState[] = NODES.map((def) => ({
        id: def.id,
        kind: def.kind,
        x: def.x,
        z: def.z,
        active: def.kind === "spirit",
        respawn: 0,
    }));

    return {
        seed,
        rng: makeRng(seed),
        time: 0,
        ticks: 0,
        players: {},
        monsters,
        nodes,
        projectiles: [],
        tide: {
            phase: "calm",
            timeLeft: TIDE.firstCalmSeconds,
            cycle: 1,
            contributions: {},
        },
        nextEntityId,
        events: [],
    };
}

/** 清洗显示名：去首尾空白、截断到上限，空名给默认值。 */
export function sanitizeName(raw: string, fallback: string): string {
    const cleaned = raw.trim().slice(0, MAX_NAME_LENGTH);
    return cleaned.length > 0 ? cleaned : fallback;
}

/** 把坐标夹进世界边界并扣除身位半径。 */
export function clampToBounds(x: number, z: number, margin: number): Vec2 {
    const minX = WORLD_BOUNDS.minX + margin;
    const maxX = WORLD_BOUNDS.maxX - margin;
    const minZ = WORLD_BOUNDS.minZ + margin;
    const maxZ = WORLD_BOUNDS.maxZ - margin;
    return {
        x: Math.min(Math.max(x, minX), maxX),
        z: Math.min(Math.max(z, minZ), maxZ),
    };
}

/**
 * 新建玩家并加入世界：出生在天工城，携带全部灵械模块与默认装配，满状态。
 * 出生点按当前人数做少量环形偏移，避免多人叠在同一个点上。
 */
export function addPlayer(world: World, opts: { id: string; name: string }): PlayerState {
    const index = Object.keys(world.players).length;
    const angle = index * 1.9;
    const offset = index === 0 ? 0 : 1.1 + (index % 3) * 0.45;
    const spawn = clampToBounds(HUB.x + Math.cos(angle) * offset, HUB.z + Math.sin(angle) * offset, PLAYER_BASE.radius);

    const player: PlayerState = {
        id: opts.id,
        name: sanitizeName(opts.name, `修士${opts.id.slice(0, 4)}`),
        x: spawn.x,
        z: spawn.z,
        heading: 0.6,
        hp: REALMS[0].maxHp,
        shield: 0,
        shieldTime: 0,
        realm: 0,
        exp: 0,
        cores: 0,
        ownedModules: [...DEFAULT_OWNED],
        equipped: [...DEFAULT_EQUIPPED],
        cooldowns: [0, 0, 0],
        targetId: null,
        inputX: 0,
        inputZ: 0,
        inputAt: -10,
    };

    world.players[player.id] = player;
    return player;
}

/** 把玩家移出世界，清理对它的仇恨、贡献与它发射的投射物。 */
export function removePlayer(world: World, id: string): void {
    delete world.players[id];
    delete world.tide.contributions[id];
    for (const monster of world.monsters) {
        if (monster.aggroId === id) monster.aggroId = null;
    }
    world.projectiles = world.projectiles.filter((projectile) => projectile.ownerId !== id);
}

/** 重置某只怪物到刷点满血（用于复活与潮汐开启 Boss）。 */
export function resetMonster(monster: MonsterState): void {
    const def = getMonsterDef(monster.typeId);
    monster.x = monster.homeX;
    monster.z = monster.homeZ;
    monster.heading = 0;
    monster.hp = def.maxHp;
    monster.maxHp = def.maxHp;
    monster.alive = true;
    monster.respawn = 0;
    monster.aggroId = null;
    monster.attackCooldown = 0;
}
