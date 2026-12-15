/**
 * server · HTTP 应用
 *
 * 定位：五层架构的第五层。持有**同一份** src/kernel 世界，按固定步长推进，
 *       把快照推给客户端、把意图收进来。不做渲染、不引 three（TEMPLATE-SPEC §3）。
 *
 * 为什么把 app 与入口分开：开发期（scripts 等价物）与上线（index.ts）必须用同一份实现，
 * 否则"本地能跑、线上不一样"这类问题会在最难查的时候出现。
 *
 * 输入：{ root, serveStatic } —— root 是工程根（静态文件在 root/dist）
 * 输出：{ listen(port, host), close() }
 * 副作用：开一个 30 Hz 定时器、持有 SSE 连接、读 dist/ 下的静态文件
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { applyIntent, createWorld, drainEvents, snapshot, step, DT } from "../kernel/index.ts";
import type { GameEvent, Intent } from "../kernel/index.ts";

/** 每推进多少 tick 广播一次快照：30 Hz 模拟 → 15 Hz 快照。 */
const SNAPSHOT_EVERY = 2;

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
    // 服务端决定种子：种子是"这次运行"的属性，所以 Date 只允许出现在这一层（内核里禁止）。
    const world = createWorld({ seed: Date.now() >>> 0 });

    /** 已连上的 SSE 客户端。 */
    const clients = new Set<ServerResponse>();
    /** 攒到下一次广播的事件。没人在线时直接丢弃，避免无限增长。 */
    let events: GameEvent[] = [];
    let tick = 0;

    const timer = setInterval(advance, Math.round(DT * 1000));
    let server: Server | null = null;

    /** 一个固定步：推进世界 → 收事件 → 每 2 tick 广播一次。 */
    function advance(): void {
        step(world, DT);
        tick += 1;

        const fresh = drainEvents(world);
        if (fresh.length > 0) events.push(...fresh);

        if (tick % SNAPSHOT_EVERY === 0) broadcast();
    }

    /** 把当前快照 + 事件推给所有客户端。 */
    function broadcast(): void {
        if (clients.size === 0) {
            events = [];
            return;
        }

        const payload = `data: ${JSON.stringify({ type: "snapshot", tick, snapshot: snapshot(world), events })}\n\n`;
        events = [];
        for (const client of clients) client.write(payload);
    }

    /** SSE：先发一份 hello（当前快照），之后按 15 Hz 推。 */
    function openStream(req: IncomingMessage, res: ServerResponse): void {
        res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
        });
        res.write(`data: ${JSON.stringify({ type: "hello", tick, snapshot: snapshot(world), events: [] })}\n\n`);

        clients.add(res);
        req.on("close", () => {
            clients.delete(res);
        });
    }

    /** POST /api/input：读一条 Intent 应用到权威世界。 */
    async function handleInput(req: IncomingMessage, res: ServerResponse): Promise<void> {
        const intent = (await readJsonBody(req)) as Intent;
        applyIntent(world, intent);
        res.writeHead(204).end();
    }

    /** 健康检查：运维与"服务端到底有没有在跑"的判断都用它。 */
    function handleHealth(res: ServerResponse): void {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(
            JSON.stringify({
                tick,
                coins: Math.floor(world.coins),
                rating: Math.round(world.rating * 10) / 10,
                stars: world.stars,
                tourists: world.tourists,
                capacity: Math.floor(world.capacity),
                buildings: world.buildings.length,
                clients: clients.size,
            })
        );
    }

    /** 静态托管：dist/ 下的文件；找不到时回退 index.html（单页应用）。 */
    async function serveStaticFile(res: ServerResponse, urlPath: string): Promise<void> {
        const distDir = path.join(opts.root, "dist");
        const relative = urlPath === "/" ? "index.html" : decodeURIComponent(urlPath).replace(/^\/+/, "");
        const file = path.resolve(distDir, relative);

        // 越出 dist 的路径一律拒绝，避免 /api/../../ 之类的穿越。
        if (!file.startsWith(distDir)) {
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

        if (url.pathname === "/api/stream") {
            openStream(req, res);
            return;
        }
        if (url.pathname === "/api/input" && req.method === "POST") {
            await handleInput(req, res);
            return;
        }
        if (url.pathname === "/api/health") {
            handleHealth(res);
            return;
        }
        if (!opts.serveStatic) {
            res.writeHead(404).end("static disabled（SERVE_CLIENT=0）");
            return;
        }

        await serveStaticFile(res, url.pathname);
    }

    function listen(port: number, host = "127.0.0.1"): Promise<{ port: number; url: string }> {
        server = createServer((req, res) => {
            void route(req, res);
        });

        return new Promise((resolve, reject) => {
            server!.once("error", reject);
            server!.listen(port, host, () => {
                resolve({ port, url: `http://${host}:${port}` });
            });
        });
    }

    function close(): Promise<void> {
        clearInterval(timer);
        for (const client of clients) client.end();
        clients.clear();

        if (!server) return Promise.resolve();
        return new Promise((resolve) => server!.close(() => resolve()));
    }

    return { listen, close };
}

/** 读取并解析请求体 JSON；大小上限由 node 默认值兜底（小游戏只发单条意图）。 */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
