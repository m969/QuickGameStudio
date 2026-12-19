/**
 * client · 服务端连接（双进程模式）
 *
 * 定位：client 层里唯一碰网络的文件。只在 `?net=server` 时启用。
 *
 * 协议（与 src/server/app.ts 对齐）：
 *   GET  /api/stream?sid=&name=&root=   SSE：hello（初始快照，含 selfId）→ snapshot（≤15 Hz，含 events）
 *   POST /api/input?sid=                单条 Intent（服务端用 sid 绑定玩家身份）
 *
 * 设计要点：客户端不做预测，只按"收到快照的时间"做 alpha 插值——
 * 30 Hz 的模拟 + 15 Hz 的快照在 60/120 fps 屏幕上依然顺滑。
 */
import type { GameEvent, Intent, RootId, Snapshot } from "../kernel/index.ts";

/** 一次快照采样的结果，字段与本地模式对齐，方便 main 用同一段渲染代码。 */
export interface NetSample {
    prev: Snapshot;
    cur: Snapshot;
    alpha: number;
    events: GameEvent[];
}

export interface NetHandle {
    /** 本连接在服务端世界里的玩家 id（等于 URL 上的 sid，连接建立前即可知道）。 */
    selfId: string;
    send(intent: Intent): void;
    /** 取当前插值状态；还没收到首份快照时返回 null。 */
    sample(now: number): NetSample | null;
    close(): void;
}

/** SSE 载荷（hello / snapshot 都带 snapshot，hello 额外带 selfId）。 */
interface StreamPayload {
    type: string;
    snapshot?: Snapshot;
    events?: GameEvent[];
    selfId?: string;
}

/** 建立连接：sid 由客户端生成，作为服务端玩家 id 与 SSE / 输入接口的绑定凭据。 */
export function connectServer(opts: { rootId: RootId; name?: string; baseUrl?: string }): NetHandle {
    const baseUrl = opts.baseUrl ?? "";
    // 会话 id 只是服务端用来分组推送与绑定玩法的标签，与玩法随机无关（玩法随机只走 world.rng）。
    const sid = crypto.randomUUID().slice(0, 8);
    const query = new URLSearchParams({ sid, root: opts.rootId });
    if (opts.name) query.set("name", opts.name);
    const source = new EventSource(`${baseUrl}/api/stream?${query.toString()}`);

    let prev: Snapshot | null = null;
    let cur: Snapshot | null = null;
    let pendingEvents: GameEvent[] = [];
    let lastAt = 0;
    let interval = 1000 / 15;

    source.addEventListener("message", (event: MessageEvent<string>) => {
        const payload = JSON.parse(event.data) as StreamPayload;
        if ((payload.type !== "snapshot" && payload.type !== "hello") || !payload.snapshot) return;

        const now = performance.now();
        if (cur) {
            // 用两次快照的实际间隔估 alpha 速率，比写死 15 Hz 更能容忍抖动。
            interval = Math.max(now - lastAt, 16);
            prev = cur;
        } else {
            prev = payload.snapshot;
        }

        cur = payload.snapshot;
        lastAt = now;
        if (payload.events && payload.events.length > 0) pendingEvents.push(...payload.events);
    });

    function send(intent: Intent): void {
        // 输入是偶发的小对象，用 keepalive 保证页面切走时也能落地。
        void fetch(`${baseUrl}/api/input?sid=${sid}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(intent),
            keepalive: true,
        });
    }

    function sample(now: number): NetSample | null {
        if (!cur) return null;

        const alpha = Math.min(Math.max((now - lastAt) / interval, 0), 1);
        const events = pendingEvents;
        pendingEvents = [];
        return { prev: prev ?? cur, cur, alpha, events };
    }

    function close(): void {
        source.close();
    }

    return { selfId: sid, send, sample, close };
}
