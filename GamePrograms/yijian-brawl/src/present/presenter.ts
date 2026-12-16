/**
 * present · 表现层
 *
 * 定位：把内核快照加工成渲染层能直接用的视图数据（ViewModel）——
 *       多玩家位置插值、45° 相机、蓄势攻击指示器参数、宝箱 / 掉落物、
 *       事件产生的剑气弧 / 飘字 / 战斗日志、排行与 HUD 数值。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three、不碰 DOM、不使用随机源与时钟 API。
 *       表现时钟由 client 通过 update(dt) 喂入。
 */
import { ROUND_SECONDS, lootDisplay } from "../kernel/index.ts";
import type { GameEvent, Snapshot } from "../kernel/index.ts";
import { cameraHeightFor, cameraPose, type CameraPose } from "./camera.ts";

/** 同时存在的特效上限。 */
export const MAX_EFFECTS = 24;
/** 同时存在的飘字上限。 */
export const MAX_FLOATS = 24;
/** 日志最多保留条数。 */
export const MAX_LOGS = 5;

/** 剑气特效存活时间（秒）。 */
const SLASH_LIFE = 0.36;
/** 破箱 / 格挡圆环特效存活时间（秒）。 */
const RING_LIFE = 0.32;
/** 飘字存活时间（秒）。 */
const FLOAT_LIFE = 0.9;
/** 日志存活时间（秒）。 */
const LOG_LIFE = 7;

/** 玩家配色表：0 号为真人（青蓝），其余 AI 剑修各有主色 / 暗面。 */
export const PLAYER_PALETTES: Array<{ base: number; shadow: number }> = [
    { base: 0x3ec6ff, shadow: 0x1d7fb3 },
    { base: 0xff8a5c, shadow: 0xc7562f },
    { base: 0xb388ff, shadow: 0x7450c4 },
    { base: 0x7ed957, shadow: 0x4c9e4a },
    { base: 0xffd166, shadow: 0xc9a234 },
];

/** 数字色转 CSS 字符串。 */
function hexColor(value: number): string {
    return `#${value.toString(16).padStart(6, "0")}`;
}

/** HUD 数字。 */
export interface HudData {
    seconds: number;
    timeLeft: number;
    ratio: number;
}

/** 玩家在视图里的完整数据（含插值后坐标与配色）。 */
export interface ViewPlayer {
    id: string;
    name: string;
    isBot: boolean;
    isHuman: boolean;
    x: number;
    y: number;
    z: number;
    heading: number;
    hp: number;
    maxHp: number;
    shield: number;
    weaponId: string;
    weaponName: string;
    weaponColor: string;
    alive: boolean;
    respawnIn: number;
    charging: boolean;
    chargeRatio: number;
    attackDir: number;
    attackRange: number;
    attackHalfAngle: number;
    kills: number;
    deaths: number;
    /** 卡通主色 / 暗面（数字给 three 用，color 给 CSS 用）。 */
    baseColor: number;
    shadowColor: number;
    color: string;
}

/** 宝箱视图。 */
export interface ViewChest {
    id: number;
    x: number;
    z: number;
    alive: boolean;
    respawnIn: number;
}

/** 掉落物视图。 */
export interface ViewDrop {
    id: number;
    itemId: string;
    kind: "weapon" | "item";
    name: string;
    color: string;
    x: number;
    y: number;
    z: number;
}

/** 特效：一剑斩扇形 / 破箱与格挡圆环。 */
export interface ViewEffect {
    id: number;
    kind: "slash" | "ring";
    x: number;
    z: number;
    dir: number;
    range: number;
    halfAngle: number;
    ratio: number;
    color: string;
    /** 剩余寿命比例 0..1（1 为刚生成）。 */
    life: number;
}

/** 世界坐标飘字。 */
export interface ViewFloat {
    id: number;
    x: number;
    y: number;
    z: number;
    text: string;
    color: string;
    ratio: number;
}

/** 战斗日志。 */
export interface ViewLog {
    id: number;
    text: string;
    color: string;
}

/** 排行榜条目。 */
export interface RankingEntry {
    id: string;
    name: string;
    kills: number;
    deaths: number;
    isHuman: boolean;
    color: string;
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    time: number;
    phase: "playing" | "over";
    camera: CameraPose;
    humanId: string;
    human: ViewPlayer;
    players: ViewPlayer[];
    chests: ViewChest[];
    drops: ViewDrop[];
    effects: ViewEffect[];
    floats: ViewFloat[];
    log: ViewLog[];
    ranking: RankingEntry[];
    /** 结算时胜者（按击杀 / 阵亡排序第一），未结束为 null。 */
    winner: RankingEntry | null;
    hud: HudData;
}

/** 内部带寿命的特效。 */
interface LiveEffect {
    id: number;
    kind: "slash" | "ring";
    x: number;
    z: number;
    dir: number;
    range: number;
    halfAngle: number;
    ratio: number;
    color: string;
    life: number;
    maxLife: number;
}

/** 内部带寿命的飘字。 */
interface LiveFloat {
    id: number;
    x: number;
    y: number;
    z: number;
    text: string;
    color: string;
    life: number;
    maxLife: number;
}

/** 内部带寿命的日志。 */
interface LiveLog {
    id: number;
    text: string;
    color: string;
    life: number;
}

function lerp(from: number, to: number, t: number): number {
    return from + (to - from) * t;
}

/** 角度差归一到 [-π, π]。 */
function angleDelta(a: number, b: number): number {
    let diff = a - b;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    return diff;
}

/** 角度插值（沿最短弧）。 */
function lerpAngle(from: number, to: number, t: number): number {
    return from + angleDelta(to, from) * t;
}

export class Presenter {
    private clock = 0;
    private nextId = 1;
    private effects: LiveEffect[] = [];
    private floats: LiveFloat[] = [];
    private logs: LiveLog[] = [];
    /** consume 收到的事件先暂存，等 frame 拿到当帧玩家表后再翻译成名字 / 配色。 */
    private pendingEvents: GameEvent[] = [];

    /** 消费内核事件（推迟到 frame 里处理，便于从快照查玩家名字）。 */
    consume(events: GameEvent[]): void {
        for (const event of events) this.pendingEvents.push(event);
    }

    /** 推进表现动画（特效 / 飘字 / 日志寿命 + 表现时钟）。 */
    update(dt: number): void {
        this.clock += dt;

        for (let i = this.effects.length - 1; i >= 0; i -= 1) {
            this.effects[i].life -= dt;
            if (this.effects[i].life <= 0) this.effects.splice(i, 1);
        }
        for (let i = this.floats.length - 1; i >= 0; i -= 1) {
            this.floats[i].life -= dt;
            if (this.floats[i].life <= 0) this.floats.splice(i, 1);
        }
        for (let i = this.logs.length - 1; i >= 0; i -= 1) {
            this.logs[i].life -= dt;
            if (this.logs[i].life <= 0) this.logs.splice(i, 1);
        }
    }

    /**
     * 生成视图数据。
     * @param cur   最新快照
     * @param prev  上一快照
     * @param alpha 当前帧在 prev→cur 之间的位置（0..1）
     * @param opts  aspect：画布宽高比，用来算相机高度
     */
    frame(cur: Snapshot, prev: Snapshot, alpha: number, opts: { aspect: number }): ViewModel {
        const paletteById = new Map<string, { base: number; shadow: number }>();
        cur.players.forEach((player, index) => {
            paletteById.set(player.id, PLAYER_PALETTES[index % PLAYER_PALETTES.length]);
        });

        this.flushEvents(cur, paletteById);

        const prevPlayers = new Map(prev.players.map((player) => [player.id, player]));
        const players: ViewPlayer[] = cur.players.map((player) => {
            const before = prevPlayers.get(player.id);
            const palette = paletteById.get(player.id) ?? PLAYER_PALETTES[0];
            let x = player.x;
            let z = player.z;
            if (before) {
                const jumped = Math.hypot(player.x - before.x, player.z - before.z) > 6;
                x = jumped ? player.x : lerp(before.x, player.x, alpha);
                z = jumped ? player.z : lerp(before.z, player.z, alpha);
            }
            return {
                id: player.id,
                name: player.name,
                isBot: player.isBot,
                isHuman: player.isHuman,
                x,
                y: 0,
                z,
                heading: before ? lerpAngle(before.heading, player.heading, alpha) : player.heading,
                hp: player.hp,
                maxHp: player.maxHp,
                shield: player.shield,
                weaponId: player.weaponId,
                weaponName: player.weaponName,
                weaponColor: player.weaponColor,
                alive: player.alive,
                respawnIn: player.respawnIn,
                charging: player.charging,
                chargeRatio: player.chargeRatio,
                attackDir: player.attackDir,
                attackRange: player.attackRange,
                attackHalfAngle: player.attackHalfAngle,
                kills: player.kills,
                deaths: player.deaths,
                baseColor: palette.base,
                shadowColor: palette.shadow,
                color: hexColor(palette.base),
            };
        });

        const human = players.find((player) => player.isHuman);
        if (!human) throw new Error("快照里缺少真人玩家");

        const cameraTarget = { x: human.x, y: 0.9, z: human.z };
        const camera = cameraPose(cameraTarget, cameraHeightFor(opts.aspect));

        const chests: ViewChest[] = cur.chests.map((chest) => ({
            id: chest.id,
            x: chest.x,
            z: chest.z,
            alive: chest.alive,
            respawnIn: chest.respawnIn,
        }));

        const drops: ViewDrop[] = cur.drops.map((drop) => ({
            id: drop.id,
            itemId: drop.itemId,
            kind: drop.kind,
            name: drop.name,
            color: drop.color,
            x: drop.x,
            y: 0.78 + Math.sin(this.clock * 3 + drop.id) * 0.12,
            z: drop.z,
        }));

        const ranking: RankingEntry[] = players
            .map((player) => ({
                id: player.id,
                name: player.name,
                kills: player.kills,
                deaths: player.deaths,
                isHuman: player.isHuman,
                color: player.color,
            }))
            .sort((a, b) => {
                if (b.kills !== a.kills) return b.kills - a.kills;
                if (a.deaths !== b.deaths) return a.deaths - b.deaths;
                return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
            });

        const seconds = Math.ceil(cur.timeLeft);

        return {
            time: this.clock,
            phase: cur.phase,
            camera,
            humanId: cur.humanId,
            human,
            players,
            chests,
            drops,
            effects: this.effects.map((effect) => ({
                id: effect.id,
                kind: effect.kind,
                x: effect.x,
                z: effect.z,
                dir: effect.dir,
                range: effect.range,
                halfAngle: effect.halfAngle,
                ratio: effect.ratio,
                color: effect.color,
                life: Math.max(0, effect.life / effect.maxLife),
            })),
            floats: this.floats.map((float) => ({
                id: float.id,
                x: float.x,
                y: float.y + (1 - float.life / float.maxLife) * 0.6,
                z: float.z,
                text: float.text,
                color: float.color,
                ratio: Math.max(0, float.life / float.maxLife),
            })),
            log: this.logs.map((entry) => ({ id: entry.id, text: entry.text, color: entry.color })),
            ranking,
            winner: cur.phase === "over" && ranking.length > 0 ? ranking[0] : null,
            hud: {
                seconds,
                timeLeft: cur.timeLeft,
                ratio: cur.timeLeft / ROUND_SECONDS,
            },
        };
    }

    /** 把暂存的内核事件翻译成剑气 / 圆环 / 飘字 / 日志。 */
    private flushEvents(
        cur: Snapshot,
        paletteById: Map<string, { base: number; shadow: number }>
    ): void {
        if (this.pendingEvents.length === 0) return;

        const nameById = new Map<string, string>();
        const colorById = new Map<string, string>();
        for (const player of cur.players) {
            nameById.set(player.id, player.name);
            const palette = paletteById.get(player.id) ?? PLAYER_PALETTES[0];
            colorById.set(player.id, hexColor(palette.base));
        }
        const nameOf = (id: string): string => nameById.get(id) ?? "剑修";
        const colorOf = (id: string): string => colorById.get(id) ?? "#ffffff";

        for (const event of this.pendingEvents) {
            switch (event.type) {
                case "slash":
                    this.addEffect({
                        kind: "slash",
                        x: event.x,
                        z: event.z,
                        dir: event.dir,
                        range: event.range,
                        halfAngle: event.halfAngle,
                        ratio: event.chargeRatio,
                        color: event.isHuman ? "#e8ffff" : colorOf(event.playerId),
                        life: SLASH_LIFE,
                    });
                    break;
                case "hit":
                    this.addFloat(event.x, 1.9, event.z, `-${event.damage}`, "#ff5c5c");
                    break;
                case "shieldBlock":
                    this.addFloat(event.x, 1.9, event.z, "格挡!", "#8ff0ff");
                    this.addEffect({
                        kind: "ring",
                        x: event.x,
                        z: event.z,
                        dir: 0,
                        range: 1.1,
                        halfAngle: Math.PI,
                        ratio: 0,
                        color: "#8ff0ff",
                        life: RING_LIFE,
                    });
                    break;
                case "kill":
                    this.addLog(`⚔ ${nameOf(event.killerId)} 击败 ${nameOf(event.victimId)}`, "#ffe066");
                    break;
                case "chestBreak": {
                    const display = lootDisplay(event.kind, event.itemId);
                    this.addEffect({
                        kind: "ring",
                        x: event.x,
                        z: event.z,
                        dir: 0,
                        range: 1.3,
                        halfAngle: Math.PI,
                        ratio: 0,
                        color: "#ffd166",
                        life: RING_LIFE,
                    });
                    this.addLog(`宝箱碎裂，掉落 ${display.name}`, display.color);
                    break;
                }
                case "pickup": {
                    const display = lootDisplay(event.kind, event.itemId);
                    this.addLog(`${nameOf(event.playerId)} 获得 ${display.name}`, display.color);
                    break;
                }
                case "respawn":
                    // 重生不刷屏，角色自己出现在随机落点即可
                    break;
                case "restart":
                    this.effects = [];
                    this.floats = [];
                    this.logs = [];
                    break;
            }
        }
        this.pendingEvents = [];
    }

    private addEffect(opts: Omit<LiveEffect, "id" | "maxLife"> & { life: number }): void {
        if (this.effects.length >= MAX_EFFECTS) this.effects.shift();
        this.effects.push({ ...opts, id: this.nextId++, maxLife: opts.life });
    }

    private addFloat(x: number, y: number, z: number, text: string, color: string): void {
        if (this.floats.length >= MAX_FLOATS) this.floats.shift();
        this.floats.push({ id: this.nextId++, x, y, z, text, color, life: FLOAT_LIFE, maxLife: FLOAT_LIFE });
    }

    private addLog(text: string, color: string): void {
        this.logs.push({ id: this.nextId++, text, color, life: LOG_LIFE });
        while (this.logs.length > MAX_LOGS) this.logs.shift();
    }
}
