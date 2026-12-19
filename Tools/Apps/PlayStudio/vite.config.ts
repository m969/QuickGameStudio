import { defineConfig, type Plugin, type PreviewServer, type ViteDevServer } from "vite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import path from "node:path";

/**
 * PlayStudio 的 Vite 配置。
 *
 * 端口 4326 固定且 strictPort：被占用时直接报错。
 * 端口分配现状（避免撞车）：1420 / 4318 AssetStudio，1421 / 4317 ConfigStudio，4319 / 4320 QuickStudioHub，4338 StudioLauncher，
 * 4326 PlayStudio，4350 / 4351 与 4450 / 4451 是游戏工程的 dev 端口。
 *
 * 除了常规配置，这里挂了一个**同源代理 + 开发期接口**插件（`studioHost`），思路：
 *   - PlayStudio 自身页面与接口都在 `__playstudio/` 前缀下（`base`）；
 *   - **根路径留给被代理的游戏**：选择工程/手填地址时把目标 origin 写进 `/__playstudio/api/active`，
 *     此后所有非 `__playstudio/` 前缀的请求（HTML / 模块 / `/api` / WebSocket 升级）都转发到目标游戏。
 *   - 这样 iframe 里的游戏与 PlayStudio 同源（都是 `localhost:4326`），游戏侧无需改任何代码，
 *     PlayStudio 可以直接拿 iframe 内的 canvas 做 `captureStream()` 录屏，也支持 SSE / 分块响应。
 *
 * 为什么放在 Vite 插件里而不是单起一个 node 服务：
 *   试玩台本来就是"开发期工具"，只跑 `npm run dev`。用一个进程就能同时提供前端、工程清单与代理，
 *   省掉一次进程管理和跨端口请求。`npm run build` 出来的静态版没有代理与接口，
 *   前端会自动降级成直接跨源打开地址（仅不能录屏）。
 */

/** PlayStudio 自身的路径前缀；根路径留给被代理的游戏。 */
const STUDIO_BASE = "/__playstudio/";

export default defineConfig({
    base: STUDIO_BASE,
    server: {
        port: 4326,
        strictPort: true,
    },
    plugins: [studioHost()],
});

/** 一个可试玩的工程。port 为 null 表示没在 vite.config.ts 里读到端口。 */
interface ProjectEntry {
    name: string;
    title: string;
    port: number | null;
    url: string | null;
}

/**
 * 从当前目录向上找仓库根（含 `GamePrograms/` 的那一层）。
 *
 * 不用固定的 `../../..`：工具整体搬家、层级变了也还能找到，
 * 同时也不会因为"数错一层"而扫到别的地方。`PLAYSTUDIO_REPO` 可显式覆盖。
 */
function findRepoRoot(start: string): string | null {
    const override = process.env.PLAYSTUDIO_REPO;
    if (override && existsSync(path.join(override, "GamePrograms"))) return path.resolve(override);

    let dir = path.resolve(start);
    for (let depth = 0; depth < 6; depth += 1) {
        if (existsSync(path.join(dir, "GamePrograms"))) return dir;
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return null;
}

/** 读工程的 index.html 标题（取不到就用工程名）。 */
function readTitle(projectDir: string, fallback: string): string {
    try {
        const html = readFileSync(path.join(projectDir, "index.html"), "utf8");
        const match = html.match(/<title>([^<]+)<\/title>/i);
        return match ? match[1].trim() : fallback;
    } catch {
        return fallback;
    }
}

/** 读工程的 vite dev 端口：只认 `port: 数字` 这种写法。 */
function readPort(projectDir: string): number | null {
    try {
        const config = readFileSync(path.join(projectDir, "vite.config.ts"), "utf8");
        const match = config.match(/port:\s*(\d{2,5})/);
        return match ? Number(match[1]) : null;
    } catch {
        return null;
    }
}

/** 扫描 GamePrograms 下所有带 vite.config.ts 的工程。 */
function scanProjects(repoRoot: string): ProjectEntry[] {
    const slot = path.join(repoRoot, "GamePrograms");
    let names: string[];
    try {
        names = readdirSync(slot, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort();
    } catch {
        return [];
    }

    const projects: ProjectEntry[] = [];

    for (const name of names) {
        const dir = path.join(slot, name);
        if (!existsSync(path.join(dir, "vite.config.ts"))) continue;

        const port = readPort(dir);
        projects.push({
            name,
            title: readTitle(dir, name),
            port,
            url: port ? `http://localhost:${port}` : null,
        });
    }

    return projects;
}

/** 当前代理目标（由 `/__playstudio/api/active` 设置）。 */
interface ProxyTarget {
    protocol: "http:" | "https:";
    hostname: string;
    port: number;
    /** 目标 Host 头（与 URL 的 host 一致，含非默认端口）。 */
    host: string;
    /** 目标 origin（用于改写请求的 Origin / Referer，模拟浏览器直连）。 */
    origin: string;
}

/** 把用户填的地址解析成代理目标；仅允许 http / https，地址带路径时只取 origin。 */
function parseTarget(raw: unknown): ProxyTarget {
    let url: URL;
    try {
        url = new URL(String(raw ?? "").trim());
    } catch {
        throw new Error(`地址不是合法 URL：${String(raw)}`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error(`仅支持 http / https 地址：${url.href}`);
    }
    return {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80,
        host: url.host,
        origin: url.origin,
    };
}

/** 把代理目标作为 HTTP 请求转发：流式边读边写（支持 SSE），改写 Host / Origin / Referer。 */
function forwardHttp(target: ProxyTarget, req: http.IncomingMessage, res: http.ServerResponse): void {
    const client = target.protocol === "https:" ? https : http;
    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    headers.host = target.host;
    if (typeof headers.origin === "string") headers.origin = target.origin;
    if (typeof headers.referer === "string") {
        try {
            const referer = new URL(headers.referer);
            headers.referer = `${target.origin}${referer.pathname}${referer.search}`;
        } catch {
            /* 非法 Referer 保持原样 */
        }
    }

    const upstream = client.request(
        {
            protocol: target.protocol,
            hostname: target.hostname,
            port: target.port,
            method: req.method,
            path: req.url ?? "/",
            headers,
            rejectUnauthorized: false,
        },
        (upstreamRes) => {
            const responseHeaders = { ...upstreamRes.headers };
            delete responseHeaders.connection;
            delete responseHeaders["keep-alive"];
            delete responseHeaders["transfer-encoding"];
            delete responseHeaders.upgrade;
            res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders);
            upstreamRes.pipe(res);
        },
    );
    upstream.on("error", (error) => {
        if (res.headersSent) {
            res.destroy();
            return;
        }
        res.statusCode = 502;
        res.setHeader("content-type", "text/plain; charset=utf-8");
        res.end(`PlayStudio 无法连接目标游戏 ${target.origin}：${error.message}`);
    });
    req.pipe(upstream);
}

/** 把 WebSocket 升级请求转发到目标游戏（除 `/__playstudio/` 留给 Vite 自身 HMR 之外）。 */
function forwardUpgrade(target: ProxyTarget, req: http.IncomingMessage, socket: net.Socket, head: Buffer): void {
    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    headers.host = target.host;
    if (typeof headers.origin === "string") headers.origin = target.origin;

    const upstream =
        target.protocol === "https:"
            ? tls.connect({ host: target.hostname, port: target.port, servername: target.hostname, rejectUnauthorized: false })
            : net.connect(target.port, target.hostname);

    const fail = (): void => {
        socket.destroy();
        upstream.destroy();
    };
    upstream.once(target.protocol === "https:" ? "secureConnect" : "connect", () => {
        const lines = [`${req.method ?? "GET"} ${req.url ?? "/"} HTTP/1.1`];
        for (const [key, value] of Object.entries(headers)) {
            if (Array.isArray(value)) for (const item of value) lines.push(`${key}: ${item}`);
            else if (value !== undefined) lines.push(`${key}: ${value}`);
        }
        upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
        if (head.length > 0) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
    });
    upstream.on("error", fail);
    socket.on("error", fail);
}

/**
 * 同源代理 + 开发期接口插件（dev 与 preview 共用）：
 *   - `GET  /__playstudio/api/projects`：工程清单（只读）；
 *   - `GET  /__playstudio/api/active`：当前代理目标；
 *   - `POST /__playstudio/api/active`：设置代理目标 `{ url }`；
 *   - 其余非 `__playstudio/` 前缀请求转发到目标游戏（未设目标时根路径 302 到 `/__playstudio/`）；
 *   - WebSocket 升级：`/__playstudio/` 留给 Vite 自己的 HMR，其余转发给目标游戏。
 */
function studioHost(): Plugin {
    /** 装配中间件与升级转发；dev = ViteDevServer，preview = PreviewServer（两者都有 middlewares / httpServer）。 */
    const attach = (server: ViteDevServer | PreviewServer): void => {
        let active: ProxyTarget | null = null;

        const handler = (req: http.IncomingMessage, res: http.ServerResponse, next: () => void): void => {
            const url = req.url ?? "/";

            if (url === "/__playstudio" || url.startsWith(STUDIO_BASE)) {
                if (url === "/__playstudio/api/projects" || url.startsWith("/__playstudio/api/projects?")) {
                    const repoRoot = findRepoRoot(process.cwd());
                    res.statusCode = 200;
                    res.setHeader("content-type", "application/json; charset=utf-8");
                    res.setHeader("cache-control", "no-store");
                    res.end(JSON.stringify({ repo: repoRoot, projects: repoRoot ? scanProjects(repoRoot) : [] }));
                    return;
                }

                if (url === "/__playstudio/api/active" || url.startsWith("/__playstudio/api/active?")) {
                    res.setHeader("content-type", "application/json; charset=utf-8");
                    res.setHeader("cache-control", "no-store");
                    if (req.method === "POST") {
                        let body = "";
                        req.on("data", (chunk) => {
                            body += chunk;
                        });
                        req.on("end", () => {
                            try {
                                const parsed = JSON.parse(body || "{}") as { url?: unknown };
                                active = parseTarget(parsed.url);
                                res.statusCode = 200;
                                res.end(JSON.stringify({ ok: true, target: active.origin }));
                            } catch (error) {
                                res.statusCode = 400;
                                res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
                            }
                        });
                        return;
                    }
                    res.statusCode = 200;
                    res.end(JSON.stringify({ ok: true, target: active?.origin ?? null }));
                    return;
                }

                // 其余 __playstudio/ 下的请求交给 Vite 自身（页面、源码模块、favicon、HMR ping 等）
                next();
                return;
            }

            if (!active) {
                if ((req.method === "GET" || req.method === "HEAD") && (url === "/" || url.startsWith("/?"))) {
                    // 未选游戏时访问根路径：回到 PlayStudio 入口（保留 ?project= 等查询串）。
                    res.statusCode = 302;
                    res.setHeader("location", `${STUDIO_BASE}${url.slice(1)}`);
                    res.end();
                    return;
                }
                res.statusCode = 404;
                res.setHeader("content-type", "text/plain; charset=utf-8");
                res.end("PlayStudio：尚未选择要代理的游戏，请打开 /__playstudio/");
                return;
            }

            forwardHttp(active, req, res);
        };

        server.middlewares.use(handler);

        const httpServer = server.httpServer;
        if (httpServer) {
            httpServer.on("upgrade", (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => {
                const url = req.url ?? "/";
                // Vite 自己的 HMR WebSocket 走 __playstudio/ 前缀，交给 Vite 的 upgrade 监听器处理。
                if (url === "/__playstudio" || url.startsWith(STUDIO_BASE)) return;
                if (!active) {
                    socket.destroy();
                    return;
                }
                forwardUpgrade(active, req, socket, head);
            });
        }
    };

    return {
        name: "playstudio-studio-host",
        configureServer(server) {
            attach(server);
        },
        configurePreviewServer(server) {
            attach(server);
        },
    };
}
