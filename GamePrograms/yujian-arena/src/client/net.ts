/**
 * client · 在线房间连接（多真人房间）
 *
 * 定位：client 层里唯一碰网络的文件。连接由 `?net=server` 或自动探测进入。
 *
 * 协议（与 src/server/app.ts、roomHost.ts 对齐）：
 *   GET  /api/stream?room=&sid=&name=   SSE：hello（初始快照 + selfId）→ snapshot（≤15 Hz，含 events）
 *   POST /api/input?room=&sid=          单条 Intent（串行发送，保证视角 / 开火 / 冲刺顺序）
 *
 * 设计：
 *   - sid 存 localStorage（16 位十六进制），刷新后沿用同一会话 id；昵称同样记住
 *   - 客户端不做位置预测：按相邻快照时间做 alpha 插值；本人视角朝向由 client 本地预测（见 main.ts）
 *   - sample(now) 只在下一次渲染帧取走最新状态与攒下的事件
 */
import type { GameEvent, Intent, Snapshot } from "../kernel/index.ts";

export type NetStatus = "connecting" | "open" | "error" | "closed";

export interface NetSample {
    prev: Snapshot;
    cur: Snapshot;
    alpha: number;
    events: GameEvent[];
    room: string;
    selfId: string;
}

export interface ConnectOptions {
    room: string;
    sid: string;
    name: string;
    /** 建房模式（ffa / team4v4）；房间已存在时以服务端已有模式为准。 */
    mode?: string;
}

export interface NetHandle {
    send(intent: Intent): void;
    /** 取当前插值状态；还没收到 hello 返回 null。 */
    sample(now: number): NetSample | null;
    status(): NetStatus;
    close(): void;
}

const PLAYER_ID_KEY = "yujian-arena-player-id";
const PLAYER_NAME_KEY = "yujian-arena-player-name";
const PLAYER_ID_RE = /^[a-z0-9_-]{4,32}$/i;

/** 取或生成本地玩家会话 id（localStorage 键 yujian-arena-player-id）。 */
export function resolvePlayerId(): string {
    const existing = localStorage.getItem(PLAYER_ID_KEY);
    if (existing && PLAYER_ID_RE.test(existing)) return existing;
    const created = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    localStorage.setItem(PLAYER_ID_KEY, created);
    return created;
}

/** 取本地记住的昵称。 */
export function resolvePlayerName(): string {
    return localStorage.getItem(PLAYER_NAME_KEY) ?? "";
}

/** 记住昵称（下次进入在线模式自动填入）。 */
export function rememberPlayerName(name: string): void {
    const trimmed = name.trim().slice(0, 12);
    if (trimmed.length > 0) localStorage.setItem(PLAYER_NAME_KEY, trimmed);
}

/** 建立 SSE 连接并返回句柄。 */
export function connectRoom(options: ConnectOptions): NetHandle {
    const query = new URLSearchParams({
        room: options.room,
        sid: options.sid,
        name: options.name,
        mode: options.mode ?? "ffa",
    });
    const source = new EventSource(`/api/stream?${query.toString()}`);

    let closed = false;
    let connected = false;
    let everError = false;
    let selfId = options.sid;
    let roomCode = options.room;

    let prev: Snapshot | null = null;
    let cur: Snapshot | null = null;
    let pendingEvents: GameEvent[] = [];
    let lastAt = 0;
    let interval = 1000 / 15;
    /** 意图串行队列：保证视角 → 开火 → 冲刺 的顺序不被并发 fetch 打乱。 */
    let sendChain: Promise<void> = Promise.resolve();

    source.addEventListener("open", () => {
        if (closed) return;
        connected = true;
        everError = false;
    });

    source.addEventListener("error", () => {
        if (closed) return;
        connected = false;
        everError = true;
    });

    source.addEventListener("message", (event: MessageEvent<string>) => {
        if (closed) return;
        let payload: {
            type?: string;
            selfId?: string;
            room?: string;
            snapshot?: Snapshot;
            events?: GameEvent[];
        };
        try {
            payload = JSON.parse(event.data) as typeof payload;
        } catch {
            return;
        }
        if ((payload.type !== "hello" && payload.type !== "snapshot") || !payload.snapshot) return;
        if (!Array.isArray(payload.snapshot.players)) return;

        const now = performance.now();
        if (payload.type === "hello") {
            prev = payload.snapshot;
            cur = payload.snapshot;
            pendingEvents = [];
            lastAt = now;
            if (typeof payload.selfId === "string") selfId = payload.selfId;
            if (typeof payload.room === "string") roomCode = payload.room;
        } else {
            if (!cur) {
                prev = payload.snapshot;
                cur = payload.snapshot;
            } else {
                interval = Math.min(Math.max(now - lastAt, 16), 250);
                prev = cur;
                cur = payload.snapshot;
            }
            lastAt = now;
            if (Array.isArray(payload.events) && payload.events.length > 0) {
                pendingEvents.push(...payload.events);
            }
        }
        connected = true;
        everError = false;
    });

    function send(intent: Intent): void {
        const url = `/api/input?${new URLSearchParams({ room: roomCode, sid: selfId }).toString()}`;
        const body = JSON.stringify(intent);
        sendChain = sendChain
            .then(() =>
                fetch(url, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body,
                    keepalive: true,
                })
            )
            .then(() => undefined)
            .catch(() => undefined);
    }

    function sample(now: number): NetSample | null {
        if (!cur) return null;
        const alpha = Math.min(Math.max((now - lastAt) / interval, 0), 1);
        const events = pendingEvents;
        pendingEvents = [];
        return { prev: prev ?? cur, cur, alpha, events, room: roomCode, selfId };
    }

    function status(): NetStatus {
        if (closed) return "closed";
        if (connected && cur) return "open";
        if (everError) return "error";
        return "connecting";
    }

    function close(): void {
        closed = true;
        connected = false;
        source.close();
    }

    return { send, sample, status, close };
}
