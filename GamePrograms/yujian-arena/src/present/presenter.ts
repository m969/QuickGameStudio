/**
 * present · 表现层
 *
 * 定位：把内核快照加工成渲染层能直接用的视图数据（ViewModel）——
 *       多玩家插值、TPS 相机姿态、剑气 / 符箓插值、事件火花 / 冲击波 / 击杀提示 / 音效队列、
 *       排行榜与 HUD 数值（含技能冷却）。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three、不碰 DOM、不使用真实随机源与时钟 API。
 *       火花方向用"事件坐标 + 序号"算出来，确定且无需 rng；时钟由 client 通过 update(dt) 喂入。
 */
import {
    DASH,
    MODE_CONFIGS,
    PLAYER,
    SPIRITS,
    SPIRIT_TUNING,
    THUNDER,
    WEAPONS,
    obstaclePose,
    obstaclesFor,
    type ArtifactId,
    type GameModeId,
    type SpiritId,
    type TeamId,
    type WeaponId,
    type ZoneState,
} from "../kernel/index.ts";
import type { GameEvent, ProjectileKind, Snapshot } from "../kernel/index.ts";
import { cameraPose, type CameraPose } from "./camera.ts";

/** 同时存在的火花上限；渲染层实例化容量与它对齐。 */
export const MAX_SPARKS = 128;

/** 火花存活时间（秒）。 */
export const SPARK_LIFE = 0.42;

/** 火花半径（性能参数，render 建几何体用）。 */
export const SPARK_SIZE = 0.12;

/** 击杀提示同时最多保留条数。 */
export const MAX_FEED = 4;

/** 提示存活时间（秒）。 */
export const FEED_LIFE = 4.5;

/** 命中准星反馈时长（秒）。 */
export const HIT_MARKER_LIFE = 0.22;

/** 冲击波 / 雷击光柱同时存在的上限；渲染层实例化容量与它对齐。 */
export const MAX_SHOCKWAVES = 16;

/** 符箓爆炸冲击波 / 天雷冲击波存活时间（秒）。 */
export const SHOCKWAVE_LIFE = 0.46;
export const THUNDER_WAVE_LIFE = 0.52;

/** 玩家配色表（8 套）：内核只存 colorIndex，颜色在这里统一给 HUD / 渲染层取用。 */
export const PLAYER_PALETTES: Array<{ base: number; shadow: number; css: string }> = [
    { base: 0x4fe3d0, shadow: 0x1f9e95, css: "#4fe3d0" },
    { base: 0xffb056, shadow: 0xc46a2a, css: "#ffb056" },
    { base: 0xb58cff, shadow: 0x7450c4, css: "#b58cff" },
    { base: 0x8fe36a, shadow: 0x4d9e3a, css: "#8fe36a" },
    { base: 0xffd76a, shadow: 0xc79a30, css: "#ffd76a" },
    { base: 0xff8ab5, shadow: 0xc24c7a, css: "#ff8ab5" },
    { base: 0xff6b5e, shadow: 0xc23a32, css: "#ff6b5e" },
    { base: 0x5ecbff, shadow: 0x2a82c2, css: "#5ecbff" },
];

/** 取某个配色索引对应的色板项（越界回落到 0 号）。 */
export function paletteOf(colorIndex: number): { base: number; shadow: number; css: string } {
    return PLAYER_PALETTES[colorIndex % PLAYER_PALETTES.length] ?? PLAYER_PALETTES[0];
}

/** 一颗表现层火花。 */
export interface Spark {
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    life: number;
    color: number;
}

/** 五行灵器 / 天雷落点的地面冲击波（render 画成扩散光环 + 雷击光柱）。 */
export interface Shockwave {
    x: number;
    z: number;
    radius: number;
    life: number;
    maxLife: number;
    kind: "explode" | "thunder" | "spirit";
    color: number;
}

/** 飘字 / 击杀提示条目。 */
export interface FeedItem {
    text: string;
    life: number;
    color: string;
}

/** 程序化音效的种类（由 render/audio.ts 合成）。 */
export type SoundKind =
    | "sword"
    | "spirit"
    | "explode"
    | "thunder"
    | "hit"
    | "hitConfirm"
    | "guard"
    | "kill"
    | "death"
    | "impact"
    | "dash"
    | "respawn"
    | "join"
    | "leave"
    | "victory"
    | "defeat"
    | "restart";

/** 交给渲染层播放的一条音效（含距离衰减后的音量与左右声像）。 */
export interface SoundCue {
    kind: SoundKind;
    gain: number;
    pan: number;
}

/** 表现层内部暂存的空间音源，等 frame 时按本地玩家位置 / 朝向结算增益与声像。 */
interface RawSound {
    kind: SoundKind;
    gain: number;
    spatial: boolean;
    x: number;
    z: number;
}

/** 渲染层用的玩家视图（已插值）。 */
export interface ViewPlayer {
    id: string;
    name: string;
    isBot: boolean;
    isSelf: boolean;
    team: TeamId | null;
    weaponId: WeaponId;
    artifactId: ArtifactId;
    spiritId: SpiritId;
    shield: number;
    colorIndex: number;
    color: string;
    baseColor: number;
    shadowColor: number;
    x: number;
    y: number;
    z: number;
    yaw: number;
    pitch: number;
    hp: number;
    maxHp: number;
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

/** 移动掩体的当前位姿（由表现层按插值后的世界时间计算，渲染层只负责移动模型）。 */
export interface MovingObstacleView {
    id: string;
    x: number;
    z: number;
}

/** 渲染层用的飞行物视图（已插值）。 */
export interface ViewBullet {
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
    baseColor: number;
    /** 剑气视觉缩放（来自武器表）；符箓为 1。 */
    scale: number;
}

/** 排行榜条目。 */
export interface RankEntry {
    id: string;
    name: string;
    kills: number;
    deaths: number;
    isSelf: boolean;
    isBot: boolean;
    team: TeamId | null;
    color: string;
}

/** HUD 要显示的完整数据；render 只负责写 DOM，不做规则计算。 */
export interface HudData {
    mode: GameModeId;
    modeTitle: string;
    teamMode: boolean;
    selfTeam: TeamId | null;
    teamKillsA: number;
    teamKillsB: number;
    seconds: number;
    ratio: number;
    scoreLimit: number;
    selfHp: number;
    selfMaxHp: number;
    selfShield: number;
    selfWeaponId: WeaponId;
    selfArtifactId: ArtifactId;
    selfSpiritId: SpiritId;
    selfAlive: boolean;
    respawnSeconds: number;
    selfKills: number;
    selfDeaths: number;
    selfRank: number;
    totalPlayers: number;
    ranking: RankEntry[];
    hitMarker: number;
    phase: "playing" | "over";
    winnerName: string;
    winnerTeam: TeamId | null;
    selfWon: boolean;
    feed: FeedItem[];
    room: string;
    online: boolean;
    /** 三个主动技能的剩余冷却（秒；0 = 就绪，保留一位小数）。 */
    spiritCd: number;
    thunderCd: number;
    dashCd: number;
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    mode: GameModeId;
    time: number;
    phase: "playing" | "over";
    selfId: string;
    self: ViewPlayer;
    players: ViewPlayer[];
    bullets: ViewBullet[];
    /** 五行灵器地面区域 / 延迟落石（直接透传内核快照，渲染层按 zones 绘制）。 */
    zones: ZoneState[];
    camera: CameraPose;
    hud: HudData;
    sparks: Spark[];
    sounds: SoundCue[];
    shockwaves: Shockwave[];
    movingObstacles: MovingObstacleView[];
}

/** 线性插值。 */
function lerp(from: number, to: number, t: number): number {
    return from + (to - from) * t;
}

/** 角度插值：走最短弧，避免跨 ±π 时转一整圈。 */
function lerpAngle(from: number, to: number, t: number): number {
    let delta = to - from;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    return from + delta * t;
}

/** 冷却剩余秒数：0 保持 0，其它向上取到 0.1 秒便于显示。 */
function displayCooldown(value: number): number {
    if (value <= 0) return 0;
    return Math.ceil(value * 10) / 10;
}

export class Presenter {
    /** 表现时钟（秒）：驱动漂浮、提示淡出、音效队列等，与对局时间无关。 */
    private clock = 0;
    private sparks: Spark[] = [];
    private feed: FeedItem[] = [];
    private shockwaves: Shockwave[] = [];
    private hitMarker = 0;
    /** 火花序号：用来算确定性散射角（不消耗 rng）。 */
    private sparkSeq = 0;
    /** 本帧待结算的音效队列（frame 时按距离 / 声像换算并清空）。 */
    private rawSounds: RawSound[] = [];
    /** 上一帧本地玩家所在队伍：供终局事件判断胜利 / 失败音效（4v4）。 */
    private selfTeam: TeamId | null = null;

    /**
     * 消费内核事件。
     * @param events 内核产出的一次性事件
     * @param selfId 本地玩家 id：命中反馈与命中选择只对本人生效
     */
    consume(events: GameEvent[], selfId: string): void {
        for (const event of events) {
            switch (event.type) {
                case "shot": {
                    const angle = this.sparkSeq * 2.399;
                    this.sparkSeq += 1;
                    const mine = event.ownerId === selfId;
                    if (event.kind === "sword") {
                        for (let i = 0; i < 3; i += 1) {
                            const spread = (i - 1) * 0.35;
                            this.pushSpark(
                                event.x,
                                event.y,
                                event.z,
                                event.vx * 0.06 + Math.cos(angle + spread) * 1.4,
                                event.vy * 0.06 + Math.sin(angle + spread) * 1.4,
                                event.vz * 0.06 + Math.sin(angle) * 1.4,
                                0.18,
                                0x9ff7ff
                            );
                        }
                        // 剑气每次连发都要能听清：本人施放给较高基础音量，他人空间衰减后仍可辨认
                        this.pushSound("sword", mine ? 0.78 : 0.55, !mine, event.x, event.z);
                    } else {
                        for (let i = 0; i < 4; i += 1) {
                            this.pushSpark(
                                event.x,
                                event.y,
                                event.z,
                                event.vx * 0.05 + Math.cos(angle + i * 1.4) * 1.3,
                                event.vy * 0.05 + Math.sin(angle + i * 1.4) * 1.3,
                                event.vz * 0.05 + Math.sin(angle + i) * 1.3,
                                0.22,
                                0xffd76a
                            );
                        }
                        this.pushSound("spirit", mine ? 0.55 : 0.4, !mine, event.x, event.z);
                    }
                    break;
                }
                case "hit": {
                    const guarded = event.damage === 0;
                    this.burst(event.x, event.y, event.z, guarded ? 4 : 7, guarded ? 0x8ff0ff : 0xffe08a, 3.4);
                    if (guarded) {
                        const nearSelf = event.targetId === selfId || event.ownerId === selfId;
                        this.pushSound("guard", nearSelf ? 0.6 : 0.35, !nearSelf, event.x, event.z);
                    } else if (event.ownerId === selfId) {
                        this.hitMarker = HIT_MARKER_LIFE;
                        this.pushSound("hitConfirm", 0.75, false, 0, 0);
                    } else {
                        const onSelf = event.targetId === selfId;
                        this.pushSound("hit", onSelf ? 0.65 : 0.32, !onSelf, event.x, event.z);
                    }
                    break;
                }
                case "kill": {
                    this.burst(event.x, 1.1, event.z, 18, 0xff7ac8, 5.2);
                    this.pushFeed(`${event.killerName || "环境"} 击败了 ${event.victimName}`, "#ffe08a");
                    if (event.victimId === selfId) {
                        this.pushSound("death", 0.8, false, 0, 0);
                    } else if (event.killerId === selfId) {
                        this.hitMarker = HIT_MARKER_LIFE;
                        this.pushSound("kill", 0.7, false, 0, 0);
                    } else {
                        this.pushSound("kill", 0.45, true, event.x, event.z);
                    }
                    break;
                }
                case "impact": {
                    this.burst(event.x, event.y, event.z, 4, event.kind === "wall" ? 0xbff6ff : 0xffe08a, 2.6);
                    this.pushSound("impact", event.kind === "wall" ? 0.24 : 0.32, true, event.x, event.z);
                    break;
                }
                case "spirit": {
                    const def = SPIRITS[event.spiritId];
                    const mine = event.ownerId === selfId;
                    if (event.phase === "cast") {
                        // 施法 / 预警：灵器本色爆点 + 扩散光环
                        this.burst(event.x, Math.max(0.25, event.y * 0.5 + 0.2), event.z, 12, def.color, 3.8);
                        this.pushShockwave(
                            event.x,
                            event.z,
                            event.radius,
                            SHOCKWAVE_LIFE,
                            "spirit",
                            def.color
                        );
                        this.pushSound("spirit", mine ? 0.62 : 0.46, !mine, event.x, event.z);
                    } else if (event.spiritId === "fire" || event.spiritId === "earth") {
                        // 离火符爆裂 / 戊土落石砸地：大爆点 + 冲击波 + 爆响
                        this.burst(event.x, Math.max(0.35, event.y), event.z, 20, def.color, 5.4);
                        this.pushShockwave(
                            event.x,
                            event.z,
                            event.radius,
                            event.spiritId === "earth" ? 0.62 : SHOCKWAVE_LIFE,
                            "spirit",
                            def.color
                        );
                        this.pushSound("explode", mine ? 0.9 : 0.78, true, event.x, event.z);
                    } else {
                        // 剑阵出剑 / 藤蔓 / 冰面等交互命中
                        this.burst(event.x, Math.max(0.35, event.y), event.z, 8, def.color, 3.2);
                        this.pushSound(event.spiritId === "metal" ? "sword" : "impact", mine ? 0.5 : 0.38, !mine, event.x, event.z);
                    }
                    break;
                }
                case "thunder": {
                    this.burst(event.x, 0.8, event.z, 14, 0xc9a7ff, 4.2);
                    this.pushShockwave(event.x, event.z, event.radius, THUNDER_WAVE_LIFE, "thunder", 0xc9a7ff);
                    this.pushSound("thunder", 1.0, true, event.x, event.z);
                    break;
                }
                case "dash": {
                    this.burst(event.x, 0.35, event.z, 6, 0xbfe9ff, 2.2);
                    const mine = event.playerId === selfId;
                    this.pushSound("dash", mine ? 0.55 : 0.35, !mine, event.x, event.z);
                    break;
                }
                case "respawn": {
                    this.burst(event.x, 0.6, event.z, 10, 0x9ff7ff, 3.0);
                    const mine = event.playerId === selfId;
                    this.pushSound("respawn", mine ? 0.7 : 0.32, !mine, event.x, event.z);
                    break;
                }
                case "join": {
                    this.pushFeed(`${event.name} 加入了战斗`, "#9ff7ff");
                    this.pushSound("join", 0.3, false, 0, 0);
                    break;
                }
                case "leave": {
                    this.pushFeed(`${event.name} 离开了战斗`, "#b9c6dd");
                    this.pushSound("leave", 0.25, false, 0, 0);
                    break;
                }
                case "end": {
                    const won =
                        (event.winnerId !== null && event.winnerId === selfId) ||
                        (event.winnerTeam !== null && this.selfTeam !== null && event.winnerTeam === this.selfTeam);
                    const draw = event.winnerId === null && event.winnerTeam === null;
                    this.pushSound(won ? "victory" : "defeat", draw ? 0.55 : 0.75, false, 0, 0);
                    break;
                }
                case "restart": {
                    this.pushSound("restart", 0.4, false, 0, 0);
                    break;
                }
            }
        }
    }

    /** 推进表现动画（火花寿命、提示淡出、冲击波、命中反馈）。由 client 每帧调用。 */
    update(dt: number): void {
        this.clock += dt;
        this.hitMarker = Math.max(0, this.hitMarker - dt);

        for (let i = this.sparks.length - 1; i >= 0; i -= 1) {
            const spark = this.sparks[i];
            spark.life -= dt;
            if (spark.life <= 0) {
                this.sparks[i] = this.sparks[this.sparks.length - 1];
                this.sparks.pop();
                continue;
            }
            spark.x += spark.vx * dt;
            spark.y += spark.vy * dt;
            spark.z += spark.vz * dt;
            spark.vy -= 8 * dt;
            if (spark.y < 0.05) {
                spark.y = 0.05;
                spark.vy = 0;
            }
        }

        for (let i = this.shockwaves.length - 1; i >= 0; i -= 1) {
            const wave = this.shockwaves[i];
            wave.life -= dt;
            if (wave.life <= 0) this.shockwaves.splice(i, 1);
        }

        for (let i = this.feed.length - 1; i >= 0; i -= 1) {
            this.feed[i].life -= dt;
            if (this.feed[i].life <= 0) this.feed.splice(i, 1);
        }
    }

    /**
     * 生成视图数据。
     * @param cur   最新快照
     * @param prev  上一快照
     * @param alpha 当前帧在 prev→cur 之间的位置（0..1）
     * @param opts  selfId / aspect / 本地预测视角 / 房间信息
     */
    frame(
        cur: Snapshot,
        prev: Snapshot,
        alpha: number,
        opts: {
            selfId: string;
            aspect: number;
            viewYaw: number;
            viewPitch: number;
            room: string;
            online: boolean;
        }
    ): ViewModel {
        const mode = cur.mode;
        const modeConfig = MODE_CONFIGS[mode];
        const modeObstacles = obstaclesFor(mode);
        const prevById = new Map(prev.players.map((player) => [player.id, player]));

        const players: ViewPlayer[] = cur.players.map((player) => {
            const before = prevById.get(player.id) ?? player;
            const isSelf = player.id === opts.selfId;
            // 本人视角用客户端预测 yaw/pitch，避免鼠标转动被 15Hz 快照拖慢
            const yaw = isSelf ? opts.viewYaw : lerpAngle(before.yaw, player.yaw, alpha);
            const pitch = isSelf ? opts.viewPitch : lerp(before.pitch, player.pitch, alpha);
            const palette = paletteOf(player.colorIndex);
            return {
                id: player.id,
                name: player.name,
                isBot: player.isBot,
                isSelf,
                team: player.team,
                weaponId: player.weaponId,
                artifactId: player.artifactId,
                spiritId: player.spiritId,
                shield: player.shield,
                colorIndex: player.colorIndex,
                color: palette.css,
                baseColor: palette.base,
                shadowColor: palette.shadow,
                x: lerp(before.x, player.x, alpha),
                y: 0,
                z: lerp(before.z, player.z, alpha),
                yaw,
                pitch,
                hp: player.hp,
                maxHp: PLAYER.maxHp,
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
            };
        });

        const self = players.find((player) => player.isSelf);
        if (!self) throw new Error(`present: 快照里没有本地玩家 ${opts.selfId}`);
        this.selfTeam = self.team;

        // 障碍物运动使用插值后的世界时间（与服务端内核步进时间对齐）；
        // 掩体不再按视线遮挡隐藏敌人，玩家模型与姓名牌始终显示。
        const worldTime = cur.time >= prev.time ? lerp(prev.time, cur.time, alpha) : cur.time;
        const movingObstacles: MovingObstacleView[] = [];
        for (const obstacle of modeObstacles) {
            if (!obstacle.motion) continue;
            const pose = obstaclePose(obstacle, worldTime);
            movingObstacles.push({ id: obstacle.id, x: pose.x, z: pose.z });
        }

        // 飞行物按 id 在相邻快照之间插值；新出现的飞行物直接取当前位置
        const prevBullets = new Map(prev.bullets.map((bullet) => [bullet.id, bullet]));
        const colorByOwner = new Map(players.map((player) => [player.id, player.baseColor]));
        const bullets: ViewBullet[] = cur.bullets.map((bullet) => {
            const before = prevBullets.get(bullet.id);
            return {
                id: bullet.id,
                ownerId: bullet.ownerId,
                kind: bullet.kind,
                weaponId: bullet.weaponId,
                x: before ? lerp(before.x, bullet.x, alpha) : bullet.x,
                y: before ? lerp(before.y, bullet.y, alpha) : bullet.y,
                z: before ? lerp(before.z, bullet.z, alpha) : bullet.z,
                vx: bullet.vx,
                vy: bullet.vy,
                vz: bullet.vz,
                life: bullet.life,
                baseColor: colorByOwner.get(bullet.ownerId) ?? 0x9ff7ff,
                scale: bullet.weaponId ? (WEAPONS[bullet.weaponId]?.scale ?? 0.94) : 1,
            };
        });

        const camera = cameraPose({ x: self.x, z: self.z, yaw: self.yaw, pitch: self.pitch }, { aspect: opts.aspect });

        const ranking: RankEntry[] = [...players]
            .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.id.localeCompare(b.id))
            .map((player) => ({
                id: player.id,
                name: player.name,
                kills: player.kills,
                deaths: player.deaths,
                isSelf: player.isSelf,
                isBot: player.isBot,
                team: player.team,
                color: player.color,
            }));
        const selfRank = ranking.findIndex((entry) => entry.isSelf) + 1;

        let teamKillsA = 0;
        let teamKillsB = 0;
        if (modeConfig.teamMode) {
            for (const player of players) {
                if (player.team === "A") teamKillsA += player.kills;
                else if (player.team === "B") teamKillsB += player.kills;
            }
        }
        const winnerTeam = cur.winnerTeam;
        const selfWon =
            winnerTeam !== null ? winnerTeam === self.team : cur.winnerId !== null && cur.winnerId === opts.selfId;
        const winnerName = winnerTeam !== null ? `${winnerTeam} 队` : cur.winnerName;

        const hud: HudData = {
            mode,
            modeTitle: modeConfig.title,
            teamMode: modeConfig.teamMode,
            selfTeam: self.team,
            teamKillsA,
            teamKillsB,
            seconds: Math.ceil(cur.timeLeft),
            ratio: cur.timeLeft / modeConfig.roundSeconds,
            scoreLimit: modeConfig.killsToWin,
            selfHp: self.hp,
            selfMaxHp: self.maxHp,
            selfShield: self.shield,
            selfWeaponId: self.weaponId,
            selfArtifactId: self.artifactId,
            selfSpiritId: self.spiritId,
            selfAlive: self.alive,
            respawnSeconds: Math.ceil(self.respawnIn),
            selfKills: self.kills,
            selfDeaths: self.deaths,
            selfRank,
            totalPlayers: players.length,
            ranking,
            hitMarker: this.hitMarker / HIT_MARKER_LIFE,
            phase: cur.phase,
            winnerName,
            winnerTeam,
            selfWon,
            feed: this.feed,
            room: opts.room,
            online: opts.online,
            spiritCd: displayCooldown(self.spiritCooldown),
            thunderCd: displayCooldown(self.thunderCooldown),
            dashCd: displayCooldown(self.dashCooldown),
        };

        const sounds = this.resolveSounds(self);

        return {
            mode,
            time: this.clock,
            phase: cur.phase,
            selfId: opts.selfId,
            self,
            players,
            bullets,
            zones: cur.zones,
            camera,
            hud,
            sparks: this.sparks,
            sounds,
            shockwaves: this.shockwaves,
            movingObstacles,
        };
    }

    /**
     * 把本帧暂存的原始音源换算成带距离衰减与左右声像的音效列表，并清空队列。
     * 衰减：15 单位内基本满音量，34 单位外最低 0.12；声像按相机右向量投影到 [-0.8, 0.8]。
     */
    private resolveSounds(self: ViewPlayer): SoundCue[] {
        const sounds: SoundCue[] = [];
        const rx = -Math.cos(self.yaw);
        const rz = Math.sin(self.yaw);
        for (const raw of this.rawSounds) {
            if (!raw.spatial) {
                sounds.push({ kind: raw.kind, gain: raw.gain, pan: 0 });
                continue;
            }
            const dx = raw.x - self.x;
            const dz = raw.z - self.z;
            const distance = Math.hypot(dx, dz);
            const attenuation = Math.max(0.12, 1 - distance / 34);
            const pan = distance < 0.001 ? 0 : Math.max(-1, Math.min(1, (dx * rx + dz * rz) / distance)) * 0.8;
            sounds.push({ kind: raw.kind, gain: raw.gain * attenuation, pan });
        }
        this.rawSounds = [];
        return sounds;
    }

    /** 暂存一条音效（上限 48 条，防止极端事件刷屏）。 */
    private pushSound(kind: SoundKind, gain: number, spatial: boolean, x: number, z: number): void {
        if (this.rawSounds.length >= 48) this.rawSounds.shift();
        this.rawSounds.push({ kind, gain, spatial, x, z });
    }

    /** 写入一条冲击波；超出固定容量时丢弃最旧的。 */
    private pushShockwave(
        x: number,
        z: number,
        radius: number,
        life: number,
        kind: "explode" | "thunder" | "spirit",
        color: number
    ): void {
        if (this.shockwaves.length >= MAX_SHOCKWAVES) this.shockwaves.shift();
        this.shockwaves.push({ x, z, radius, life, maxLife: life, kind, color });
    }

    /** 在指定位置炸开一圈火花；方向按序号均分，因此不需要 rng 也确定可复现。 */
    private burst(x: number, y: number, z: number, count: number, color: number, speed: number): void {
        for (let i = 0; i < count; i += 1) {
            const angle = (this.sparkSeq * 2.399) % (Math.PI * 2);
            const lift = ((this.sparkSeq % 5) - 2) * 0.35;
            this.sparkSeq += 1;
            this.pushSpark(
                x,
                y,
                z,
                Math.cos(angle) * speed,
                1.2 + lift + (i % 3) * 0.4,
                Math.sin(angle) * speed,
                0.28 + (i % 4) * 0.04,
                color
            );
        }
    }

    /** 写入一颗火花；超出固定容量时丢弃最旧的。 */
    private pushSpark(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, color: number): void {
        if (this.sparks.length >= MAX_SPARKS) this.sparks.shift();
        this.sparks.push({ x, y, z, vx, vy, vz, life, color });
    }

    /** 写入一条提示；最多保留 MAX_FEED 条。 */
    private pushFeed(text: string, color: string): void {
        this.feed.push({ text, life: FEED_LIFE, color });
        while (this.feed.length > MAX_FEED) this.feed.shift();
    }
}

/** 导出给 render 的冷却上限常量，避免两边写死数值。 */
export const COOLDOWN_LIMITS = {
    spirit: Math.max(...Object.values(SPIRIT_TUNING).map((tuning) => tuning.cooldown)),
    thunder: THUNDER.cooldown,
    dash: DASH.cooldown,
} as const;
