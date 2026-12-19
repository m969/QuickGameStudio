/**
 * server · HTTP 应用
 *
 * 定位：五层架构的第五层。路由 + 静态托管，在线房间逻辑在 roomHost.ts。
 *       不引 DOM / 不引 three（TEMPLATE-SPEC §3）。
 *
 * 路由：
 *   GET  /api/stream?room=&sid=&name=   SSE：hello + 房间快照广播
 *   POST /api/input?room=&sid=          单条 Intent（input / dash / restart）
 *   GET  /api/health                    房间 / 连接 / 玩家数量
 *   其它                                托管 <root>/dist 静态文件
 *
 * 输入：{ root, serveStatic }
 * 输出：{ listen(port, host), close() }
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { PLAYER_ID_PATTERN, ROOM_CODE_PATTERN, normalizeGameMode } from "../kernel/index.ts";
import { createRoomHost } from "./roomHost.ts";

/** 静态文件的 MIME 表。只列小游戏会用到的那几种，未知类型走 octet-stream。 */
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
    /** 工程根目录（静态文件从 <root>/dist 取）。 */
    root: string;
    /** 是否托管静态客户端；只跑内核算时置 false。 */
    serveStatic: boolean;
}

export interface AppHandle {
    listen(port: number, host?: string): Promise<{ port: number; url: string }>;
    close(): Promise<void>;
}

export function createAppServer(opts: AppOptions): AppHandle {
    const host = createRoomHost();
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

        // 没有扩展名的路径当作前端路由，回退首页。
        if (path.extname(relative) !== "") {
            res.writeHead(404).end(`not found: ${relative}`);
            return;
        }

        const index = await readFile(path.join(distDir, "index.html")).catch(() => null);
        if (!index) {
            res.writeHead(404).end("dist/index.html 不存在，先跑 npm run build");
            return;
        }
        res.writeHead(200, { "content-type": MIME[".html"] });
        res.end(index);
    }

    async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
        const url = new URL(req.url ?? "/", "http://localhost");

        if (url.pathname === "/api/stream" && req.method === "GET") {
            const room = (url.searchParams.get("room") ?? "").trim().toUpperCase();
            const sid = url.searchParams.get("sid") ?? "";
            if (!ROOM_CODE_PATTERN.test(room)) {
                res.writeHead(400, { "content-type": "text/plain; charset=utf-8" }).end("invalid room code");
                return;
            }
            if (!PLAYER_ID_PATTERN.test(sid)) {
                res.writeHead(400, { "content-type": "text/plain; charset=utf-8" }).end("invalid sid");
                return;
            }
            const mode = normalizeGameMode(url.searchParams.get("mode"));
            host.openStream(sid, room, url.searchParams.get("name") ?? "", mode, req, res);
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
        host.close();
        if (!server) return;
        await new Promise<void>((resolve) => server!.close(() => resolve()));
    }

    return { listen, close };
}

/** 读取并解析请求体 JSON；小游戏只发单条意图，大小由 node 默认值兜底。 */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
