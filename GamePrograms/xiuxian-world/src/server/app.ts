/**
 * server · HTTP 应用
 *
 * 定位：五层架构的第五层。HTTP 路由 + 静态托管，世界与联机逻辑在 worldHost.ts。
 *       不做渲染、不引 three（TEMPLATE-SPEC §3）。
 *
 * 输入：{ root, serveStatic, content } —— root 是工程根（静态文件在 root/dist）
 * 输出：{ listen(port, host), close() }
 * 副作用：监听端口、开 30 Hz 世界循环、持有 SSE 连接、读 dist/ 下静态文件
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { PLAYER_ID_PATTERN, type Content } from "../kernel/index.ts";
import { createWorldHost } from "./worldHost.ts";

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
    /** 工程根目录（静态文件从 <root>/dist 取，内容表来自 <root>/public/data）。 */
    root: string;
    /** 是否托管静态客户端；只跑权威服务端时置 false。 */
    serveStatic: boolean;
    /** 启动时加载并校验过的内容表。 */
    content: Content;
}

export interface AppHandle {
    listen(port: number, host?: string): Promise<{ port: number; url: string }>;
    close(): Promise<void>;
}

export function createAppServer(opts: AppOptions): AppHandle {
    // 服务端决定种子：种子是"这次运行"的属性，所以 Date 只允许出现在这一层（内核里禁止）。
    const host = createWorldHost({ root: opts.root, content: opts.content, seed: Date.now() >>> 0 });

    let server: Server | null = null;

    /** 静态托管：dist/ 下的文件；找不到时回退 index.html（单页应用）。 */
    async function serveStaticFile(res: ServerResponse, urlPath: string): Promise<void> {
        const distDir = path.resolve(opts.root, "dist");
        const relative = urlPath === "/" ? "index.html" : decodeURIComponent(urlPath).replace(/^\/+/, "");
        const file = path.resolve(distDir, relative);

        // 越出 dist 的路径一律拒绝，避免 /api/../../ 之类的穿越。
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

    /** 路由：三个 /api 端点 + 静态回落。 */
    async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
        const url = new URL(req.url ?? "/", "http://localhost");

        if (url.pathname === "/api/stream" && req.method === "GET") {
            const sid = url.searchParams.get("sid") ?? "";
            if (!PLAYER_ID_PATTERN.test(sid)) {
                res.writeHead(400).end("invalid sid");
                return;
            }
            await host.openStream(sid, url.searchParams.get("name") ?? "", req, res);
            return;
        }

        if (url.pathname === "/api/input" && req.method === "POST") {
            const sid = url.searchParams.get("sid") ?? "";
            if (!PLAYER_ID_PATTERN.test(sid)) {
                res.writeHead(400).end("invalid sid");
                return;
            }
            let body: unknown;
            try {
                body = await readJsonBody(req);
            } catch {
                res.writeHead(400).end("invalid json");
                return;
            }
            const status = host.handleInput(sid, body);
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
            server!.listen(port, hostname, () => {
                resolve({ port, url: `http://${hostname}:${port}` });
            });
        });
    }

    async function close(): Promise<void> {
        await host.close();
        if (!server) return;
        await new Promise<void>((resolve) => server!.close(() => resolve()));
    }

    return { listen, close };
}

/** 读取并解析请求体 JSON；大小上限由 node 默认值兜底（客户端只发单条意图）。 */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
