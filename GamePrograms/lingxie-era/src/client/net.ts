/**
 * client · 服务端连接（联机模式）
 *
 * 定位：client 层里唯一碰网络的文件。只在 `?net=server` 时启用。
 *
 * 协议（与 src/server/app.ts、worldHost.ts 对齐）：
 *   GET  /api/stream?sid=&name=   SSE：hello（当前快照）→ snapshot（15 Hz，含 events）
 *   POST /api/input?sid=          单条 Intent
 *
 * 设计要点：
 *   - sid 存在 localStorage，刷新 / 重连后服务端按 sid 读档恢复进度。
 *   - 客户端不做预测，按两份快照的到达间隔做 alpha 插值。
 *   - 快照包含全服在线玩家与共享世界；事件里的个人日志由 present 按 selfId 过滤。
 */
import type { GameEvent, Intent, Snapshot } from "../kernel/index.ts";

/** 一次快照采样的结果，字段与本地模式对齐，方便 main 用同一段渲染代码。 */
export interface NetSample {
    prev: Snapshot;
    cur: Snapshot;
    alpha: number;
    events: GameEvent[];
}

/** 连接句柄。 */
export interface NetHandle {
    send(intent: Intent): void;
    /** 取当前插值状态；hello 之前返回 null。 */
    sample(now: number): NetSample | null;
    isConnected(): boolean;
    close(): void;
}

export interface ConnectOptions {
    name: string;
    playerId: string;
}

/** localStorage 里存放玩家 id 的键：也是服务端存档文件名。 */
const PLAYER_ID_KEY = "lingxie-era-player-id";
const PLAYER_NAME_KEY = "lingxie-era-player-name";

/** 取或生成本地玩家 id（16 位十六进制，符合服务端 PLAYER_ID_PATTERN）。 */
export function resolvePlayerId(): string {
    const existing = localStorage.getItem(PLAYER_ID_KEY);
    if (existing) return existing;
    const created = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    localStorage.setItem(PLAYER_ID_KEY, created);
    return created;
}

/** 取本地记住的玩家名；没有则为空字符串（服务端会给默认名）。 */
export function resolvePlayerName(): string {
    return localStorage.getItem(PLAYER_NAME_KEY) ?? "";
}

/** 记住玩家名，下次进服沿用。 */
export function rememberPlayerName(name: string): void {
    const trimmed = name.trim();
    if (trimmed.length > 0) localStorage.setItem(PLAYER_NAME_KEY, trimmed);
}

/** 建立 SSE 连接。 */
export function connectServer(options: ConnectOptions): NetHandle {
    const playerId = options.playerId;
    const query = `sid=${encodeURIComponent(playerId)}&name=${encodeURIComponent(options.name)}`;
    const source = new EventSource(`/api/stream?${query}`);

    let prev: Snapshot | null = null;
    let cur: Snapshot | null = null;
    let pendingEvents: GameEvent[] = [];
    let lastAt = 0;
    let interval = 1000 / 15;
    let connected = false;

    source.addEventListener("open", () => {
        connected = true;
    });

    source.addEventListener("error", () => {
        connected = false;
    });

    source.addEventListener("message", (event: MessageEvent<string>) => {
        let payload: { type?: string; snapshot?: Snapshot; events?: GameEvent[] };
        try {
            payload = JSON.parse(event.data) as typeof payload;
        } catch (error) {
            console.error("[net] 忽略格式错误的消息", error);
            return;
        }

        if (payload.type === "hello" && payload.snapshot) {
            // 首次进服或断线重连：下一份 snapshot 到达前先用 hello 快照顶上，避免闪空。
            connected = true;
            prev = payload.snapshot;
            cur = payload.snapshot;
            pendingEvents = [];
            lastAt = performance.now();
            return;
        }

        if (payload.type !== "snapshot" || !payload.snapshot) return;

        const now = performance.now();
        if (cur) {
            // 用两次快照的实际间隔估 alpha 速率，比写死 15 Hz 更能容忍网络抖动。
            interval = Math.max(now - lastAt, 16);
            prev = cur;
        } else {
            prev = payload.snapshot;
        }
        cur = payload.snapshot;
        lastAt = now;
        connected = true;
        if (payload.events && payload.events.length > 0) pendingEvents.push(...payload.events);
    });

    function send(intent: Intent): void {
        // 输入是偶发的小对象，用 keepalive 保证页面切走时也能落地；失败由下一帧输入/重连兜底。
        void fetch(`/api/input?sid=${encodeURIComponent(playerId)}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(intent),
            keepalive: true,
        }).catch(() => undefined);
    }

    function sample(now: number): NetSample | null {
        if (!cur) return null;
        const alpha = Math.min(Math.max((now - lastAt) / interval, 0), 1);
        const events = pendingEvents;
        pendingEvents = [];
        return { prev: prev ?? cur, cur, alpha, events };
    }

    function close(): void {
        connected = false;
        source.close();
    }

    return { send, sample, isConnected: () => connected, close };
}
