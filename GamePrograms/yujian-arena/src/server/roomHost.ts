/**
 * server · 在线房间托管（多真人 PvP）
 *
 * 定位：本地节点进程里维护若干 PvP 房间（房间码 → 房间）。每个房间持有**同一份 kernel** 的
 *       World，30 Hz 推进权威世界，15 Hz 广播快照与事件；玩家的输入意图通过 POST 进入。
 *
 * 房间规则：
 *   - 房间码首次被连接时自动创建；最多容纳 MAX_PLAYERS 名玩家
 *   - sid 是会话身份：同一个 sid 重连会接回既有玩家（同名保留），旧连接被顶替
 *   - SSE 断开即移除玩家（并清掉他在飞的子弹），广播 leave 事件
 *   - restart 意图只在终局后接受，任何在线玩家都可发起（重置分数与位置，保留席位与配色）
 *   - 无连接的房间暂停推进，30 分钟无活动后清理
 *
 * 副作用：全局 30 Hz 推进定时器、15 秒 SSE 保活 ping、60 秒过期房间清理；不落盘（内存房间）。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
    DT,
    MAX_NAME_LENGTH,
    MAX_PLAYERS,
    normalizeGameMode,
    addPlayer,
    applyIntent,
    createWorld,
    drainEvents,
    parseIntent,
    removePlayer,
    snapshot,
    step,
    type GameEvent,
    type GameModeId,
    type World,
} from "../kernel/index.ts";

interface Connection {
    res: ServerResponse;
    token: number;
}

interface Room {
    code: string;
    world: World;
    /** sid → 当前 SSE 连接。 */
    connections: Map<string, Connection>;
    /** 攒到下次广播的事件。 */
    pendingEvents: GameEvent[];
    tick: number;
    /** 最近活动时间（毫秒，仅服务端使用 Date）。 */
    lastActivity: number;
}

export interface RoomHostHandle {
    /** SSE 入口：加入 / 重建房间并推送 hello；mode 只在首次建房时生效（已有房间沿用原模式）。房间满员时写 409 并返回。 */
    openStream(
        sid: string,
        roomCode: string,
        rawName: string,
        mode: GameModeId,
        req: IncomingMessage,
        res: ServerResponse
    ): void;
    /** POST 意图入口；返回 HTTP 状态码（204 / 400 / 404 / 409）。 */
    handleInput(roomCode: string, sid: string, rawIntent: unknown): number;
    health(): Record<string, number>;
    close(): void;
}

/** 每推进多少 tick 广播一次快照：30 Hz 模拟 → 15 Hz 快照。 */
const SNAPSHOT_EVERY = 2;
/** 空房间保留时长（毫秒）。 */
const ROOM_TTL_MS = 30 * 60 * 1000;

function normalizeRoom(code: string): string {
    return code.trim().toUpperCase();
}

function sanitizeName(rawName: string, sid: string): string {
    const cleaned = rawName.trim().slice(0, MAX_NAME_LENGTH);
    return cleaned.length > 0 ? cleaned : `射手${sid.slice(0, 4)}`;
}

/** 房间码哈希：和 Date.now() 异或做房间种子。 */
function codeHash(code: string): number {
    let value = 0;
    for (let i = 0; i < code.length; i += 1) value = (Math.imul(value, 31) + code.charCodeAt(i)) >>> 0;
    return value;
}

export function createRoomHost(): RoomHostHandle {
    const rooms = new Map<string, Room>();
    let nextToken = 1;

    const tickTimer = setInterval(advanceAll, Math.round(DT * 1000));

    const pingTimer = setInterval(() => {
        for (const room of rooms.values()) {
            for (const conn of room.connections.values()) {
                if (conn.res.writableEnded) continue;
                try {
                    conn.res.write(": ping\n\n");
                } catch {
                    // 连接已坏，close 事件负责清理。
                }
            }
        }
    }, 15000);

    const cleanupTimer = setInterval(() => {
        const now = Date.now();
        for (const [code, room] of rooms) {
            if (room.connections.size === 0 && now - room.lastActivity > ROOM_TTL_MS) {
                rooms.delete(code);
            }
        }
    }, 60000);

    function getOrCreateRoom(code: string, mode: GameModeId): Room {
        let room = rooms.get(code);
        if (room) return room;
        room = {
            code,
            world: createWorld({ seed: (Date.now() ^ codeHash(code)) >>> 0, mode }),
            connections: new Map(),
            pendingEvents: [],
            tick: 0,
            lastActivity: Date.now(),
        };
        rooms.set(code, room);
        return room;
    }

    /** 一个固定步：推进所有有连接的房间 → 收事件 → 每 2 tick 广播。 */
    function advanceAll(): void {
        for (const room of rooms.values()) {
            if (room.connections.size === 0) continue;
            step(room.world, DT);
            room.tick += 1;
            const fresh = drainEvents(room.world);
            if (fresh.length > 0) room.pendingEvents.push(...fresh);
            if (room.tick % SNAPSHOT_EVERY === 0) {
                broadcast(room, room.pendingEvents);
                room.pendingEvents = [];
            }
        }
    }

    function broadcast(room: Room, events: GameEvent[]): void {
        if (room.connections.size === 0) return;
        const payload = `data: ${JSON.stringify({
            type: "snapshot",
            room: room.code,
            snapshot: snapshot(room.world),
            events,
        })}\n\n`;
        for (const conn of room.connections.values()) {
            if (conn.res.writableEnded) continue;
            try {
                conn.res.write(payload);
            } catch (error) {
                console.warn("[roomHost] 写快照失败，等待连接关闭", error);
            }
        }
    }

    function openStream(
        sid: string,
        roomCode: string,
        rawName: string,
        mode: GameModeId,
        req: IncomingMessage,
        res: ServerResponse
    ): void {
        const code = normalizeRoom(roomCode);
        const room = getOrCreateRoom(code, normalizeGameMode(mode));

        const existing = room.world.players.find((item) => item.id === sid);
        if (!existing) {
            if (room.world.players.length >= MAX_PLAYERS) {
                res.writeHead(409, { "content-type": "text/plain; charset=utf-8" }).end("房间已满（最多 8 人）");
                return;
            }
            const created = addPlayer(room.world, { id: sid, name: sanitizeName(rawName, sid), isBot: false });
            if (!created) {
                res.writeHead(409, { "content-type": "text/plain; charset=utf-8" }).end("房间已满（最多 8 人）");
                return;
            }
        } else if (rawName.trim().length > 0) {
            existing.name = sanitizeName(rawName, sid);
        }

        // 加入 / 改名产生的事件：先发给房间里的所有人（含新连接，顺序为 hello 之后）
        const joinEvents = drainEvents(room.world);

        res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
        });
        res.write("retry: 1500\n\n");
        res.write(
            `data: ${JSON.stringify({
                type: "hello",
                selfId: sid,
                room: room.code,
                snapshot: snapshot(room.world),
                events: [],
            })}\n\n`
        );

        const token = nextToken;
        nextToken += 1;
        const previous = room.connections.get(sid);
        if (previous) previous.res.end();
        room.connections.set(sid, { res, token });
        room.lastActivity = Date.now();

        // 立即广播，让其它客户端拿到最新玩家列表（不再重复塞进待广播队列）
        broadcast(room, joinEvents);

        req.on("close", () => {
            const current = room.connections.get(sid);
            if (!current || current.token !== token) return; // 已被新连接顶替
            room.connections.delete(sid);
            room.lastActivity = Date.now();

            if (removePlayer(room.world, sid)) {
                const leaveEvents = drainEvents(room.world);
                broadcast(room, leaveEvents);
            }
        });
    }

    function handleInput(roomCode: string, sid: string, rawIntent: unknown): number {
        const code = normalizeRoom(roomCode);
        const room = rooms.get(code);
        if (!room) return 404;
        const player = room.world.players.find((item) => item.id === sid);
        if (!player || !room.connections.has(sid)) return 404;

        const parsed = parseIntent(rawIntent);
        if (!parsed) return 400;
        // 身份只认 URL 查询参数里的 sid，不信任请求体里的 playerId
        parsed.playerId = sid;

        if (parsed.type === "restart") {
            if (room.world.phase !== "over") return 409;
            applyIntent(room.world, parsed);
            const events = [...room.pendingEvents, ...drainEvents(room.world)];
            room.pendingEvents = [];
            broadcast(room, events);
            room.lastActivity = Date.now();
            return 204;
        }

        applyIntent(room.world, parsed);
        room.lastActivity = Date.now();
        return 204;
    }

    function health(): Record<string, number> {
        let connections = 0;
        let players = 0;
        let playing = 0;
        for (const room of rooms.values()) {
            connections += room.connections.size;
            players += room.world.players.length;
            if (room.world.phase === "playing" && room.connections.size > 0) playing += 1;
        }
        return { rooms: rooms.size, connections, players, playing };
    }

    function close(): void {
        clearInterval(tickTimer);
        clearInterval(pingTimer);
        clearInterval(cleanupTimer);
        for (const room of rooms.values()) {
            for (const conn of room.connections.values()) conn.res.end();
            room.connections.clear();
        }
        rooms.clear();
    }

    return { openStream, handleInput, health, close };
}
