/**
 * server · 在线房间托管
 *
 * 定位：本地节点进程里维护若干 Hex 房间（房间码 → 房间）。每个房间持有**同一份 kernel** 的 World，
 *       事件驱动：玩家落子 / 交换 / 重开通过 POST 进入，服务端校验轮次与座位后应用到权威棋盘，
 *       立刻把新快照与事件通过 SSE 广播给房间里所有连接（含观战者）。
 *
 * 座位规则：
 *   - 首个进入房间的 sid 执黑（color=1），第二个执白（color=2），之后的 sid 为观战（color=0）
 *   - 断线不会释放座位：同一浏览器（同 sid）重新连接会恢复原座位与颜色
 *   - 座位只有两人且都在线时才接受落子 / 交换 / 重开
 *   - Swap：白方交换后，棋盘不变、仍由白方落子；服务端把两名坐着的玩家颜色互换（旧黑方改执白）
 *   - 重开（Rematch）：仅在终局后接受；棋盘清零、黑方先手，同时交换双方颜色
 *
 * 副作用：定时保活 ping、过期房间清理（30 分钟无连接且无活动）；不落盘（原型内存房间）。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
    MAX_NAME_LENGTH,
    applyIntent,
    createWorld,
    drainEvents,
    isLegalPlace,
    normalizeBoardSize,
    parseIntent,
    snapshot,
    type GameEvent,
    type PlayerColor,
    type Snapshot,
    type World,
} from "../kernel/index.ts";

interface SeatPlayer {
    id: string;
    name: string;
    /** 0 观战；1 黑；2 白。 */
    color: 0 | PlayerColor;
    connected: boolean;
}

interface Connection {
    res: ServerResponse;
    token: number;
}

interface Room {
    code: string;
    world: World;
    /** sid → 玩家（包含观战者）；断线后保留以便重连恢复座位。 */
    players: Map<string, SeatPlayer>;
    /** sid → 当前 SSE 连接。 */
    connections: Map<string, Connection>;
    /** 最近活动时间（毫秒，仅服务端使用 Date）。 */
    lastActivity: number;
}

export interface RoomHostOptions {
    /** 每次玩家意图成功应用到世界并广播后回调（PinPlay 适配层用来监听终局）。 */
    onUpdate?: (roomCode: string, snapshot: Snapshot, events: GameEvent[]) => void;
}

export interface RoomHostHandle {
    /**
     * SSE 入口：加入 / 重建房间并推送 hello + 全房间加入广播。
     * extra.forcedColor 用于 PinPlay 第三方接入：房主固定黑方、玩家固定白方、观众固定只读；
     * 若目标座位已被其他 sid 占用则返回 409。
     */
    openStream(
        sid: string,
        roomCode: string,
        name: string,
        size: number,
        swapEnabled: boolean,
        req: IncomingMessage,
        res: ServerResponse,
        extra?: { forcedColor?: 0 | PlayerColor }
    ): void;
    /** POST 意图入口；返回 HTTP 状态码（204 / 400 / 403 / 404 / 409）。 */
    handleInput(roomCode: string, sid: string, rawIntent: unknown): number;
    /** 读取房间当前玩家与快照（PinPlay 适配层用来判断双方在线 / 映射胜者）；房间不存在返回 null。 */
    getRoomState(roomCode: string): { players: Array<{ id: string; name: string; color: 0 | PlayerColor; connected: boolean }>; snapshot: Snapshot } | null;
    health(): Record<string, number>;
    close(): Promise<void>;
}

/** 房间码清洗：只接受大写字母数字 3~12 位（调用方 app.ts 已校验，这里再做一次兜底）。 */
function normalizeRoom(code: string): string {
    return code.trim().toUpperCase();
}

function sanitizeName(rawName: string, sid: string): string {
    const cleaned = rawName.trim().slice(0, MAX_NAME_LENGTH);
    return cleaned.length > 0 ? cleaned : `棋手${sid.slice(0, 4)}`;
}

const ROOM_TTL_MS = 30 * 60 * 1000;

export function createRoomHost(options: RoomHostOptions = {}): RoomHostHandle {
    const rooms = new Map<string, Room>();
    let nextToken = 1;

    const pingTimer = setInterval(() => {
        for (const room of rooms.values()) {
            for (const [sid, conn] of room.connections) {
                if (conn.res.writableEnded) {
                    room.connections.delete(sid);
                    continue;
                }
                try {
                    conn.res.write(": ping\n\n");
                } catch {
                    // 连接已坏，close 事件会负责清理。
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

    function getOrCreateRoom(code: string, size: number, swapEnabled: boolean): Room {
        let room = rooms.get(code);
        if (room) return room;
        const boardSize = normalizeBoardSize(size);
        room = {
            code,
            world: createWorld({ seed: (Date.now() ^ codeHash(code)) >>> 0, size: boardSize, swapEnabled }),
            players: new Map<string, SeatPlayer>(),
            connections: new Map<string, Connection>(),
            lastActivity: Date.now(),
        };
        rooms.set(code, room);
        return room;
    }

    function codeHash(code: string): number {
        let value = 0;
        for (let i = 0; i < code.length; i += 1) value = (Math.imul(value, 31) + code.charCodeAt(i)) >>> 0;
        return value;
    }

    /** 给新 sid 分配座位：空着的黑 / 白 / 观战。 */
    function assignColor(room: Room, sid: string): 0 | PlayerColor {
        const existing = room.players.get(sid);
        if (existing) return existing.color;
        const used = new Set<number>();
        for (const player of room.players.values()) used.add(player.color);
        if (!used.has(1)) return 1;
        if (!used.has(2)) return 2;
        return 0;
    }

    /** 当前在线的座位玩家（color 1/2）；观战不计。 */
    function seatedPlayers(room: Room): SeatPlayer[] {
        return [...room.players.values()].filter((player) => player.color === 1 || player.color === 2);
    }

    function bothSeatedConnected(room: Room): boolean {
        const seated = seatedPlayers(room);
        return seated.length === 2 && seated.every((player) => player.connected && room.connections.has(player.id));
    }

    /** 交换两名坐着的玩家的执子颜色（Swap 与 Rematch 用）；观战者不变。 */
    function swapSeatedColors(room: Room): void {
        for (const player of room.players.values()) {
            if (player.color === 1) player.color = 2;
            else if (player.color === 2) player.color = 1;
        }
    }

    function roomPayload(room: Room, events: GameEvent[], type: "hello" | "snapshot" = "snapshot"): string {
        const colorOrder = (color: 0 | PlayerColor): number => (color === 1 ? 0 : color === 2 ? 1 : 2);
        const players = [...room.players.values()]
            .sort((a, b) => colorOrder(a.color) - colorOrder(b.color) || a.id.localeCompare(b.id))
            .map((player) => ({
                id: player.id,
                name: player.name,
                color: player.color,
                connected: player.connected,
            }));
        return JSON.stringify({
            type,
            room: {
                code: room.code,
                size: room.world.size,
                swapEnabled: room.world.swapEnabled,
            },
            players,
            snapshot: snapshot(room.world),
            events,
        });
    }

    function broadcast(room: Room, events: GameEvent[], exceptSid?: string): void {
        if (room.connections.size === 0) return;
        const payload = `data: ${roomPayload(room, events)}\n\n`;
        for (const [sid, conn] of room.connections) {
            if (sid === exceptSid) continue;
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
        size: number,
        swapEnabled: boolean,
        req: IncomingMessage,
        res: ServerResponse,
        extra?: { forcedColor?: 0 | PlayerColor }
    ): void {
        const code = normalizeRoom(roomCode);
        const room = getOrCreateRoom(code, size, swapEnabled);

        // 加入或重连：保留已有座位与颜色；断线重连时恢复 connected。
        let player = room.players.get(sid);
        if (player) {
            player.connected = true;
            if (rawName.trim().length > 0) player.name = sanitizeName(rawName, sid);
        } else {
            let color: 0 | PlayerColor;
            if (extra?.forcedColor !== undefined) {
                color = extra.forcedColor;
                // PinPlay 的房主 / 玩家固定座位：被别的 sid 占了就拒绝，避免观战或第三人抢座
                if (color !== 0 && [...room.players.values()].some((item) => item.color === color)) {
                    res.writeHead(409, { "content-type": "text/plain; charset=utf-8" }).end("seat occupied");
                    return;
                }
            } else {
                color = assignColor(room, sid);
            }
            player = { id: sid, name: sanitizeName(rawName, sid), color, connected: true };
            room.players.set(sid, player);
        }

        res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
        });
        res.write("retry: 1500\n\n");

        // hello 直接发给新连接；随后给同房间其它连接广播玩家列表变化。
        res.write(`data: ${roomPayload(room, [], "hello")}\n\n`);

        const token = nextToken;
        nextToken += 1;
        const previous = room.connections.get(sid);
        if (previous) previous.res.end();
        room.connections.set(sid, { res, token });
        room.lastActivity = Date.now();

        broadcast(room, [], sid);

        req.on("close", () => {
            const current = room.connections.get(sid);
            if (current && current.token !== token) return; // 已被新连接顶替
            room.connections.delete(sid);
            const member = room.players.get(sid);
            if (member) member.connected = false;
            room.lastActivity = Date.now();
            broadcast(room, []);
        });
    }

    function handleInput(roomCode: string, sid: string, rawIntent: unknown): number {
        const code = normalizeRoom(roomCode);
        const room = rooms.get(code);
        if (!room) return 404;
        const player = room.players.get(sid);
        if (!player || !room.connections.has(sid)) return 404;
        if (player.color === 0) return 403; // 观战者不可操作
        const intent = parseIntent(rawIntent);
        if (!intent) return 400;
        if (!bothSeatedConnected(room)) return 409;

        if (intent.type === "place") {
            if (room.world.phase !== "playing") return 409;
            if (room.world.turn !== player.color) return 409;
            if (!isLegalPlace(room.world, intent.index)) return 400;
            applyIntent(room.world, intent);
        } else if (intent.type === "swap") {
            if (room.world.phase !== "playing" || !room.world.swapAvailable || player.color !== 2) return 409;
            applyIntent(room.world, intent);
            swapSeatedColors(room);
        } else if (intent.type === "restart") {
            if (room.world.phase !== "over") return 409;
            applyIntent(room.world, intent);
            swapSeatedColors(room);
        }

        room.lastActivity = Date.now();
        const events = drainEvents(room.world);
        broadcast(room, events);
        options.onUpdate?.(code, snapshot(room.world), events);
        return 204;
    }

    function getRoomState(roomCode: string): { players: Array<{ id: string; name: string; color: 0 | PlayerColor; connected: boolean }>; snapshot: Snapshot } | null {
        const room = rooms.get(normalizeRoom(roomCode));
        if (!room) return null;
        return {
            players: [...room.players.values()].map((player) => ({
                id: player.id,
                name: player.name,
                color: player.color,
                connected: player.connected,
            })),
            snapshot: snapshot(room.world),
        };
    }

    function health(): Record<string, number> {
        let connections = 0;
        let seated = 0;
        for (const room of rooms.values()) {
            connections += room.connections.size;
            seated += seatedPlayers(room).length;
        }
        return { rooms: rooms.size, connections, seated };
    }

    async function close(): Promise<void> {
        clearInterval(pingTimer);
        clearInterval(cleanupTimer);
        for (const room of rooms.values()) {
            for (const conn of room.connections.values()) conn.res.end();
            room.connections.clear();
        }
        rooms.clear();
    }

    return { openStream, handleInput, getRoomState, health, close };
}
