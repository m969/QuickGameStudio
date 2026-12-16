/**
 * client · 服务端连接（双进程模式）
 *
 * 定位：client 层里唯一碰网络的文件。只在 `?net=server` 时启用。
 *
 * 协议（与 src/server/app.ts 对齐）：
 *   GET  /api/stream?sid=   SSE：hello（初始快照）→ snapshot（≤15 Hz，含 events）
 *   POST /api/input?sid=    单条 Intent（按发送顺序串行发送，保证 蓄势/瞄准/松开 的顺序）
 *
 * 设计要点：客户端不做预测，只按"收到快照的时间"做 alpha 插值——
 * 30 Hz 的模拟 + 15 Hz 的快照在 60/120 fps 屏幕上依然顺滑。
 */
import type { GameEvent, Intent, Snapshot } from "../kernel/index.ts";

/** 一次快照采样的结果，字段与本地模式对齐。 */
export interface NetSample {
    prev: Snapshot;
    cur: Snapshot;
    alpha: number;
    events: GameEvent[];
}

export interface NetHandle {
    send(intent: Intent): void;
    /** 取当前插值状态；还没收到第二份快照时返回 null。 */
    sample(now: number): NetSample | null;
    close(): void;
}

/** 建立连接。默认同源，服务端在 4521 时由页面地址决定。 */
export function connectServer(baseUrl: string = ""): NetHandle {
    // 会话 id 只是服务端用来分组推送的标签，与玩法随机无关（玩法随机只走 world.rng）。
    const sid = crypto.randomUUID().slice(0, 8);
    const source = new EventSource(`${baseUrl}/api/stream?sid=${sid}`);

    let prev: Snapshot | null = null;
    let cur: Snapshot | null = null;
    let pendingEvents: GameEvent[] = [];
    let lastAt = 0;
    let interval = 1000 / 15;
    /** 意图串行队列：保证瞄准 → 开始蓄势 → 松开 的顺序不被并发 fetch 打乱。 */
    let sendChain: Promise<void> = Promise.resolve();

    source.addEventListener("message", (event: MessageEvent<string>) => {
        const payload = JSON.parse(event.data) as { type: string; snapshot?: Snapshot; events?: GameEvent[] };
        if (payload.type !== "snapshot" || !payload.snapshot) return;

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
        sendChain = sendChain
            .then(() =>
                fetch(`${baseUrl}/api/input?sid=${sid}`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(intent),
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
        return { prev: prev ?? cur, cur, alpha, events };
    }

    function close(): void {
        source.close();
    }

    return { send, sample, close };
}
