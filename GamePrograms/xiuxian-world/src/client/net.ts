/**
 * client · 服务端连接（联机模式）
 *
 * 定位：client 层里唯一碰网络的文件。只在 `?net=server` 时启用。
 *
 * 协议（与 src/server/app.ts、worldHost.ts 对齐）：
 *   GET  /api/stream?sid=&name=   SSE：hello（内容表 + 初始快照）→ snapshot（15 Hz，含本玩家事件）
 *   POST /api/input?sid=          单条 Intent
 *
 * 设计要点：
 *   - sid 存在 localStorage，刷新/重连后服务端按 sid 读档恢复进度。
 *   - 客户端不做预测，按两份快照的到达间隔做 alpha 插值。
 *   - 内容表以服务端下发的为准，保证客户端与服务端规则数据同源。
 */
import { parseContent, type Content, type GameEvent, type Intent, type Snapshot } from "../kernel/index.ts";

/** hello 消息里服务端下发的初始数据。 */
export interface HelloPayload {
    content: Content;
    playerId: string;
    snapshot: Snapshot;
}

/** 一次快照采样的结果，字段与本地模式对齐，方便共用渲染代码。 */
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

/** 连接选项。 */
export interface ConnectOptions {
    /** 玩家显示名（服务端会再裁一次长度）。 */
    name: string;
    /** 收到 hello 时回调（首次与断线重连都会触发）。 */
    onHello(payload: HelloPayload): void;
}

/** localStorage 里存放玩家 id 的键：也是服务端存档文件名。 */
const PLAYER_ID_KEY = "xiuxian-world-player-id";

/** 取或生成本地玩家 id（16 位十六进制，符合服务端 PLAYER_ID_PATTERN）。 */
function resolvePlayerId(): string {
    const existing = localStorage.getItem(PLAYER_ID_KEY);
    if (existing) return existing;
    const created = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    localStorage.setItem(PLAYER_ID_KEY, created);
    return created;
}

/**
 * 建立 SSE 连接。
 * @param options onHello 回调 + 玩家名
 * @param baseUrl 同源时留空；跨源调试可传完整基础地址
 */
export function connectServer(options: ConnectOptions, baseUrl: string = ""): NetHandle {
    const playerId = resolvePlayerId();
    const query = `sid=${encodeURIComponent(playerId)}&name=${encodeURIComponent(options.name)}`;
    const source = new EventSource(`${baseUrl}/api/stream?${query}`);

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
        let payload: {
            type?: string;
            content?: unknown;
            playerId?: string;
            snapshot?: Snapshot;
            events?: GameEvent[];
        };
        try {
            payload = JSON.parse(event.data) as typeof payload;
        } catch (error) {
            console.error("[net] 忽略格式错误的消息", error);
            return;
        }

        if (payload.type === "hello" && payload.content && payload.snapshot) {
            let content: Content;
            try {
                content = parseContent(payload.content);
            } catch (error) {
                console.error("[net] 服务端下发的内容表校验失败", error);
                return;
            }
            const snapshot = payload.snapshot;
            connected = true;
            prev = snapshot;
            cur = snapshot;
            pendingEvents = [];
            lastAt = performance.now();
            options.onHello({ content, playerId: payload.playerId ?? playerId, snapshot });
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
        void fetch(`${baseUrl}/api/input?sid=${encodeURIComponent(playerId)}`, {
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
