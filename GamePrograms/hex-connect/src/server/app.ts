/**
 * server · HTTP 应用
 *
 * 定位：五层架构的第五层。路由 + 静态托管，在线房间逻辑在 roomHost.ts，
 *       PinPlay 第三方接入（票据兑换 / 会话 / HMAC 回调）在 pinplay.ts。
 *       不引 DOM / 不引 three（TEMPLATE-SPEC §3）。
 *
 * 路由：
 *   GET  /api/pinplay/bootstrap?pinplay_ticket=|sessionKey=   PinPlay 入口：服务端兑换票据 / 恢复会话，返回第三方 sessionKey
 *   GET  /api/pinplay/stream?sessionKey=                      PinPlay 会话的 SSE 房间快照（观众只读）
 *   POST /api/pinplay/input?sessionKey=                       PinPlay 会话的单条 Intent（服务端校验角色 / 终局 / 禁重开）
 *   GET  /api/stream?room=&sid=&name=&size=&swap=1|0          独立在线对战 SSE：hello + 房间快照广播
 *   POST /api/input?room=&sid=                                独立在线对战单条 Intent（place / swap / restart）
 *   GET  /api/health                                          房间 / 连接 / 座位数量
 *   GET  /play?pinplay_ticket=...                             PinPlay 第三方入口页（托管 dist/index.html）
 *   其它                                                       托管 <root>/dist 静态文件
 *
 * 输入：{ root, serveStatic, pinplay? }
 * 输出：{ listen(port, host), close() }
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { PLAYER_ID_PATTERN, ROOM_CODE_PATTERN, normalizeBoardSize } from "../kernel/index.ts";
import { createRoomHost } from "./roomHost.ts";
import {
    PinPlayError,
    assertPinPlayConfig,
    createPinPlayAdapter,
    forcedColorForRole,
    loadPinPlayConfig,
    type PinPlayAdapterHandle,
    type PinPlayConfig,
} from "./pinplay.ts";

const MIME: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
};

export interface AppOptions {
    root: string;
    serveStatic: boolean;
    /** 可选：覆盖从环境变量读取的 PinPlay 配置（便于本地脚本注入）。 */
    pinplay?: PinPlayConfig;
}

export interface AppHandle {
    listen(port: number, host?: string): Promise<{ port: number; url: string }>;
    close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
    res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
    });
    res.end(JSON.stringify(payload));
}

export function createAppServer(opts: AppOptions): AppHandle {
    const pinplayConfig = opts.pinplay ?? loadPinPlayConfig();
    assertPinPlayConfig(pinplayConfig);

    let pinplay: PinPlayAdapterHandle;
    const host = createRoomHost({
        onUpdate: (roomCode, snap) => pinplay.handleRoomUpdate(roomCode, snap),
    });
    pinplay = createPinPlayAdapter({
        config: pinplayConfig,
        getRoomState: (roomCode) => host.getRoomState(roomCode),
    });

    let server: Server | null = null;

    async function serveStaticFile(res: ServerResponse, urlPath: string): Promise<void> {
        const distDir = path.resolve(opts.root, "dist");
        const relative = urlPath === "/" ? "index.html" : decodeURIComponent(urlPath).replace(/^\/+/, "");
        const file = path.resolve(distDir, relative);

        // 越出 dist 的路径一律拒绝，避免目录穿越。
        if (file !== distDir && !file.startsWith(distDir + path.sep)) {
            res.writeHead(403).end("forbidden");
            return;
        }

        const body = await readFile(file).catch(() => null);
        if (body) {
            res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
            res.end(body);
            return;
        }

        if (path.extname(relative) !== "") {
            res.writeHead(404).end(`not found: ${relative}`);
            return;
        }

        const index = await readFile(path.join(distDir, "index.html")).catch(() => null);
        if (!index) {
            res.writeHead(404).end("dist/index.html 不存在，先跑 npm run build");
            return;
        }
        // 入口页不缓存，保证 PinPlay 重新启动时拿到最新客户端
        res.writeHead(200, { "content-type": MIME[".html"], "cache-control": "no-store" });
        res.end(index);
    }

    async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
        const url = new URL(req.url ?? "/", "http://localhost");

        // ---------- PinPlay 第三方接入 ----------
        if (url.pathname === "/api/pinplay/bootstrap" && req.method === "GET") {
            try {
                const session = await pinplay.bootstrap(url.searchParams);
                sendJson(res, 200, session);
            } catch (error) {
                if (error instanceof PinPlayError) {
                    sendJson(res, error.status, { message: error.message });
                    return;
                }
                throw error;
            }
            return;
        }

        if (url.pathname === "/api/pinplay/stream" && req.method === "GET") {
            const sessionKey = url.searchParams.get("sessionKey") ?? "";
            const resolved = pinplay.resolveSession(sessionKey);
            if (!resolved) {
                sendJson(res, 401, { message: "第三方游戏会话无效，请返回 PinPlay 重新启动" });
                return;
            }
            const { session, room } = resolved;
            host.openStream(session.sid, session.roomCode, session.displayName, room.size, room.swapEnabled, req, res, {
                forcedColor: forcedColorForRole(session.role),
            });
            return;
        }

        if (url.pathname === "/api/pinplay/input" && req.method === "POST") {
            const sessionKey = url.searchParams.get("sessionKey") ?? "";
            const resolved = pinplay.resolveSession(sessionKey);
            if (!resolved) {
                sendJson(res, 401, { message: "第三方游戏会话无效，请返回 PinPlay 重新启动" });
                return;
            }
            const { session, room } = resolved;
            if (session.role === "spectator") {
                sendJson(res, 403, { message: "观众不能操作棋盘" });
                return;
            }
            if (room.completed || room.aborted) {
                sendJson(res, 409, { message: "对局已结束，请返回 PinPlay 房间" });
                return;
            }
            let body: unknown;
            try {
                body = await readJsonBody(req);
            } catch {
                sendJson(res, 400, { message: "invalid json" });
                return;
            }
            if (body !== null && typeof body === "object" && (body as { type?: unknown }).type === "restart") {
                sendJson(res, 409, { message: "PinPlay 对局结束后不能重开，请返回 PinPlay 房间" });
                return;
            }
            const status = host.handleInput(session.roomCode, session.sid, body);
            if (status === 204) {
                res.writeHead(204).end();
            } else {
                sendJson(res, status, { message: "操作被拒绝" });
            }
            return;
        }

        // ---------- 独立在线对战（原有入口，保持不变） ----------
        if (url.pathname === "/api/stream" && req.method === "GET") {
            const room = (url.searchParams.get("room") ?? "").trim().toUpperCase();
            const sid = url.searchParams.get("sid") ?? "";
            if (!ROOM_CODE_PATTERN.test(room)) {
                res.writeHead(400).end("invalid room code");
                return;
            }
            if (!PLAYER_ID_PATTERN.test(sid)) {
                res.writeHead(400).end("invalid sid");
                return;
            }
            const sizeParam = Number(url.searchParams.get("size") ?? "11");
            const size = normalizeBoardSize(Number.isFinite(sizeParam) ? sizeParam : 11);
            const swapEnabled = url.searchParams.get("swap") !== "0";
            host.openStream(sid, room, url.searchParams.get("name") ?? "", size, swapEnabled, req, res);
            return;
        }

        if (url.pathname === "/api/input" && req.method === "POST") {
            const room = (url.searchParams.get("room") ?? "").trim().toUpperCase();
            const sid = url.searchParams.get("sid") ?? "";
            if (!ROOM_CODE_PATTERN.test(room) || !PLAYER_ID_PATTERN.test(sid)) {
                res.writeHead(400).end("invalid room or sid");
                return;
            }
            let body: unknown;
            try {
                body = await readJsonBody(req);
            } catch {
                res.writeHead(400).end("invalid json");
                return;
            }
            const status = host.handleInput(room, sid, body);
            res.writeHead(status).end();
            return;
        }

        if (url.pathname === "/api/health") {
            res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
            res.end(JSON.stringify(host.health()));
            return;
        }

        if (!opts.serveStatic) {
            res.writeHead(404).end("static disabled（SERVE_CLIENT=0）");
            return;
        }
        await serveStaticFile(res, url.pathname);
    }

    function listen(port: number, hostname = "127.0.0.1"): Promise<{ port: number; url: string }> {
        server = createServer((req, res) => {
            void route(req, res).catch((error) => {
                console.error("[server] 请求处理失败", error);
                if (!res.headersSent) res.writeHead(500);
                res.end("server error");
            });
        });

        return new Promise((resolve, reject) => {
            server!.once("error", reject);
            server!.listen(port, hostname, () => resolve({ port, url: `http://${hostname}:${port}` }));
        });
    }

    async function close(): Promise<void> {
        pinplay.close();
        await host.close();
        if (!server) return;
        await new Promise<void>((resolve) => server!.close(() => resolve()));
    }

    return { listen, close };
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
