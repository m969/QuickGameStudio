/**
 * server · 权威世界托管（小服级）
 *
 * 定位：单个 Node 进程持有**全服共享的一个世界**，30 Hz 固定步长推进，
 *       15 Hz 推快照（全服广播），收意图、存档、断线清理都在这里。
 *
 * 输入：{ root, seed }
 * 输出：openStream / handleInput / health / close
 * 副作用：30 Hz 定时器、SSE 连接集合、周期落盘与断线落盘（server/data/players/）
 *
 * 设计取舍：
 *   - 玩家断线时存档并从世界移除（保留怪物与节点状态），重连按 sid 读档恢复进度；
 *   - 快照包含全部在线玩家与共享世界，50~100 人原型先不做 AOI 距离裁剪；
 *   - 单人世界用 world.players 对象按 sid 存人，to分线时把 world 换成 Map 即可，内核不用改。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
    AOI_EVENT_MARGIN,
    AOI_RADIUS,
    DT,
    SNAPSHOT_EVERY,
    addPlayer,
    applyIntent,
    createWorld,
    distance2D,
    drainEvents,
    parseIntent,
    removePlayer,
    restorePlayer,
    sanitizeName,
    snapshotFor,
    step,
    type GameEvent,
    type PlayerState,
    type World,
} from "../kernel/index.ts";
import { loadSavedPlayer, savePlayer } from "./persist.ts";

/** 单个连接每秒允许的意图上限（30 Hz 方向心跳 + 动作，100 足够且有富余）。 */
const MAX_INPUTS_PER_SECOND = 100;

/** 一条 SSE 连接。 */
interface Connection {
    res: ServerResponse;
    /** 连接令牌：同一 sid 被新连接顶替时，旧连接的 close 事件不会误删新连接。 */
    token: number;
    windowStart: number;
    inputCount: number;
}

export interface WorldHostOptions {
    root: string;
    seed: number;
}

export interface WorldHostHandle {
    openStream(sid: string, name: string, req: IncomingMessage, res: ServerResponse): Promise<void>;
    /** 处理一条玩家意图，返回 HTTP 状态码（204 / 400 / 404 / 429）。 */
    handleInput(sid: string, rawIntent: unknown): number;
    health(): Record<string, number>;
    close(): Promise<void>;
}

/** 清洗玩家名：去空白、限长，空名给个默认「修士xxxx」。 */
function displayName(rawName: string, sid: string): string {
    return sanitizeName(rawName, `修士${sid.slice(0, 4)}`);
}

/** 创建世界托管：启动 30 Hz 循环、5 秒周期存档。 */
export function createWorldHost(options: WorldHostOptions): WorldHostHandle {
    const world: World = createWorld({ seed: options.seed });
    const connections = new Map<string, Connection>();
    /** 两次广播之间攒下的事件；每次广播后清空。 */
    let pendingEvents: GameEvent[] = [];
    let nextToken = 1;
    let closing = false;

    const tickTimer = setInterval(advance, Math.round(DT * 1000));
    const persistTimer = setInterval(persistConnectedPlayers, 5000);

    /** 一个固定步：推进世界 → 收事件 → 每 SNAPSHOT_EVERY tick 广播一次。 */
    function advance(): void {
        step(world, DT);
        const fresh = drainEvents(world);
        if (fresh.length > 0) pendingEvents.push(...fresh);
        if (world.ticks % SNAPSHOT_EVERY === 0) broadcast();
    }

    /** 按观察者过滤事件：个人日志只给本人，世界事件按 AOI 半径 + 余量过滤，全服公告所有人可见。 */
    function eventsForViewer(events: GameEvent[], viewerId: string, viewerX: number, viewerZ: number): GameEvent[] {
        const result: GameEvent[] = [];
        for (const event of events) {
            if (event.type === "log") {
                if (event.playerId !== undefined && event.playerId !== viewerId) continue;
                result.push(event);
                continue;
            }
            if (distance2D(viewerX, viewerZ, event.x, event.z) <= AOI_RADIUS + AOI_EVENT_MARGIN) {
                result.push(event);
            }
        }
        return result;
    }

    /** 给每个在线连接发各自 AOI 裁剪后的快照 + 过滤后的事件（15 Hz）。 */
    function broadcast(): void {
        if (connections.size === 0) {
            pendingEvents = [];
            return;
        }

        for (const [sid, conn] of connections) {
            if (conn.res.writableEnded) continue;
            const player = world.players[sid];
            if (!player) continue;
            const events = eventsForViewer(pendingEvents, sid, player.x, player.z);
            const payload = `data: ${JSON.stringify({
                type: "snapshot",
                tick: world.ticks,
                snapshot: snapshotFor(world, sid, AOI_RADIUS),
                events,
            })}\n\n`;
            try {
                conn.res.write(payload);
            } catch (error) {
                console.warn("[worldHost] 写快照失败，等连接自行关闭", error);
            }
        }
        pendingEvents = [];
    }

    /** 读档或新建玩家并加入世界；返回该玩家状态。 */
    async function attachPlayer(sid: string, rawName: string): Promise<PlayerState> {
        const name = displayName(rawName, sid);
        const existing = sid in world.players ? world.players[sid] : null;
        if (existing) {
            existing.name = name;
            return existing;
        }

        const saved = await loadSavedPlayer(options.root, sid);
        if (saved) {
            const player = restorePlayer(world, saved);
            // 存档自带名字；这次显式传了名字才覆盖，避免空参数把名字改回默认。
            if (rawName.trim().length > 0) player.name = name;
            return player;
        }
        return addPlayer(world, { id: sid, name });
    }

    /** 断开连接后的清理：存档；若期间没有新连接顶上来，则把玩家移出世界。 */
    async function detachPlayer(sid: string): Promise<void> {
        const player = world.players[sid];
        if (!player) return;
        try {
            await savePlayer(options.root, sid, player);
        } catch (error) {
            console.error(`[worldHost] 保存 ${sid} 存档失败`, error);
        }
        if (!closing && !connections.has(sid)) removePlayer(world, sid);
    }

    async function openStream(sid: string, rawName: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
        await attachPlayer(sid, rawName);

        res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
        });
        res.write(
            `data: ${JSON.stringify({
                type: "hello",
                tick: world.ticks,
                playerId: sid,
                snapshot: snapshotFor(world, sid, AOI_RADIUS),
                events: [],
            })}\n\n`
        );

        const token = nextToken;
        nextToken += 1;
        const previous = connections.get(sid);
        if (previous) previous.res.end();
        connections.set(sid, { res, token, windowStart: Date.now(), inputCount: 0 });

        req.on("close", () => {
            if (closing) return;
            const current = connections.get(sid);
            if (current && current.token !== token) return;
            connections.delete(sid);
            void detachPlayer(sid);
        });
    }

    /** 处理 POST 意图：限流 → 结构校验 → 应用到权威世界。 */
    function handleInput(sid: string, rawIntent: unknown): number {
        const conn = connections.get(sid);
        if (!conn || !(sid in world.players)) return 404;

        const now = Date.now();
        if (now - conn.windowStart >= 1000) {
            conn.windowStart = now;
            conn.inputCount = 0;
        }
        conn.inputCount += 1;
        if (conn.inputCount > MAX_INPUTS_PER_SECOND) return 429;

        const intent = parseIntent(rawIntent);
        if (!intent) return 400;
        applyIntent(world, sid, intent);
        return 204;
    }

    /** 健康检查：运维与联机状态观察用。 */
    function health(): Record<string, number> {
        return {
            tick: world.ticks,
            time: Math.round(world.time * 100) / 100,
            players: Object.keys(world.players).length,
            connections: connections.size,
            monsters: world.monsters.filter((monster) => monster.alive).length,
            projectiles: world.projectiles.length,
            tideActive: world.tide.phase === "tide" ? 1 : 0,
        };
    }

    /** 周期保存所有在线玩家（不等写完，失败只打日志）。 */
    function persistConnectedPlayers(): void {
        if (closing) return;
        for (const sid of connections.keys()) {
            const player = world.players[sid];
            if (!player) continue;
            void savePlayer(options.root, sid, player).catch((error) => {
                console.error(`[worldHost] 周期保存 ${sid} 存档失败`, error);
            });
        }
    }

    /** 关闭：停定时器、保存在线玩家、结束全部 SSE 连接。 */
    async function close(): Promise<void> {
        closing = true;
        clearInterval(tickTimer);
        clearInterval(persistTimer);

        const saves: Promise<void>[] = [];
        for (const [sid, conn] of connections) {
            const player = world.players[sid];
            if (player) {
                saves.push(
                    savePlayer(options.root, sid, player).catch((error) => {
                        console.error("[worldHost] 关闭保存失败", error);
                    })
                );
            }
            conn.res.end();
        }
        connections.clear();
        await Promise.allSettled(saves);
    }

    return { openStream, handleInput, health, close };
}
