/**
 * present · 表现层（低分辨率像素坐标）
 *
 * 定位：把内核快照加工成渲染层能直接画的**低分辨率像素坐标**数据——
 *       插值、正交俯投影、脉动/行走这类纯表现动画、HUD 数值、火花坐标与角色 / 弹体 / 区域视图。
 *
 * 像素化约定：虚拟画布短边固定 180 像素，长边按视口宽高比推导并限制在 180~420；
 *       渲染层把这块低分辨率画布用最近邻放大到屏幕，所有绘制都落在整数像素上。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引渲染库、不碰 DOM、不用随机源。
 */
import {
    ARENA_RADIUS,
    DASH,
    ENERGY,
    KILLS_TO_WIN,
    OBSTACLES,
    PLAYER,
    PLAYER_COLORS,
    ROOT_TUNING,
    ROOTS,
    ROUND_SECONDS,
    SPARKS_PER_PICKUP,
    ULTIMATE,
    type GameEvent,
    type Phase,
    type RootId,
    type Snapshot,
} from "../kernel/index.ts";

/** 同时存在的火花上限；渲染层按它预分配，数量不随事件增长。 */
export const MAX_SPARKS = 128;

/** 同时存在的瞬时爆发特效上限（施法 / 爆裂的 16×16 像素素材）。 */
export const MAX_EFFECTS = 24;

/** 火花存活时间（秒）。 */
export const SPARK_LIFE = 0.45;

/** 虚拟画布短边像素数（固定值，保证竞技场在任意屏幕上都占满短边）。 */
export const PIXEL_SHORT_EDGE = 180;

/** 虚拟画布长边上限：再宽就退化成细长条，取 420（约 21:9）。 */
const PIXEL_LONG_EDGE_MAX = 420;

/** 场地外留白比例：1.12 表示场地直径占短边的 1/1.12。 */
const ARENA_PADDING = 1.12;

/** 灵草表现半径（世界单位，仅用于闪光圈与渲染尺寸）。 */
const GRASS_VIEW_RADIUS = 0.5;

/** 正交俯投影：世界单位 → 虚拟像素。 */
export interface Projection {
    scale: number;
    centerX: number;
    centerY: number;
}

/** 一颗火花在虚拟像素坐标里的样子（复用对象，frame 内就地写入）。 */
export interface SparkView {
    x: number;
    y: number;
    size: number;
    life: number;
    color: string;
}

/** 瞬时爆发特效的语义类型：render 层映射到对应的 16×16 像素素材。 */
export type EffectKind = "fire" | "ultimate" | "blue" | "green";

/** 一条爆发特效在虚拟像素坐标里的样子（复用对象，frame 内就地写入）。 */
export interface EffectView {
    kind: EffectKind;
    x: number;
    y: number;
    alpha: number;
}

/** 一名玩家的像素视图。 */
export interface ViewPlayer {
    id: string;
    name: string;
    isSelf: boolean;
    isBot: boolean;
    color: string;
    rootId: RootId;
    rootColor: string;
    rootElement: string;
    x: number;
    y: number;
    size: number;
    heading: number;
    moving: boolean;
    facingLeft: boolean;
    alive: boolean;
    hpRatio: number;
    energyRatio: number;
    spawnGuard: boolean;
    rooted: boolean;
    slowed: boolean;
    burning: boolean;
    respawnSeconds: number;
}

/** 灵草视图（多个同时存在）。 */
export interface ViewPickup {
    id: number;
    x: number;
    y: number;
    radius: number;
    pulse: number;
}

/** 飞行物视图。 */
export interface ViewProjectile {
    id: number;
    kind: "bolt" | "fireball";
    x: number;
    y: number;
    radius: number;
    color: string;
    accent: string;
}

/** 地面区域视图（冰 / 木 / 落雷预警）。 */
export interface ViewZone {
    id: number;
    kind: "ice" | "wood" | "thunder";
    x: number;
    y: number;
    radius: number;
    lifeRatio: number;
    color: string;
    accent: string;
}

/** 石墩掩体视图（渲染层画在静态背景缓存里）。 */
export interface ViewObstacle {
    x: number;
    y: number;
    radius: number;
}

/** 玩家 → 准星 / 瞄准点的距离辅助线（屏幕虚拟像素坐标；仅桌面指针在画布上瞄准时存在）。 */
export interface ViewAim {
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
}

/** 排行榜 / 结算里的一行玩家数据。 */
export interface HudPlayer {
    id: string;
    name: string;
    isBot: boolean;
    isSelf: boolean;
    kills: number;
    deaths: number;
    color: string;
    rootId: RootId;
    rootElement: string;
    rootName: string;
    alive: boolean;
}

/** 本人状态：生命、灵能、灵根与冷却。 */
export interface HudSelf {
    id: string;
    hp: number;
    hpRatio: number;
    energy: number;
    energyRatio: number;
    alive: boolean;
    respawnSeconds: number;
    rootId: RootId;
    rootElement: string;
    rootName: string;
    skillName: string;
    skillCooldown: number;
    skillMaxCooldown: number;
    dashCooldown: number;
    dashMaxCooldown: number;
    ultimateReady: boolean;
    ultimateRadius: number;
}

/** HUD 数字与文本。render 只写进 DOM，不做取整之类的计算。 */
export interface HudData {
    timeLeft: number;
    seconds: number;
    ratio: number;
    killTarget: number;
    rank: HudPlayer[];
    self: HudSelf;
    winnerId: string | null;
    winnerName: string;
    isOver: boolean;
}

/** 交给渲染层的完整视图数据。sparks / effects 是预分配数组，只有前 sparkCount / effectCount 项有效。 */
export interface ViewModel {
    phase: Phase;
    width: number;
    height: number;
    /** 场地半径（虚拟像素），供渲染画边界与底色。 */
    arenaRadius: number;
    players: ViewPlayer[];
    selfId: string;
    pickups: ViewPickup[];
    projectiles: ViewProjectile[];
    zones: ViewZone[];
    obstacles: ViewObstacle[];
    aim: ViewAim | null;
    effects: EffectView[];
    effectCount: number;
    sparks: SparkView[];
    sparkCount: number;
    hud: HudData;
    /** 表现时钟（秒）：驱动像素角色的待机 / 行走帧。 */
    time: number;
}

/** frame() 的可选参数：虚拟画布尺寸、本人 id 与当前准星瞄准点（null 时不画距离辅助线）。 */
export interface FrameOptions {
    width: number;
    height: number;
    selfId: string;
    aim: { x: number; z: number } | null;
}

/** 内部火花状态（世界坐标 + 速度 + 寿命 + 颜色）。 */
interface SparkState {
    x: number;
    z: number;
    vx: number;
    vz: number;
    life: number;
    maxLife: number;
    size: number;
    color: string;
}

/** 内部爆发特效状态（世界坐标 + 剩余寿命 + 语义类型）。 */
interface EffectState {
    x: number;
    z: number;
    life: number;
    maxLife: number;
    kind: EffectKind;
}

/**
 * 由视口 CSS 尺寸算虚拟画布尺寸。
 * 横屏：高度固定 180，宽度按比例算；竖屏：宽度固定 180，高度按比例算；长边上限 420。
 */
export function pixelVirtualSize(cssWidth: number, cssHeight: number): { width: number; height: number } {
    if (cssWidth >= cssHeight) {
        const height = PIXEL_SHORT_EDGE;
        const width = Math.min(PIXEL_LONG_EDGE_MAX, Math.max(PIXEL_SHORT_EDGE, Math.round((PIXEL_SHORT_EDGE * cssWidth) / cssHeight)));
        return { width, height };
    }
    const width = PIXEL_SHORT_EDGE;
    const height = Math.min(PIXEL_LONG_EDGE_MAX, Math.max(PIXEL_SHORT_EDGE, Math.round((PIXEL_SHORT_EDGE * cssHeight) / cssWidth)));
    return { width, height };
}

/**
 * 由虚拟画布尺寸算投影参数。
 * 用短边定 scale，保证竖屏时场地横向刚好铺满、上下留白，不会把场地切掉。
 */
export function projectionFor(width: number, height: number): Projection {
    return {
        scale: Math.min(width, height) / (2 * ARENA_RADIUS * ARENA_PADDING),
        centerX: width / 2,
        centerY: height / 2,
    };
}

/** 世界平面坐标 → 虚拟画布像素坐标（俯视：x 向右、z 向下）。 */
export function worldToScreen(projection: Projection, x: number, z: number): { x: number; y: number } {
    return {
        x: projection.centerX + x * projection.scale,
        y: projection.centerY + z * projection.scale,
    };
}

/** 虚拟画布像素坐标 → 世界平面坐标。render 层做拾取时用它（投影逻辑只在这里实现一次）。 */
export function screenToWorld(projection: Projection, screenX: number, screenY: number): { x: number; z: number } {
    return {
        x: (screenX - projection.centerX) / projection.scale,
        z: (screenY - projection.centerY) / projection.scale,
    };
}

function lerp(from: number, to: number, t: number): number {
    return from + (to - from) * t;
}

function clamp01(value: number): number {
    if (value < 0) return 0;
    if (value > 1) return 1;
    return value;
}

export class Presenter {
    /** 表现时钟（秒）：只驱动脉动、自转与像素动画帧。 */
    private clock = 0;
    /** 每名玩家上次水平朝向：dx 为 0 时保持原朝向，避免纵向移动时角色左右抖动。 */
    private facingLeft = new Map<string, boolean>();
    /** 火花状态（世界坐标 + 速度 + 寿命 + 颜色）。 */
    private sparks: SparkState[] = [];
    /** 预分配的火花视图，frame 里就地写入，保持每帧零分配。 */
    private sparkViews: SparkView[] = Array.from({ length: MAX_SPARKS }, () => ({ x: 0, y: 0, size: 0, life: 0, color: "#fff3b0" }));
    /** 瞬时爆发特效状态（施法 / 爆裂的 16×16 像素素材）。 */
    private effects: EffectState[] = [];
    /** 预分配的爆发特效视图。 */
    private effectViews: EffectView[] = Array.from({ length: MAX_EFFECTS }, () => ({ kind: "fire" as EffectKind, x: 0, y: 0, alpha: 0 }));

    /** 追加一颗火花；超出固定容量时丢弃最旧的。 */
    private pushSpark(x: number, z: number, vx: number, vz: number, color: string, size: number): void {
        if (this.sparks.length >= MAX_SPARKS) this.sparks.shift();
        this.sparks.push({ x, z, vx, vz, life: SPARK_LIFE, maxLife: SPARK_LIFE, size, color });
    }

    /** 追加一条瞬时爆发特效；超出固定容量时丢弃最旧的。 */
    private pushEffect(kind: EffectKind, x: number, z: number, life: number): void {
        if (this.effects.length >= MAX_EFFECTS) this.effects.shift();
        this.effects.push({ x, z, life, maxLife: life, kind });
    }

    /**
     * 以 (x, z) 为中心爆一圈火花；方向按序号均分，不使用随机源。
     * colors 可以是单色或两色交替；count 为火花总数。
     */
    private spawnBurst(x: number, z: number, count: number, colors: string | [string, string], speed: number, size: number): void {
        const phase = (this.sparks.length % 13) * 0.17;
        for (let i = 0; i < count; i += 1) {
            const angle = (Math.PI * 2 * i) / count + phase;
            const variation = 0.65 + ((i * 7) % 5) * 0.14;
            const color = typeof colors === "string" ? colors : i % 2 === 0 ? colors[0] : colors[1];
            this.pushSpark(
                x,
                z,
                Math.cos(angle) * speed * variation,
                Math.sin(angle) * speed * variation,
                color,
                size
            );
        }
    }

    /** 消费内核事件：转化为火花爆点；restart 清空全部表现粒子。 */
    consume(events: GameEvent[]): void {
        for (const event of events) {
            switch (event.type) {
                case "pickup":
                    this.spawnBurst(event.x, event.z, SPARKS_PER_PICKUP, ["#ffe066", "#b8f28b"], 2.2, 0.16);
                    break;
                case "cast": {
                    const root = ROOTS[event.rootId];
                    this.spawnBurst(event.x, event.z, 8, [root.color, root.accent], 2.4, 0.18);
                    if (event.rootId === "ice") this.pushEffect("blue", event.x, event.z, 0.28);
                    else if (event.rootId === "wood") this.pushEffect("green", event.x, event.z, 0.28);
                    break;
                }
                case "explode": {
                    const root = event.rootId ? ROOTS[event.rootId] : null;
                    const colors: [string, string] = root ? [root.color, root.accent] : ["#ffe066", "#fff3b0"];
                    const count = event.kind === "ultimate" ? 26 : event.kind === "thunder" ? 14 : 16;
                    const speed = event.kind === "ultimate" ? 5.0 : 3.8;
                    this.spawnBurst(event.x, event.z, count, colors, speed, 0.24);
                    if (event.kind === "fireball") this.pushEffect("fire", event.x, event.z, 0.3);
                    else if (event.kind === "ultimate") this.pushEffect("ultimate", event.x, event.z, 0.42);
                    else this.pushEffect("blue", event.x, event.z, 0.3);
                    break;
                }
                case "hit": {
                    const color = event.rootId ? ROOTS[event.rootId].color : "#fff3b0";
                    this.spawnBurst(event.x, event.z, 5, [color, "#ffffff"], 2.8, 0.14);
                    break;
                }
                case "kill":
                    this.spawnBurst(event.x, event.z, 10, ["#ffe066", "#ff8a3d"], 4.0, 0.22);
                    break;
                case "respawn":
                    this.spawnBurst(event.x, event.z, 6, ["#9bf6ff", "#ffffff"], 2.4, 0.15);
                    break;
                case "restart":
                    this.sparks = [];
                    this.effects = [];
                    this.facingLeft.clear();
                    break;
                case "join":
                case "leave":
                case "shoot":
                case "end":
                    break;
            }
        }
    }

    /** 推进表现动画：火花寿命衰减 + 位置漂移 + 时钟。 */
    update(dt: number): void {
        this.clock += dt;

        for (let i = this.sparks.length - 1; i >= 0; i -= 1) {
            const spark = this.sparks[i];
            spark.life -= dt;
            if (spark.life <= 0) {
                this.sparks[i] = this.sparks[this.sparks.length - 1];
                this.sparks.pop();
                continue;
            }
            spark.x += spark.vx * dt;
            spark.z += spark.vz * dt;
            const drag = Math.max(0, 1 - 2.8 * dt);
            spark.vx *= drag;
            spark.vz *= drag;
        }

        for (let i = this.effects.length - 1; i >= 0; i -= 1) {
            const effect = this.effects[i];
            effect.life -= dt;
            if (effect.life <= 0) {
                this.effects[i] = this.effects[this.effects.length - 1];
                this.effects.pop();
            }
        }
    }

    /**
     * 生成视图数据。
     * @param cur   最新快照
     * @param prev  上一快照
     * @param alpha 当前帧在 prev→cur 之间的位置（0..1）
     * @param opts  width / height：虚拟画布尺寸；selfId：本人玩家 id
     */
    frame(cur: Snapshot, prev: Snapshot, alpha: number, opts: FrameOptions): ViewModel {
        const t = clamp01(alpha);
        const projection = projectionFor(opts.width, opts.height);

        const players: ViewPlayer[] = cur.players.map((player) => {
            const prevPlayer = prev.players.find((candidate) => candidate.id === player.id) ?? player;
            const worldX = lerp(prevPlayer.x, player.x, t);
            const worldZ = lerp(prevPlayer.z, player.z, t);
            const dx = player.x - prevPlayer.x;
            const dz = player.z - prevPlayer.z;
            const moving = Math.hypot(dx, dz) > 0.002;
            let facingLeft = this.facingLeft.get(player.id) ?? false;
            if (dx < -0.001) facingLeft = true;
            else if (dx > 0.001) facingLeft = false;
            this.facingLeft.set(player.id, facingLeft);

            const screen = worldToScreen(projection, worldX, worldZ);
            const root = ROOTS[player.rootId];
            const color = PLAYER_COLORS[player.colorIndex % PLAYER_COLORS.length];
            return {
                id: player.id,
                name: player.name,
                isSelf: player.id === opts.selfId,
                isBot: player.isBot,
                color,
                rootId: player.rootId,
                rootColor: root.color,
                rootElement: root.element,
                x: screen.x,
                y: screen.y,
                size: PLAYER.size * projection.scale,
                heading: player.heading,
                moving,
                facingLeft,
                alive: player.alive,
                hpRatio: clamp01(player.hp / PLAYER.maxHp),
                energyRatio: clamp01(player.energy / ENERGY.max),
                spawnGuard: player.spawnGuard > 0,
                rooted: player.rootTime > 0,
                slowed: player.slowTime > 0,
                burning: player.burnTime > 0,
                respawnSeconds: Math.max(1, Math.ceil(player.respawnIn)),
            };
        });

        const pickups: ViewPickup[] = cur.pickups.map((pickup) => {
            const prevPickup = prev.pickups.find((candidate) => candidate.id === pickup.id) ?? pickup;
            const worldX = lerp(prevPickup.x, pickup.x, t);
            const worldZ = lerp(prevPickup.z, pickup.z, t);
            const screen = worldToScreen(projection, worldX, worldZ);
            return {
                id: pickup.id,
                x: screen.x,
                y: screen.y,
                radius: GRASS_VIEW_RADIUS * projection.scale,
                pulse: 1 + Math.sin(this.clock * 4 + pickup.id * 1.3) * 0.15,
            };
        });

        const projectiles: ViewProjectile[] = cur.projectiles.map((projectile) => {
            const prevProjectile = prev.projectiles.find((candidate) => candidate.id === projectile.id) ?? projectile;
            const worldX = lerp(prevProjectile.x, projectile.x, t);
            const worldZ = lerp(prevProjectile.z, projectile.z, t);
            const screen = worldToScreen(projection, worldX, worldZ);
            const owner = cur.players.find((player) => player.id === projectile.ownerId);
            const color = projectile.kind === "fireball" ? ROOTS.fire.color : owner ? ROOTS[owner.rootId].color : "#fff3b0";
            const accent = projectile.kind === "fireball" ? ROOTS.fire.accent : "#ffffff";
            return {
                id: projectile.id,
                kind: projectile.kind,
                x: screen.x,
                y: screen.y,
                radius: projectile.radius * projection.scale,
                color,
                accent,
            };
        });

        const zones: ViewZone[] = cur.zones.map((zone) => {
            const screen = worldToScreen(projection, zone.x, zone.z);
            const colorKey: RootId = zone.kind === "ice" ? "ice" : zone.kind === "wood" ? "wood" : "thunder";
            const root = ROOTS[colorKey];
            return {
                id: zone.id,
                kind: zone.kind,
                x: screen.x,
                y: screen.y,
                radius: zone.radius * projection.scale,
                lifeRatio: zone.maxLife > 0 ? clamp01(zone.life / zone.maxLife) : 0,
                color: root.color,
                accent: root.accent,
            };
        });

        const obstacles: ViewObstacle[] = OBSTACLES.map((obstacle) => {
            const screen = worldToScreen(projection, obstacle.x, obstacle.z);
            return { x: screen.x, y: screen.y, radius: obstacle.radius * projection.scale };
        });

        // 玩家 → 准星距离辅助线：只在对局进行中、本人存活且桌面指针当前在画布上瞄准时显示。
        let aim: ViewAim | null = null;
        if (opts.aim && cur.phase === "playing") {
            const selfView = players.find((player) => player.id === opts.selfId);
            if (selfView && selfView.alive) {
                const target = worldToScreen(projection, opts.aim.x, opts.aim.z);
                aim = { fromX: selfView.x, fromY: selfView.y, toX: target.x, toY: target.y };
            }
        }

        let effectCount = 0;
        for (const effect of this.effects) {
            const point = worldToScreen(projection, effect.x, effect.z);
            const view = this.effectViews[effectCount];
            view.kind = effect.kind;
            view.x = point.x;
            view.y = point.y;
            view.alpha = clamp01(effect.life / effect.maxLife);
            effectCount += 1;
        }

        let sparkCount = 0;
        for (const spark of this.sparks) {
            const point = worldToScreen(projection, spark.x, spark.z);
            const view = this.sparkViews[sparkCount];
            const ratio = spark.life / spark.maxLife;
            view.x = point.x;
            view.y = point.y;
            view.size = Math.max(1, Math.round(spark.size * (0.56 + ratio * 0.44) * projection.scale));
            view.life = spark.life;
            view.color = spark.color;
            sparkCount += 1;
        }

        const rankSource = [...cur.players].sort((a, b) => {
            if (b.kills !== a.kills) return b.kills - a.kills;
            if (a.deaths !== b.deaths) return a.deaths - b.deaths;
            return a.colorIndex - b.colorIndex;
        });
        const rank: HudPlayer[] = rankSource.map((player) => {
            const root = ROOTS[player.rootId];
            return {
                id: player.id,
                name: player.name,
                isBot: player.isBot,
                isSelf: player.id === opts.selfId,
                kills: player.kills,
                deaths: player.deaths,
                color: PLAYER_COLORS[player.colorIndex % PLAYER_COLORS.length],
                rootId: player.rootId,
                rootElement: root.element,
                rootName: root.name,
                alive: player.alive,
            };
        });

        const self = cur.players.find((player) => player.id === opts.selfId) ?? cur.players[0];
        if (!self) throw new Error("presenter.frame: 快照里没有任何玩家");
        const selfRoot = ROOTS[self.rootId];
        const selfHud: HudSelf = {
            id: self.id,
            hp: Math.round(self.hp),
            hpRatio: clamp01(self.hp / PLAYER.maxHp),
            energy: Math.round(self.energy),
            energyRatio: clamp01(self.energy / ENERGY.max),
            alive: self.alive,
            respawnSeconds: Math.max(1, Math.ceil(self.respawnIn)),
            rootId: self.rootId,
            rootElement: selfRoot.element,
            rootName: selfRoot.name,
            skillName: selfRoot.skillName,
            skillCooldown: self.skillCooldown,
            skillMaxCooldown: ROOT_TUNING[self.rootId].cooldown,
            dashCooldown: self.dashCooldown,
            dashMaxCooldown: DASH.cooldown,
            ultimateReady: self.energy >= ENERGY.max,
            ultimateRadius: ULTIMATE.radius,
        };

        return {
            phase: cur.phase,
            width: opts.width,
            height: opts.height,
            arenaRadius: ARENA_RADIUS * projection.scale,
            players,
            selfId: opts.selfId,
            pickups,
            projectiles,
            zones,
            obstacles,
            aim,
            effects: this.effectViews,
            effectCount,
            sparks: this.sparkViews,
            sparkCount,
            hud: {
                timeLeft: cur.timeLeft,
                seconds: Math.ceil(cur.timeLeft),
                ratio: clamp01(cur.timeLeft / ROUND_SECONDS),
                killTarget: KILLS_TO_WIN,
                rank,
                self: selfHud,
                winnerId: cur.winnerId,
                winnerName: cur.winnerName,
                isOver: cur.phase === "over",
            },
            time: this.clock,
        };
    }
}
