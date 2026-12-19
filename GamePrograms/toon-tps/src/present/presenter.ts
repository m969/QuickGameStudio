/**
 * present · 表现层
 *
 * 定位：把内核快照加工成渲染层能直接用的视图数据（ViewModel）——
 *       多玩家插值、TPS 相机姿态、子弹插值、事件火花 / 击杀提示、排行榜与 HUD 数值。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three、不碰 DOM、不使用真实随机源与时钟 API。
 *       火花方向用"事件坐标 + 序号"算出来，确定且无需 rng；时钟由 client 通过 update(dt) 喂入。
 */
import { KILLS_TO_WIN, PLAYER, ROUND_SECONDS } from "../kernel/index.ts";
import type { GameEvent, Snapshot } from "../kernel/index.ts";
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

/** 玩家配色表（8 套）：内核只存 colorIndex，颜色在这里统一给 HUD / 渲染层取用。 */
export const PLAYER_PALETTES: Array<{ base: number; shadow: number; css: string }> = [
    { base: 0x3ec6ff, shadow: 0x1d7fb3, css: "#3ec6ff" },
    { base: 0xff8a5c, shadow: 0xc7562f, css: "#ff8a5c" },
    { base: 0xb388ff, shadow: 0x7450c4, css: "#b388ff" },
    { base: 0x7ed957, shadow: 0x4c9e4a, css: "#7ed957" },
    { base: 0xffd166, shadow: 0xc9a234, css: "#ffd166" },
    { base: 0xff6fa5, shadow: 0xc24275, css: "#ff6fa5" },
    { base: 0xff5d5d, shadow: 0xc23a3a, css: "#ff5d5d" },
    { base: 0x4de0c0, shadow: 0x24998a, css: "#4de0c0" },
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
    /** 剩余寿命（秒），到 0 即回收。 */
    life: number;
    /** 颜色（数字给 three 用）。 */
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
    | "shot"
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
    /** 声像：-1 全左，0 居中，1 全右。 */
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
    kills: number;
    deaths: number;
}

/** 渲染层用的子弹视图（已插值）。 */
export interface ViewBullet {
    id: number;
    ownerId: string;
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    life: number;
    baseColor: number;
}

/** 排行榜条目。 */
export interface RankEntry {
    id: string;
    name: string;
    kills: number;
    deaths: number;
    isSelf: boolean;
    isBot: boolean;
    color: string;
}

/** HUD 要显示的完整数据；render 只负责写 DOM，不做规则计算。 */
export interface HudData {
    seconds: number;
    ratio: number;
    scoreLimit: number;
    selfHp: number;
    selfMaxHp: number;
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
    selfWon: boolean;
    feed: FeedItem[];
    room: string;
    online: boolean;
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    /** 表现时钟（秒）。 */
    time: number;
    phase: "playing" | "over";
    selfId: string;
    self: ViewPlayer;
    players: ViewPlayer[];
    bullets: ViewBullet[];
    camera: CameraPose;
    hud: HudData;
    sparks: Spark[];
    sounds: SoundCue[];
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

export class Presenter {
    /** 表现时钟（秒）：驱动漂浮、弹药脉动、提示淡出，与对局时间无关。 */
    private clock = 0;
    private sparks: Spark[] = [];
    private feed: FeedItem[] = [];
    private hitMarker = 0;
    /** 火花序号：用来算确定性散射角（不消耗 rng）。 */
    private sparkSeq = 0;
    /** 本帧待结算的音效队列（frame 时按距离 / 声像换算并清空）。 */
    private rawSounds: RawSound[] = [];

    /**
     * 消费内核事件。
     * @param events 内核产出的一次性事件
     * @param selfId 本地玩家 id：命中反馈只对本人开火生效
     */
    consume(events: GameEvent[], selfId: string): void {
        for (const event of events) {
            switch (event.type) {
                case "shot": {
                    const angle = this.sparkSeq * 2.399;
                    this.sparkSeq += 1;
                    // 枪口一小簇能量火花，沿出膛方向喷出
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
                    const mine = event.ownerId === selfId;
                    this.pushSound("shot", mine ? 0.55 : 0.4, !mine, event.x, event.z);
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
                    const won = event.winnerId !== null && event.winnerId === selfId;
                    this.pushSound(won ? "victory" : "defeat", event.winnerId === null ? 0.55 : 0.75, false, 0, 0);
                    break;
                }
                case "restart": {
                    this.pushSound("restart", 0.4, false, 0, 0);
                    break;
                }
            }
        }
    }

    /** 推进表现动画（火花寿命、提示淡出、命中反馈）。由 client 每帧调用。 */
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
     * @param opts  selfId / aspect / 本地预测视角 / 开镜状态 / 房间信息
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
            ads: boolean;
            room: string;
            online: boolean;
        }
    ): ViewModel {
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
                kills: player.kills,
                deaths: player.deaths,
            };
        });

        const self = players.find((player) => player.isSelf);
        if (!self) throw new Error(`present: 快照里没有本地玩家 ${opts.selfId}`);

        // 子弹按 id 在相邻快照之间插值；新出现的子弹直接取当前位置
        const prevBullets = new Map(prev.bullets.map((bullet) => [bullet.id, bullet]));
        const colorByOwner = new Map(players.map((player) => [player.id, player.baseColor]));
        const bullets: ViewBullet[] = cur.bullets.map((bullet) => {
            const before = prevBullets.get(bullet.id);
            return {
                id: bullet.id,
                ownerId: bullet.ownerId,
                x: before ? lerp(before.x, bullet.x, alpha) : bullet.x,
                y: before ? lerp(before.y, bullet.y, alpha) : bullet.y,
                z: before ? lerp(before.z, bullet.z, alpha) : bullet.z,
                vx: bullet.vx,
                vy: bullet.vy,
                vz: bullet.vz,
                life: bullet.life,
                baseColor: colorByOwner.get(bullet.ownerId) ?? 0x9ff7ff,
            };
        });

        const camera = cameraPose(
            { x: self.x, z: self.z, yaw: self.yaw, pitch: self.pitch },
            { ads: opts.ads, aspect: opts.aspect }
        );

        const ranking: RankEntry[] = [...players]
            .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.id.localeCompare(b.id))
            .map((player) => ({
                id: player.id,
                name: player.name,
                kills: player.kills,
                deaths: player.deaths,
                isSelf: player.isSelf,
                isBot: player.isBot,
                color: player.color,
            }));
        const selfRank = ranking.findIndex((entry) => entry.isSelf) + 1;

        const hud: HudData = {
            seconds: Math.ceil(cur.timeLeft),
            ratio: cur.timeLeft / ROUND_SECONDS,
            scoreLimit: KILLS_TO_WIN,
            selfHp: self.hp,
            selfMaxHp: self.maxHp,
            selfAlive: self.alive,
            respawnSeconds: Math.ceil(self.respawnIn),
            selfKills: self.kills,
            selfDeaths: self.deaths,
            selfRank,
            totalPlayers: players.length,
            ranking,
            hitMarker: this.hitMarker / HIT_MARKER_LIFE,
            phase: cur.phase,
            winnerName: cur.winnerName,
            selfWon: cur.winnerId !== null && cur.winnerId === opts.selfId,
            feed: this.feed,
            room: opts.room,
            online: opts.online,
        };

        const sounds = this.resolveSounds(self);

        return {
            time: this.clock,
            phase: cur.phase,
            selfId: opts.selfId,
            self,
            players,
            bullets,
            camera,
            hud,
            sparks: this.sparks,
            sounds,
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
