/**
 * client · 联机（房间 + SSE + 意图上行）
 *
 * 定位：client 层里唯一碰网络的文件，只在 `?net=server` 时启用。
 *
 * 协议（与 src/server/app.ts 对齐）：
 *   POST /api/room/create         建房间 → { code }
 *   POST /api/room/join?code=     加入 → { playerId }
 *   GET  /api/stream?code=&pid=   SSE：hello（全量快照）→ snapshot（15 Hz，含 events）
 *   POST /api/input?code=&pid=    单条 Intent
 *
 * 设计要点：
 *   - **不做客户端预测**，只按收到快照的时间插值。同城延迟 <80ms 时手感够用；
 *     真要做预测得处理回滚，那是另一个量级的复杂度。
 *   - 输入按 20 Hz 节流上行：移动方向变化不频繁，没必要每帧打一次请求。
 */
import type { GameEvent, Intent, Snapshot } from "../kernel/index.ts";

/** 一次快照采样的结果，字段与单机模式对齐，方便 main 用同一段渲染代码。 */
export interface NetSample {
    prev: Snapshot;
    cur: Snapshot;
    alpha: number;
    events: GameEvent[];
}

export interface NetHandle {
    /** 本机在房间里的 id（渲染时用来认自己）。 */
    readonly playerId: string;
    readonly code: string;
    send(intent: Intent): void;
    /** 取当前插值状态；还没收到两份快照时返回 null。 */
    sample(now: number): NetSample | null;
    close(): void;
}

/** 输入上行节流（毫秒）。 */
const INPUT_INTERVAL = 50;

/**
 * 建立连接。
 * @param roomCode 已有房号则加入；不传则新建房间。
 */
export async function connect(opts: { room?: string } = {}): Promise<NetHandle> {
    let code = opts.room?.toUpperCase() ?? "";
    let playerId = "";

    if (code) {
        const response = await fetch(`/api/room/join?code=${encodeURIComponent(code)}`, { method: "POST" });
        if (!response.ok) throw new Error(`加入房间失败：${response.status}`);
        const data = (await response.json()) as { playerId: string; code: string };
        playerId = data.playerId;
        code = data.code;
    } else {
        const created = await fetch("/api/room/create", { method: "POST" });
        const data = (await created.json()) as { code: string };
        code = data.code;

        const joined = await fetch(`/api/room/join?code=${encodeURIComponent(code)}`, { method: "POST" });
        const joinedData = (await joined.json()) as { playerId: string };
        playerId = joinedData.playerId;
    }

    const source = new EventSource(`/api/stream?code=${encodeURIComponent(code)}&pid=${encodeURIComponent(playerId)}`);

    let prev: Snapshot | null = null;
    let cur: Snapshot | null = null;
    let pendingEvents: GameEvent[] = [];
    let lastAt = 0;
    let interval = 1000 / 15;
    let lastInputAt = 0;

    source.addEventListener("message", (event: MessageEvent<string>) => {
        const payload = JSON.parse(event.data) as {
            type: string;
            snapshot?: Snapshot;
            events?: GameEvent[];
        };
        if (payload.type !== "snapshot" || !payload.snapshot) return;

        const now = performance.now();
        if (cur) {
            interval = Math.max(now - lastAt, 16);
            prev = cur;
        } else {
            prev = payload.snapshot;
        }
        cur = payload.snapshot;
        lastAt = now;
        if (payload.events && payload.events.length > 0) pendingEvents.push(...payload.events);
    });

    /** 上行意图；技能与重开要立即发，移动按 20 Hz 节流。 */
    function send(intent: Intent): void {
        const now = performance.now();
        const immediate = intent.type !== "move";
        if (!immediate && now - lastInputAt < INPUT_INTERVAL) return;
        lastInputAt = now;

        void fetch(`/api/input?code=${encodeURIComponent(code)}&pid=${encodeURIComponent(playerId)}`, {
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

    return { playerId, code, send, sample, close };
}
