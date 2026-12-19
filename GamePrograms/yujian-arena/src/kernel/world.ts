/**
 * kernel · 世界数据与构造
 *
 * 定位：定义 World 的形状、创建世界、增删玩家、重开对局等纯数据操作。
 *       World 的全部字段都能 JSON 往返（TEMPLATE-SPEC §4）：不含函数、不含循环引用。
 *       支持自由混战（ffa）与 4v4 四象对阵（team4v4）两种模式；每名玩家持有武器 / 防御法器 / 五行灵器配置。
 *
 * 不在这里做的事：推进时间（rules.step）、渲染、输入采集。
 */
import {
    ARTIFACTS,
    COLOR_COUNT,
    DEFAULT_ARTIFACT_ID,
    DEFAULT_SPIRIT_ID,
    DEFAULT_WEAPON_ID,
    MAX_PLAYERS,
    MAX_TEAM_SIZE,
    MODE_CONFIGS,
    PLAYER,
    TEAM_COLOR_INDICES,
    arenaRadiusFor,
    isSpiritId,
    spawnPointsFor,
    type ArtifactId,
    type GameModeId,
    type SpiritId,
    type TeamId,
    type WeaponId,
} from "./config.ts";
import { makeRng, rngNext, type Rng } from "./rng.ts";

/** 地面平面上的二维点。 */
export interface Vec2 {
    x: number;
    z: number;
}

/** 准星射线：相机位置 + 单位视线方向；由客户端从相机姿态生成，随 input 意图上报。 */
export interface AimRay {
    /** 射线起点（相机位置，世界坐标）。 */
    x: number;
    y: number;
    z: number;
    /** 射线单位方向（与相机视线一致）。 */
    dx: number;
    dy: number;
    dz: number;
}

/** 一名玩家的输入状态（客户端意图写入、内核 step 消费；机器人由 AI 写入）。 */
export interface InputState {
    /** 世界空间移动方向，长度 0..1（已由客户端按镜头方向换算好）。 */
    moveX: number;
    moveZ: number;
    /** 是否按住剑气连发。 */
    fire: boolean;
    /** 是否按住施放当前五行灵器的主动技能（冷却归零才生效）。 */
    spirit: boolean;
    /** 是否按住施放天雷诀（冷却归零才生效）。 */
    thunder: boolean;
    /** 本步是否请求御风冲刺（消费后清零）。 */
    dash: boolean;
    /** 最近一次上报的准星射线；五行灵器主动 / 天雷在其与地面 / 掩体的交点处释放。未提供时为 null。 */
    aim: AimRay | null;
}

/** 玩家状态（含真人、机器人、在线玩家）。 */
export interface PlayerState {
    id: string;
    name: string;
    isBot: boolean;
    /** 4v4 阵营；自由混战为 null。 */
    team: TeamId | null;
    /** 当前武器（剑气）与防御法器：阵亡期间可在选择界面更换，重生时生效。 */
    weaponId: WeaponId;
    artifactId: ArtifactId;
    /** 当前五行灵器（主动 + 被动）：与武器 / 防御法器一起在阵亡期间更换，重生时生效。 */
    spiritId: SpiritId;
    /** 当前护盾值（由护体玉符提供，优先吸收伤害）。 */
    shield: number;
    /** 配色索引 0..7，服务器 / 本地创建时分配，用于渲染层区分阵营颜色。 */
    colorIndex: number;
    x: number;
    z: number;
    /** 水平朝向（弧度，0 朝 +Z）。 */
    yaw: number;
    /** 俯仰（弧度，正数抬头）。 */
    pitch: number;
    hp: number;
    alive: boolean;
    /** 剩余重生等待（秒）。 */
    respawnIn: number;
    /** 重生保护剩余（秒）。 */
    spawnGuard: number;
    /** 剑气冷却。 */
    fireCooldown: number;
    /** 五行灵器主动冷却。 */
    spiritCooldown: number;
    /** 天雷诀冷却。 */
    thunderCooldown: number;
    /** 御风冷却。 */
    dashCooldown: number;
    /** 御风剩余时间。 */
    dashTime: number;
    dashX: number;
    dashZ: number;
    /** 灼烧剩余时间 / 下一跳倒计时 / 施加者 id（离火符）。 */
    burnTime: number;
    burnTick: number;
    burnOwnerId: string;
    /** 定身 / 击倒剩余时间（>0 时无法移动与御风）。 */
    rootTime: number;
    /** 青木缚中心定身锁定（避免站在中心被连续定身）。 */
    vineRootLock: number;
    kills: number;
    deaths: number;
    input: InputState;
}

/** 飞行物种类：剑气 / 兼容保留的符箓（当前玩法只生成剑气）。 */
export type ProjectileKind = "sword" | "talisman";

/** 飞行物状态。 */
export interface BulletState {
    id: number;
    ownerId: string;
    kind: ProjectileKind;
    /** 剑气武器类型（符箓为 null）；决定伤害 / 半径 / 视觉缩放。 */
    weaponId: WeaponId | null;
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    /** 剩余寿命（秒）。 */
    life: number;
}

/** 五行灵器地面区域种类：青木缚藤蔓 / 冰面 / 火区 / 庚金剑阵 / 戊土落石预警。 */
export type ZoneKind = "vines" | "ice" | "fire" | "swordArray" | "rockfall";

/** 场上持续区域 / 延迟落点（纯数据，可 JSON 往返）。 */
export interface ZoneState {
    id: number;
    kind: ZoneKind;
    ownerId: string;
    /** 区域中心（XZ 平面；y 由表现层按地面处理）。 */
    x: number;
    z: number;
    radius: number;
    /** 剩余寿命（秒）；rockfall 在归零时砸落。 */
    life: number;
    /** 初始寿命（表现层进度 / 淡出）。 */
    maxLife: number;
    /** swordArray：剩余飞剑数；其余区域为 0。 */
    remaining: number;
    /** swordArray：被火灼烧后的后续伤害系数；其余区域为 1。 */
    damageScale: number;
    /** 木藤回血 / 剑阵出剑的周期计时。 */
    tick: number;
    /** 火区是否波及队友（离火符点燃藤蔓产生的火区为 true）。 */
    affectsAllies: boolean;
}

/** 对局阶段。 */
export type Phase = "playing" | "over";

/** 内核产出的一次性事件，由 present 消费成特效 / 音效 / 提示，由 server 广播。 */
export type GameEvent =
    | { type: "join"; playerId: string; name: string }
    | { type: "leave"; playerId: string; name: string }
    | { type: "dash"; playerId: string; x: number; z: number }
    | {
          type: "shot";
          ownerId: string;
          kind: ProjectileKind;
          weaponId: WeaponId | null;
          x: number;
          y: number;
          z: number;
          vx: number;
          vy: number;
          vz: number;
      }
    | { type: "hit"; ownerId: string; targetId: string; x: number; y: number; z: number; damage: number }
    | { type: "kill"; killerId: string; killerName: string; victimId: string; victimName: string; x: number; z: number }
    | { type: "impact"; x: number; y: number; z: number; kind: "obstacle" | "wall" }
    | {
          type: "spirit";
          ownerId: string;
          spiritId: SpiritId;
          /** cast = 施法 / 预警；impact = 命中 / 爆裂 / 落地。 */
          phase: "cast" | "impact";
          x: number;
          y: number;
          z: number;
          radius: number;
      }
    | { type: "thunder"; ownerId: string; x: number; z: number; radius: number }
    | { type: "respawn"; playerId: string; x: number; z: number }
    | { type: "end"; winnerId: string | null; winnerName: string; winnerTeam: TeamId | null }
    | { type: "restart" };

/** 完整世界状态。可变，但只能由 rules 里的函数修改。 */
export interface World {
    /** 房间/对局种子，重开不变。 */
    seed: number;
    /** 对局模式：ffa / team4v4。 */
    mode: GameModeId;
    /** 唯一随机源。 */
    rng: Rng;
    /** 累计对局时间（秒）。 */
    time: number;
    /** 剩余时间（秒），归零即结束。 */
    timeLeft: number;
    /** 对局阶段。 */
    phase: Phase;
    /** 胜者玩家 id（4v4 或平局为 null）。 */
    winnerId: string | null;
    /** 胜者昵称（自由混战为玩家名；平局为空串）。 */
    winnerName: string;
    /** 4v4 胜者队伍（自由混战 / 平局为 null）。 */
    winnerTeam: TeamId | null;
    players: PlayerState[];
    bullets: BulletState[];
    /** 五行灵器地面区域 / 延迟落石。 */
    zones: ZoneState[];
    /** 下一颗飞行物的自增 id。 */
    nextBulletId: number;
    /** 下一个地面区域的自增 id。 */
    nextZoneId: number;
    /** 待消费事件；drainEvents 之后清空。 */
    events: GameEvent[];
    /** 已推进的步数，用于复现对拍。 */
    ticks: number;
}

/** 创建一个空世界；玩家通过 addPlayer 加入。 */
export function createWorld(opts: { seed: number; mode?: GameModeId }): World {
    const seed = opts.seed >>> 0;
    const mode = opts.mode ?? "ffa";
    return {
        seed,
        mode,
        rng: makeRng(seed),
        time: 0,
        timeLeft: MODE_CONFIGS[mode].roundSeconds,
        phase: "playing",
        winnerId: null,
        winnerName: "",
        winnerTeam: null,
        players: [],
        bullets: [],
        zones: [],
        nextBulletId: 1,
        nextZoneId: 1,
        events: [],
        ticks: 0,
    };
}

/**
 * 选一个出生点：对候选点计算"到最近存活玩家的距离"，取最大者；
 * 并列时用 rng 决定遍历起点，保证结果可复现。4v4 只在自己的队伍出生点里选。
 */
export function chooseSpawn(world: World, team: TeamId | null = null): Vec2 {
    const points = spawnPointsFor(world.mode, team);
    const count = points.length;
    const start = Math.floor(rngNext(world.rng) * count);
    let best = points[start];
    let bestScore = -1;

    for (let offset = 0; offset < count; offset += 1) {
        const point = points[(start + offset) % count];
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
    return { x: best.x, z: best.z };
}

/** 给新玩家分配空闲配色索引：4v4 按队伍冷 / 暖色组分配，自由混战使用全部 8 色。 */
function allocateColor(world: World, team: TeamId | null): number {
    const used = new Set(world.players.map((player) => player.colorIndex));
    if (world.mode === "team4v4" && team !== null) {
        for (const index of TEAM_COLOR_INDICES[team]) {
            if (!used.has(index)) return index;
        }
        return TEAM_COLOR_INDICES[team][0];
    }
    for (let i = 0; i < COLOR_COUNT; i += 1) {
        if (!used.has(i)) return i;
    }
    return world.players.length % COLOR_COUNT;
}

/** 统计某个 4v4 阵营的当前人数。 */
function countTeam(world: World, team: TeamId): number {
    let count = 0;
    for (const player of world.players) {
        if (player.team === team) count += 1;
    }
    return count;
}

/** 把一名玩家重置为满血存活状态并放到指定出生点（护盾按当前防御法器重置）。 */
function placeAtSpawn(player: PlayerState, point: Vec2): void {
    player.x = point.x;
    player.z = point.z;
    player.hp = PLAYER.maxHp;
    player.alive = true;
    player.respawnIn = 0;
    player.spawnGuard = PLAYER.spawnGuard;
    player.shield = ARTIFACTS[player.artifactId].shield;
    player.dashTime = 0;
    player.dashX = 0;
    player.dashZ = 0;
    player.dashCooldown = 0;
    player.fireCooldown = 0;
    player.spiritCooldown = 0;
    player.thunderCooldown = 0;
    player.burnTime = 0;
    player.burnTick = 0;
    player.burnOwnerId = "";
    player.rootTime = 0;
    player.vineRootLock = 0;
    // 面向场地中心，开局不至于背对人群
    player.yaw = Math.atan2(-point.x, -point.z);
    player.pitch = 0;
    player.input = { moveX: 0, moveZ: 0, fire: false, spirit: false, thunder: false, dash: false, aim: null };
}

/**
 * 加入一名玩家。已存在同 id 时直接返回既有玩家（重连场景）。
 * 4v4 模式下自动平衡分队（也可由 opts.team 指定），每队最多 4 人。
 */
export function addPlayer(
    world: World,
    opts: { id: string; name: string; isBot?: boolean; team?: TeamId; spiritId?: SpiritId }
): PlayerState | null {
    const existing = world.players.find((player) => player.id === opts.id);
    if (existing) return existing;
    if (world.players.length >= MAX_PLAYERS) return null;

    let team: TeamId | null = null;
    if (world.mode === "team4v4") {
        const countA = countTeam(world, "A");
        const countB = countTeam(world, "B");
        if (opts.team !== undefined) {
            if ((opts.team === "A" ? countA : countB) >= MAX_TEAM_SIZE) return null;
            team = opts.team;
        } else if (countA <= countB && countA < MAX_TEAM_SIZE) {
            team = "A";
        } else if (countB < MAX_TEAM_SIZE) {
            team = "B";
        } else {
            return null;
        }
    }

    const spawn = chooseSpawn(world, team);
    const weaponId = DEFAULT_WEAPON_ID;
    const artifactId = DEFAULT_ARTIFACT_ID;
    const spiritId = isSpiritId(opts.spiritId) ? opts.spiritId : DEFAULT_SPIRIT_ID;
    const player: PlayerState = {
        id: opts.id,
        name: opts.name,
        isBot: opts.isBot === true,
        team,
        weaponId,
        artifactId,
        spiritId,
        shield: ARTIFACTS[artifactId].shield,
        colorIndex: allocateColor(world, team),
        x: spawn.x,
        z: spawn.z,
        yaw: 0,
        pitch: 0,
        hp: PLAYER.maxHp,
        alive: true,
        respawnIn: 0,
        spawnGuard: PLAYER.spawnGuard,
        fireCooldown: 0,
        spiritCooldown: 0,
        thunderCooldown: 0,
        dashCooldown: 0,
        dashTime: 0,
        dashX: 0,
        dashZ: 0,
        burnTime: 0,
        burnTick: 0,
        burnOwnerId: "",
        rootTime: 0,
        vineRootLock: 0,
        kills: 0,
        deaths: 0,
        input: { moveX: 0, moveZ: 0, fire: false, spirit: false, thunder: false, dash: false, aim: null },
    };
    placeAtSpawn(player, spawn);
    world.players.push(player);
    world.events.push({ type: "join", playerId: player.id, name: player.name });
    return player;
}

/** 移除玩家（SSE 断开时由 server 调用），同时清掉他还在飞的飞行物。 */
export function removePlayer(world: World, playerId: string): boolean {
    const index = world.players.findIndex((player) => player.id === playerId);
    if (index < 0) return false;
    const [player] = world.players.splice(index, 1);
    world.bullets = world.bullets.filter((bullet) => bullet.ownerId !== playerId);
    world.zones = world.zones.filter((zone) => zone.ownerId !== playerId);
    world.events.push({ type: "leave", playerId: player.id, name: player.name });
    return true;
}

/** 重置回开局状态：保留玩家席位、队伍、配色、武器 / 防御法器 / 五行灵器，清空分数、飞行物、区域与位置。 */
export function resetRound(world: World): void {
    world.time = 0;
    world.timeLeft = MODE_CONFIGS[world.mode].roundSeconds;
    world.phase = "playing";
    world.winnerId = null;
    world.winnerName = "";
    world.winnerTeam = null;
    world.bullets = [];
    world.zones = [];
    world.nextBulletId = 1;
    world.nextZoneId = 1;
    world.ticks = 0;

    const teamIndex: Record<TeamId, number> = { A: 0, B: 0 };
    world.players.forEach((player, index) => {
        let point: Vec2;
        if (world.mode === "team4v4" && player.team !== null) {
            const points = spawnPointsFor("team4v4", player.team);
            const idx = teamIndex[player.team];
            teamIndex[player.team] += 1;
            point = points[idx % points.length];
        } else {
            const points = spawnPointsFor("ffa", null);
            point = points[player.colorIndex % points.length] ?? points[index % points.length];
        }
        player.kills = 0;
        player.deaths = 0;
        placeAtSpawn(player, point);
    });
    world.events.push({ type: "restart" });
}

/** 把坐标夹进当前模式的圆形场地（扣除给定半径）。 */
export function clampToArena(x: number, z: number, radius: number, mode: GameModeId = "ffa"): Vec2 {
    const limit = arenaRadiusFor(mode) - radius;
    const distance = Math.hypot(x, z);
    if (distance <= limit || distance === 0) return { x, z };
    const scale = limit / distance;
    return { x: x * scale, z: z * scale };
}
