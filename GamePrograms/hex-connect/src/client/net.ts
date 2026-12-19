/**
 * client · 在线房间连接
 *
 * 定位：client 层唯一碰网络的文件，只在选择「在线对战」时使用。
 * 协议（与 src/server/app.ts、roomHost.ts 对齐）：
 *   独立在线对战：
 *     GET  /api/stream?room=&sid=&name=&size=&swap=   SSE：hello → snapshot（事件驱动）
 *     POST /api/input?room=&sid=                       单条 Intent（place / swap / restart）
 *   PinPlay 第三方会话（传入 pinplaySessionKey 时启用）：
 *     GET  /api/pinplay/stream?sessionKey=             SSE：hello → snapshot（观众只读）
 *     POST /api/pinplay/input?sessionKey=              单条 Intent（服务端校验角色 / 终局）
 *
 * 设计：
 *   - 独立模式 sid 存 localStorage；PinPlay 模式用票据兑换得到的 sessionKey 鉴权，不再携带 PinPlay 票据
 *   - 服务端每条消息都带完整房间状态（room / players / snapshot / events），客户端不做预测
 *   - take() 只在下一次渲染帧取走最新状态与攒下的事件
 */
import type { GameEvent, Intent, PlayerColor, Snapshot } from "../kernel/index.ts";

export interface NetPlayer {
    id: string;
    name: string;
    color: 0 | PlayerColor;
    connected: boolean;
}

export interface RoomInfo {
    code: string;
    size: number;
    swapEnabled: boolean;
}

export interface NetUpdate {
    snapshot: Snapshot;
    events: GameEvent[];
    players: NetPlayer[];
    room: RoomInfo;
}

export type NetStatus = "connecting" | "open" | "error" | "closed";

export interface ConnectOptions {
    room: string;
    sid: string;
    name: string;
    size: number;
    swapEnabled: boolean;
    /** PinPlay 第三方会话凭证；设置后走 /api/pinplay/* 端点。 */
    pinplaySessionKey?: string;
}

export interface NetHandle {
    send(intent: Intent): void;
    /** 取走自上次调用以来最新的房间状态与事件；尚无 hello 返回 null。 */
    take(): NetUpdate | null;
    status(): NetStatus;
    close(): void;
}

const PLAYER_ID_KEY = "hex-connect-player-id";
const PLAYER_NAME_KEY = "hex-connect-player-name";
const PLAYER_ID_RE = /^[a-z0-9_-]{4,32}$/i;

/** 取或生成本地玩家会话 id（localStorage 键 hex-connect-player-id）。 */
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

function normalizeRoomInfo(raw: unknown): RoomInfo | null {
    if (!raw || typeof raw !== "object") return null;
    const data = raw as Record<string, unknown>;
    if (typeof data.code !== "string" || typeof data.size !== "number") return null;
    if (typeof data.swapEnabled !== "boolean") return null;
    return { code: data.code, size: data.size, swapEnabled: data.swapEnabled };
}

function normalizePlayers(raw: unknown): NetPlayer[] | null {
    if (!Array.isArray(raw)) return null;
    const result: NetPlayer[] = [];
    for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const data = item as Record<string, unknown>;
        if (typeof data.id !== "string" || typeof data.name !== "string") continue;
        const color = data.color === 1 || data.color === 2 ? data.color : 0;
        result.push({
            id: data.id,
            name: data.name,
            color,
            connected: data.connected === true,
        });
    }
    return result;
}

/** 建立 SSE 连接。 */
export function connectRoom(options: ConnectOptions): NetHandle {
    const query = new URLSearchParams({
        room: options.room,
        sid: options.sid,
        name: options.name,
        size: String(options.size),
        swap: options.swapEnabled ? "1" : "0",
    });
    const streamUrl = options.pinplaySessionKey
        ? `/api/pinplay/stream?${new URLSearchParams({ sessionKey: options.pinplaySessionKey }).toString()}`
        : `/api/stream?${query.toString()}`;
    const source = new EventSource(streamUrl);

    let closed = false;
    let connected = false;
    let everError = false;
    let latestSnapshot: Snapshot | null = null;
    let latestPlayers: NetPlayer[] = [];
    let latestRoom: RoomInfo | null = null;
    let pendingEvents: GameEvent[] = [];
    let dirty = false;

    source.addEventListener("open", () => {
        if (closed) return;
        connected = true;
    });

    source.addEventListener("error", () => {
        if (closed) return;
        connected = false;
        everError = true;
    });

    source.addEventListener("message", (event: MessageEvent<string>) => {
        if (closed) return;
        let payload: Record<string, unknown>;
        try {
            payload = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
            return;
        }
        if (payload.type !== "hello" && payload.type !== "snapshot") return;
        const snapshot = payload.snapshot as Snapshot | undefined;
        if (!snapshot || !Array.isArray(snapshot.cells)) return;

        connected = true;
        everError = false;
        latestSnapshot = snapshot;
        const room = normalizeRoomInfo(payload.room);
        if (room) latestRoom = room;
        const players = normalizePlayers(payload.players);
        if (players) latestPlayers = players;

        if (payload.type === "hello") pendingEvents = [];
        if (Array.isArray(payload.events)) pendingEvents.push(...(payload.events as GameEvent[]));
        dirty = true;
    });

    function send(intent: Intent): void {
        const url = options.pinplaySessionKey
            ? `/api/pinplay/input?${new URLSearchParams({ sessionKey: options.pinplaySessionKey }).toString()}`
            : `/api/input?${new URLSearchParams({ room: options.room, sid: options.sid }).toString()}`;
        void fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(intent),
            keepalive: true,
        })
            .then((response) => {
                if (!response.ok) console.warn(`[net] 意图被服务端拒绝：HTTP ${response.status}`);
            })
            .catch(() => undefined);
    }

    function take(): NetUpdate | null {
        if (!dirty || !latestSnapshot || !latestRoom) return null;
        dirty = false;
        const events = pendingEvents;
        pendingEvents = [];
        return { snapshot: latestSnapshot, events, players: latestPlayers, room: latestRoom };
    }

    function status(): NetStatus {
        if (closed) return "closed";
        if (connected && latestSnapshot) return "open";
        if (everError) return "error";
        return "connecting";
    }

    function close(): void {
        closed = true;
        connected = false;
        source.close();
    }

    return { send, take, status, close };
}
