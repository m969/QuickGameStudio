/**
 * server · PinPlay 第三方游戏接入适配
 *
 * 定位：把 PinPlay 的第三方接入协议（一次性启动票据、第三方会话、生命周期 HMAC 回调）
 *       映射到 Hex 连阵现有的房间模型。PinPlay 负责平台房间 / 身份 / 票据 / 观战聊天；
 *       本模块负责游戏侧会话、座位映射与终局回调，不把规则复制到 PinPlay。
 *
 * 流程：
 *   1. 浏览器携带 `pinplay_ticket` 打开 `/play` 页面，页面调用 `/api/pinplay/bootstrap`；
 *   2. 本模块在**服务端**向 PinPlay 兑换一次性票据，校验 gameId / gameVersion / modeId /
 *      role / scopes / expiresAt，签发随机 `sessionKey` 作为第三方会话凭证；
 *   3. PinPlay `roomId` 映射到内部房间码（稳定哈希），PinPlay `userId` 映射到内部 `sid`；
 *      `host` 固定黑方座位、`player` 固定白方座位、`spectator` 固定观战（服务端禁止操作）；
 *   4. 浏览器之后用 `sessionKey` 走 `/api/pinplay/stream` 与 `/api/pinplay/input`，不再携带票据；
 *   5. 对局首次初始化 / 结束 / 双方长时间断线时，带 HMAC-SHA256 签名回调 PinPlay
 *      `session.started` / `session.completed` / `session.aborted`（重试复用同一事件对象与签名）。
 *
 * 环境变量：
 *   PINPLAY_URL                   PinPlay 服务地址，默认 http://localhost:3001
 *   PINPLAY_GAME_ID               登记的 gameId，默认 hex-connect
 *   PINPLAY_GAME_VERSION          登记的版本，默认 0.1.0（必须与登记时一致）
 *   PINPLAY_WEBHOOK_SECRET        登记时获得的 HMAC 密钥；未配置时回调禁用并告警
 *   PINPLAY_ABORT_GRACE_SECONDS   双方都曾在线后同时断线多久触发 session.aborted，默认 90
 *
 * 安全约定：票据只在服务端兑换、不写日志；webhookSecret 不返回给浏览器、不放进 URL；
 *           会话事件使用与 PinPlay 服务端一致的规范化 JSON（对象键 localeCompare 排序）签名。
 */
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { PlayerColor, Snapshot } from "../kernel/index.ts";

export type PinPlayRole = "host" | "player" | "spectator";

export interface PinPlayConfig {
    url: string;
    gameId: string;
    gameVersion: string;
    webhookSecret: string | null;
    abortGraceMs: number;
}

/** 从环境变量读取 PinPlay 配置；webhookSecret 为空时回调禁用（仅告警）。 */
export function loadPinPlayConfig(): PinPlayConfig {
    const secret = (process.env.PINPLAY_WEBHOOK_SECRET ?? "").trim();
    const graceSeconds = Number(process.env.PINPLAY_ABORT_GRACE_SECONDS ?? "90");
    return {
        url: (process.env.PINPLAY_URL ?? "http://localhost:3001").replace(/\/+$/, ""),
        gameId: (process.env.PINPLAY_GAME_ID ?? "hex-connect").trim(),
        gameVersion: (process.env.PINPLAY_GAME_VERSION ?? "0.1.0").trim(),
        webhookSecret: secret.length > 0 ? secret : null,
        abortGraceMs: Math.max(1, Number.isFinite(graceSeconds) ? graceSeconds : 90) * 1000,
    };
}

/** PinPlay modeId → 棋盘尺寸 / 交换规则；登记清单里的 modes 需与此保持一致。 */
export interface PinPlayMode {
    modeId: string;
    title: string;
    size: number;
    swapEnabled: boolean;
    minPlayers: number;
    maxPlayers: number;
}

export const PINPLAY_MODES: readonly PinPlayMode[] = [
    { modeId: "standard", title: "标准 11×11 · 交换", size: 11, swapEnabled: true, minPlayers: 2, maxPlayers: 2 },
    { modeId: "mini", title: "快速 7×7 · 交换", size: 7, swapEnabled: true, minPlayers: 2, maxPlayers: 2 },
];

function findMode(modeId: string): PinPlayMode | null {
    return PINPLAY_MODES.find((mode) => mode.modeId === modeId) ?? null;
}

/** PinPlay 相关 HTTP 错误（带状态码，app 层转成 JSON 响应）。 */
export class PinPlayError extends Error {
    readonly status: number;

    constructor(status: number, message: string) {
        super(message);
        this.name = "PinPlayError";
        this.status = status;
    }
}

type PinPlayEventType = "session.started" | "session.completed" | "session.aborted";

interface PinPlayEvent {
    eventId: string;
    eventType: PinPlayEventType;
    gameId: string;
    gameVersion: string;
    roomId: string;
    userId?: string;
    occurredAt: string;
    payload?: Record<string, unknown>;
}

/** PinPlay 兑换接口返回的启动上下文（已校验）。 */
interface LaunchContext {
    ticket: string;
    gameId: string;
    gameVersion: string;
    modeId: string;
    roomId: string;
    userId: string;
    displayName: string;
    role: PinPlayRole;
    scopes: string[];
    issuedAt: string;
    expiresAt: string;
}

/** 第三方会话（服务端内部保存）；客户端只拿到 toClientSession 的字段。 */
export interface PinPlaySession {
    sessionKey: string;
    gameId: string;
    gameVersion: string;
    modeId: string;
    modeTitle: string;
    roomId: string;
    roomCode: string;
    userId: string;
    displayName: string;
    role: PinPlayRole;
    scopes: string[];
    issuedAt: string;
    expiresAt: string;
    /** 映射到 Hex 连阵房间内部的玩家 / 观战者 id。 */
    sid: string;
    size: number;
    swapEnabled: boolean;
    createdAt: number;
}

export interface PinPlayClientSession {
    sessionKey: string;
    roomId: string;
    modeId: string;
    modeTitle: string;
    size: number;
    swapEnabled: boolean;
    userId: string;
    displayName: string;
    role: PinPlayRole;
    /** 本会话在 Hex 连阵房间里的玩家 id（用于前端识别自己执子 / 观战身份）。 */
    playerId: string;
}

interface PinPlayParticipant {
    userId: string;
    role: PinPlayRole;
    displayName: string;
    sid: string;
}

interface PinPlayRoom {
    roomId: string;
    modeId: string;
    modeTitle: string;
    size: number;
    swapEnabled: boolean;
    roomCode: string;
    hostUserId: string | null;
    playerUserId: string | null;
    participants: Map<string, PinPlayParticipant>;
    started: boolean;
    completed: boolean;
    aborted: boolean;
    everBothConnected: boolean;
    bothDisconnectedSince: number | null;
    createdAt: number;
}

/** 房间状态查询视图（由 roomHost 提供，避免本模块直接碰内部数据结构）。 */
export interface PinPlayRoomStateView {
    players: Array<{ id: string; name: string; color: 0 | PlayerColor; connected: boolean }>;
    snapshot: Snapshot;
}

export interface PinPlayAdapterOptions {
    config: PinPlayConfig;
    getRoomState: (roomCode: string) => PinPlayRoomStateView | null;
}

export interface PinPlayAdapterHandle {
    /** 兑换票据或恢复会话，返回客户端会话信息。 */
    bootstrap(params: URLSearchParams): Promise<PinPlayClientSession>;
    /** 按 sessionKey 查会话与 PinPlay 房间；无效返回 null。 */
    resolveSession(sessionKey: string): { session: PinPlaySession; room: PinPlayRoom } | null;
    /** roomHost 每次接受意图后回调：检测终局并发 session.completed（幂等）。 */
    handleRoomUpdate(roomCode: string, snapshot: Snapshot): void;
    close(): void;
}

/** PinPlay 角色 → Hex 内部座位颜色：房主黑、玩家白、观战只读。 */
export function forcedColorForRole(role: PinPlayRole): 0 | PlayerColor {
    if (role === "host") return 1;
    if (role === "player") return 2;
    return 0;
}

function hashHex(value: string, length: number): string {
    return createHash("sha256").update(value).digest("hex").slice(0, length);
}

/** PinPlay roomId → 内部房间码（10 位大写字母数字，满足现有房间码校验）。 */
function roomCodeFor(roomId: string): string {
    return `PP${hashHex(roomId, 8).toUpperCase()}`;
}

/** PinPlay userId → 内部 sid（18 位小写十六进制前缀 pp，满足 PLAYER_ID_PATTERN）。 */
function sidFor(roomId: string, userId: string): string {
    return `pp${hashHex(`${roomId}|${userId}`, 16)}`;
}

function truncateName(raw: string, fallback: string): string {
    const trimmed = raw.trim().slice(0, 12);
    return trimmed.length > 0 ? trimmed : fallback.slice(0, 12);
}

/** 校验静态配置：登记清单里的 gameId / gameVersion / modeId 必须与本服务一致。 */
export function assertPinPlayConfig(config: PinPlayConfig): void {
    if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(config.gameId)) {
        throw new Error(`PINPLAY_GAME_ID 不符合 PinPlay 规则：${config.gameId}`);
    }
    if (config.gameVersion.length === 0 || config.gameVersion.length > 60) {
        throw new Error("PINPLAY_GAME_VERSION 长度必须为 1~60");
    }
    if (config.webhookSecret !== null && config.webhookSecret.length < 16) {
        throw new Error("PINPLAY_WEBHOOK_SECRET 至少 16 个字符");
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

/** 解析并校验 PinPlay 票据兑换响应（GameLaunchContext）。 */
function parseLaunchContext(raw: unknown, config: PinPlayConfig, ticket: string): LaunchContext {
    if (!isRecord(raw)) throw new PinPlayError(400, "PinPlay 启动票据响应格式无效");
    const { gameId, gameVersion, modeId, roomId, userId, displayName, role, scopes, issuedAt, expiresAt } = raw;
    if (typeof gameId !== "string" || typeof gameVersion !== "string" || typeof modeId !== "string") {
        throw new PinPlayError(400, "PinPlay 启动上下文缺少游戏 / 模式字段");
    }
    if (gameId !== config.gameId || gameVersion !== config.gameVersion) {
        throw new PinPlayError(400, "启动票据与本游戏登记的 gameId / 版本不一致");
    }
    if (!findMode(modeId)) throw new PinPlayError(400, `不支持的 PinPlay 模式：${modeId}`);
    if (typeof roomId !== "string" || roomId.trim().length === 0 || roomId.length > 120) {
        throw new PinPlayError(400, "PinPlay 启动上下文缺少有效 roomId");
    }
    if (typeof userId !== "string" || userId.trim().length === 0 || userId.length > 120) {
        throw new PinPlayError(400, "PinPlay 启动上下文缺少有效 userId");
    }
    if (typeof displayName !== "string") throw new PinPlayError(400, "PinPlay 启动上下文缺少 displayName");
    if (role !== "host" && role !== "player" && role !== "spectator") {
        throw new PinPlayError(400, "PinPlay 启动上下文角色无效");
    }
    if (!Array.isArray(scopes) || !scopes.every((scope) => typeof scope === "string")) {
        throw new PinPlayError(400, "PinPlay 启动上下文 scopes 无效");
    }
    const requiredScopes = role === "spectator" ? ["session:read"] : ["session:read", "session:play"];
    if (!requiredScopes.every((scope) => scopes.includes(scope))) {
        throw new PinPlayError(400, "启动票据权限不足");
    }
    if (typeof expiresAt !== "string" || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now()) {
        throw new PinPlayError(400, "启动票据已过期");
    }
    if (typeof issuedAt !== "string" || !Number.isFinite(Date.parse(issuedAt))) {
        throw new PinPlayError(400, "启动票据签发时间无效");
    }
    return {
        ticket,
        gameId,
        gameVersion,
        modeId,
        roomId: roomId.trim(),
        userId: userId.trim(),
        displayName: truncateName(displayName, userId.trim()),
        role,
        scopes: [...scopes],
        issuedAt,
        expiresAt,
    };
}

async function exchangeLaunchTicket(config: PinPlayConfig, ticket: string): Promise<LaunchContext> {
    let response: Response;
    try {
        response = await fetch(`${config.url}/api/v1/game-integrations/launch-tickets/exchange`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ticket }),
        });
    } catch {
        throw new PinPlayError(502, "PinPlay 服务暂时不可用，请稍后重试");
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
        const message =
            isRecord(body) && typeof body.message === "string" ? body.message : "PinPlay 启动票据兑换失败";
        throw new PinPlayError(400, message);
    }
    return parseLaunchContext(body, config, ticket);
}

/** 与 PinPlay 服务端一致的规范化 JSON：对象键按 localeCompare 排序、数组保序、原始值走 JSON.stringify。 */
function canonicalize(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map((item) => canonicalize(item)).join(",")}]`;
    if (isRecord(value)) {
        return `{${Object.entries(value)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([key, item]) => `${JSON.stringify(key)}:${canonicalize(item)}`)
            .join(",")}}`;
    }
    return JSON.stringify(value);
}

function signEvent(secret: string, event: PinPlayEvent): string {
    return `sha256=${createHmac("sha256", secret).update(canonicalize(event)).digest("hex")}`;
}

export function createPinPlayAdapter(options: PinPlayAdapterOptions): PinPlayAdapterHandle {
    const { config, getRoomState } = options;
    const sessions = new Map<string, PinPlaySession>();
    const rooms = new Map<string, PinPlayRoom>();
    const roomByCode = new Map<string, PinPlayRoom>();
    let warnedSecret = false;
    let disposed = false;

    function createEvent(
        eventType: PinPlayEventType,
        roomId: string,
        userId: string | undefined,
        payload: Record<string, unknown>
    ): PinPlayEvent {
        return {
            eventId: randomUUID(),
            eventType,
            gameId: config.gameId,
            gameVersion: config.gameVersion,
            roomId,
            ...(userId === undefined ? {} : { userId }),
            occurredAt: new Date().toISOString(),
            payload,
        };
    }

    /**
     * 发送生命周期事件：失败按退避重试（重试复用同一事件对象与签名）；
     * 4xx（408 / 429 除外）视为永久失败不重试；未配置 webhookSecret 时跳过并告警一次。
     */
    async function sendEvent(event: PinPlayEvent): Promise<void> {
        const secret = config.webhookSecret;
        if (secret === null) {
            if (!warnedSecret) {
                warnedSecret = true;
                console.warn("[pinplay] 未配置 PINPLAY_WEBHOOK_SECRET，生命周期回调已禁用");
            }
            return;
        }
        const endpoint = `${config.url}/api/v1/game-rooms/${encodeURIComponent(event.roomId)}/game-events`;
        const body = JSON.stringify(event);
        const signature = signEvent(secret, event);
        const delays = [0, 1000, 3000, 10000, 30000];
        for (let attempt = 0; attempt < delays.length; attempt += 1) {
            const delay = delays[attempt];
            if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
            if (disposed) return;
            try {
                const response = await fetch(endpoint, {
                    method: "POST",
                    headers: { "content-type": "application/json", "x-pinplay-signature": signature },
                    body,
                });
                if (response.ok) {
                    try {
                        const result = (await response.json()) as { duplicate?: unknown };
                        if (result.duplicate === true) {
                            console.log(`[pinplay] ${event.eventType} 已被 PinPlay 幂等接收 eventId=${event.eventId}`);
                        }
                    } catch {
                        // 忽略非 JSON 响应
                    }
                    return;
                }
                if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
                    const text = await response.text().catch(() => "");
                    console.error(
                        `[pinplay] ${event.eventType} 被拒绝 status=${response.status} eventId=${event.eventId} ${text.slice(0, 160)}`
                    );
                    return;
                }
                console.warn(`[pinplay] ${event.eventType} 失败 status=${response.status} attempt=${attempt + 1}`);
            } catch (error) {
                console.warn(
                    `[pinplay] ${event.eventType} 网络错误 attempt=${attempt + 1}`,
                    error instanceof Error ? error.message : String(error)
                );
            }
        }
        console.error(`[pinplay] ${event.eventType} 重试耗尽 eventId=${event.eventId}`);
    }

    function toClientSession(session: PinPlaySession): PinPlayClientSession {
        return {
            sessionKey: session.sessionKey,
            roomId: session.roomId,
            modeId: session.modeId,
            modeTitle: session.modeTitle,
            size: session.size,
            swapEnabled: session.swapEnabled,
            userId: session.userId,
            displayName: session.displayName,
            role: session.role,
            playerId: session.sid,
        };
    }

    function getOrCreateRoom(context: LaunchContext, mode: PinPlayMode): PinPlayRoom {
        const existing = rooms.get(context.roomId);
        if (existing) {
            if (existing.modeId !== context.modeId) {
                throw new PinPlayError(409, "房间模式与已启动会话不一致，请返回 PinPlay 重新选择");
            }
            return existing;
        }
        const roomCode = roomCodeFor(context.roomId);
        const room: PinPlayRoom = {
            roomId: context.roomId,
            modeId: context.modeId,
            modeTitle: mode.title,
            size: mode.size,
            swapEnabled: mode.swapEnabled,
            roomCode,
            hostUserId: null,
            playerUserId: null,
            participants: new Map(),
            started: false,
            completed: false,
            aborted: false,
            everBothConnected: false,
            bothDisconnectedSince: null,
            createdAt: Date.now(),
        };
        rooms.set(room.roomId, room);
        roomByCode.set(roomCode, room);
        return room;
    }

    function ensureStarted(room: PinPlayRoom): void {
        if (room.started || room.completed || room.aborted) return;
        room.started = true;
        const event = createEvent("session.started", room.roomId, undefined, {
            payloadVersion: 1,
            modeId: room.modeId,
        });
        void sendEvent(event);
    }

    function resolveWinnerUserId(room: PinPlayRoom, winnerColor: 0 | PlayerColor): string | null {
        if (winnerColor !== 1 && winnerColor !== 2) return null;
        const state = getRoomState(room.roomCode);
        if (!state) return null;
        const seat = state.players.find((player) => player.color === winnerColor);
        if (!seat) return null;
        for (const participant of room.participants.values()) {
            if (participant.role !== "spectator" && participant.sid === seat.id) return participant.userId;
        }
        return null;
    }

    function handleRoomUpdate(roomCode: string, snapshot: Snapshot): void {
        const room = roomByCode.get(roomCode);
        if (!room || room.completed || room.aborted) return;
        if (snapshot.phase !== "over") return;
        room.completed = true;
        const winnerUserId = resolveWinnerUserId(room, snapshot.winner);
        const event = createEvent(
            "session.completed",
            room.roomId,
            winnerUserId ?? undefined,
            {
                payloadVersion: 1,
                result: winnerUserId ? "win" : "ended",
                winnerId: winnerUserId ?? null,
                round: snapshot.moveCount,
            }
        );
        void sendEvent(event);
    }

    function abortRoom(room: PinPlayRoom): void {
        if (room.completed || room.aborted) return;
        room.aborted = true;
        const event = createEvent(
            "session.aborted",
            room.roomId,
            room.hostUserId ?? room.playerUserId ?? undefined,
            { payloadVersion: 1, result: "ended" }
        );
        void sendEvent(event);
    }

    function sweep(now: number = Date.now()): void {
        for (const room of rooms.values()) {
            if (room.completed || room.aborted || !room.started) continue;
            const state = getRoomState(room.roomCode);
            const seated = state ? state.players.filter((player) => player.color === 1 || player.color === 2) : [];
            const bothSeated = seated.length === 2;
            const bothConnected = bothSeated && seated.every((player) => player.connected);
            if (bothConnected) {
                room.everBothConnected = true;
                room.bothDisconnectedSince = null;
                continue;
            }
            if (!room.everBothConnected) {
                room.bothDisconnectedSince = null;
                continue;
            }
            const allGone = state === null || (bothSeated && seated.every((player) => !player.connected));
            if (!allGone) {
                room.bothDisconnectedSince = null;
                continue;
            }
            if (room.bothDisconnectedSince === null) {
                room.bothDisconnectedSince = now;
                continue;
            }
            if (now - room.bothDisconnectedSince >= config.abortGraceMs) abortRoom(room);
        }
        // 清理 24 小时前的会话凭证（PinPlay 房间本身由平台回收）
        const expiry = now - 24 * 60 * 60 * 1000;
        for (const [key, session] of sessions) {
            if (session.createdAt < expiry) sessions.delete(key);
        }
    }

    const sweepIntervalMs = Math.max(500, Math.min(5000, Math.floor(config.abortGraceMs / 2)));
    const sweepTimer = setInterval(() => sweep(), sweepIntervalMs);

    function resolveSession(sessionKey: string): { session: PinPlaySession; room: PinPlayRoom } | null {
        if (!sessionKey) return null;
        const session = sessions.get(sessionKey);
        if (!session) return null;
        const room = rooms.get(session.roomId);
        if (!room) return null;
        return { session, room };
    }

    async function bootstrap(params: URLSearchParams): Promise<PinPlayClientSession> {
        const resumeKey = (params.get("sessionKey") ?? "").trim();
        if (resumeKey.length > 0) {
            const resolved = resolveSession(resumeKey);
            if (!resolved) throw new PinPlayError(401, "第三方游戏会话无效，请返回 PinPlay 重新启动");
            return toClientSession(resolved.session);
        }

        const ticket = (params.get("pinplay_ticket") ?? params.get("ticket") ?? "").trim();
        if (ticket.length === 0) throw new PinPlayError(400, "缺少 PinPlay 启动票据");

        const context = await exchangeLaunchTicket(config, ticket);
        const mode = findMode(context.modeId);
        if (!mode) throw new PinPlayError(400, `不支持的 PinPlay 模式：${context.modeId}`);
        const room = getOrCreateRoom(context, mode);

        const existingParticipant = room.participants.get(context.userId);
        if (existingParticipant && existingParticipant.role !== context.role) {
            throw new PinPlayError(409, "会话角色与原身份冲突，请返回 PinPlay 重新启动");
        }
        if (!existingParticipant) {
            if (context.role === "host") {
                if (room.hostUserId !== null && room.hostUserId !== context.userId) {
                    throw new PinPlayError(409, "房主席位已被占用，请返回 PinPlay 重新启动");
                }
                room.hostUserId = context.userId;
            } else if (context.role === "player") {
                if (room.playerUserId !== null && room.playerUserId !== context.userId) {
                    throw new PinPlayError(409, "玩家席位已被占用，请返回 PinPlay 重新启动");
                }
                room.playerUserId = context.userId;
            }
            room.participants.set(context.userId, {
                userId: context.userId,
                role: context.role,
                displayName: context.displayName,
                sid: sidFor(context.roomId, context.userId),
            });
        } else if (existingParticipant.displayName !== context.displayName) {
            existingParticipant.displayName = context.displayName;
        }

        const participant = room.participants.get(context.userId);
        if (!participant) throw new PinPlayError(500, "PinPlay 会话参与者初始化失败");
        const sessionKey = randomBytes(24).toString("base64url");
        const session: PinPlaySession = {
            sessionKey,
            gameId: context.gameId,
            gameVersion: context.gameVersion,
            modeId: context.modeId,
            modeTitle: room.modeTitle,
            roomId: context.roomId,
            roomCode: room.roomCode,
            userId: context.userId,
            displayName: context.displayName,
            role: context.role,
            scopes: [...context.scopes],
            issuedAt: context.issuedAt,
            expiresAt: context.expiresAt,
            sid: participant.sid,
            size: room.size,
            swapEnabled: room.swapEnabled,
            createdAt: Date.now(),
        };
        sessions.set(sessionKey, session);
        ensureStarted(room);
        console.log(
            `[pinplay] bootstrap room=${context.roomId} role=${context.role} user=${context.userId} mode=${context.modeId}`
        );
        return toClientSession(session);
    }

    function close(): void {
        disposed = true;
        clearInterval(sweepTimer);
    }

    return { bootstrap, resolveSession, handleRoomUpdate, close };
}
