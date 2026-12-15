/**
 * server · HTTP 应用（存档服务）
 *
 * 定位：五层架构的第五层。本作是**单机**，所以这一层不跑权威内核，
 *       只做一件有状态的事：把存档安全地读出来、写回去。
 *
 * 为什么存档不放 localStorage：
 *   1. 清缓存/换浏览器会丢进度；
 *   2. 存档是"有校验、可能要迁移版本"的数据，塞进浏览器就没人管了；
 *   3. 放 server 后，将来加联机/云同步不用重做。
 *
 * 接口：
 *   GET    /api/save    读存档；没有则 404
 *   PUT    /api/save    校验 + 原子写入
 *   DELETE /api/save    删除存档（调试抽屉的"清档"）
 *   GET    /api/health  存活探测
 *
 * 副作用：读写 root/data/save.json；可选托管 root/dist 的静态文件。
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { SAVE_VERSION, restoreSave } from "../kernel/index.ts";

/** 单次请求体上限：存档只放玩家状态，1 MB 足够，超出直接拒绝。 */
const MAX_BODY_BYTES = 1024 * 1024;

/** 静态文件的 MIME 表（与模板一致，只列小游戏会用到的）。 */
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
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
};

export interface AppOptions {
    /** 工程根目录；存档写到 `<root>/data/save.json`。 */
    root: string;
    /** 是否托管 `<root>/dist`（npm run build 之后由 npm run serve 用）。 */
    serveStatic: boolean;
}

export interface App {
    listen(port: number, host: string): Promise<{ url: string }>;
    close(): Promise<void>;
}

export function createAppServer(options: AppOptions): App {
    const saveFile = path.join(options.root, "data", "save.json");
    const distDir = path.join(options.root, "dist");

    const server = createServer((request, response) => {
        void handle(request, response);
    });

    async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
        try {
            const url = new URL(request.url ?? "/", "http://127.0.0.1");

            if (url.pathname === "/api/health") {
                sendJson(response, 200, { status: "ok", version: SAVE_VERSION });
                return;
            }

            if (url.pathname === "/api/save") {
                await handleSave(request, response);
                return;
            }

            if (url.pathname.startsWith("/api/")) {
                sendJson(response, 404, { error: "找不到该接口" });
                return;
            }

            if (!options.serveStatic) {
                sendJson(response, 404, { error: "静态托管已关闭（SERVE_CLIENT=0）" });
                return;
            }
            await serveStatic(url.pathname, response);
        } catch (error) {
            const status = error instanceof HttpError ? error.status : 500;
            if (status >= 500) console.error("[server] 未处理错误：", error);
            sendJson(response, status, { error: error instanceof Error ? error.message : "未知服务错误" });
        }
    }

    /** 存档的读/写/删。 */
    async function handleSave(request: IncomingMessage, response: ServerResponse): Promise<void> {
        if (request.method === "GET") {
            try {
                const text = await readFile(saveFile, "utf8");
                response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
                response.end(text);
            } catch (error) {
                if (isMissing(error)) {
                    sendJson(response, 404, { error: "暂无存档" });
                    return;
                }
                throw error;
            }
            return;
        }

        if (request.method === "PUT") {
            const body = await readBody(request);
            let parsed: unknown;
            try {
                parsed = JSON.parse(body);
            } catch {
                throw new HttpError(400, "存档不是有效 JSON");
            }

            // 写盘前先过内核校验：坏存档宁可不写，也别把玩家的进度覆盖成非法状态。
            const restored = restoreSave(parsed, { savedAtFallback: Date.now() });
            if (!restored.ok) throw new HttpError(400, `存档校验失败：${restored.reason}`);

            await mkdir(path.dirname(saveFile), { recursive: true });
            // 原子写：先写临时文件再改名，进程被杀不会留下半个文件。
            const temporary = `${saveFile}.${process.pid}.tmp`;
            await writeFile(temporary, body, "utf8");
            await rename(temporary, saveFile);

            sendJson(response, 200, { ok: true });
            return;
        }

        if (request.method === "DELETE") {
            await rm(saveFile, { force: true });
            sendJson(response, 200, { ok: true });
            return;
        }

        sendJson(response, 405, { error: "该接口只支持 GET / PUT / DELETE" });
    }

    /** 静态文件：只认 dist 内的路径，防目录穿越。 */
    async function serveStatic(pathname: string, response: ServerResponse): Promise<void> {
        const relative = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
        const target = path.resolve(distDir, `.${relative}`);
        if (!target.startsWith(distDir)) {
            sendJson(response, 403, { error: "非法路径" });
            return;
        }

        try {
            const contents = await readFile(target);
            const type = MIME[path.extname(target)] ?? "application/octet-stream";
            response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
            response.end(contents);
        } catch (error) {
            if (isMissing(error)) {
                sendJson(response, 404, { error: "找不到文件" });
                return;
            }
            throw error;
        }
    }

    return {
        listen(port, host) {
            return new Promise((resolve, reject) => {
                server.once("error", reject);
                server.listen(port, host, () => {
                    server.off("error", reject);
                    resolve({ url: `http://${host}:${port}` });
                });
            });
        },
        close() {
            return new Promise((resolve) => server.close(() => resolve()));
        },
    };
}

/** 读请求体并限长。 */
function readBody(request: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;

        request.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                reject(new HttpError(413, "存档超过大小上限"));
                request.destroy();
                return;
            }
            chunks.push(chunk);
        });
        request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        request.on("error", reject);
    });
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
    response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
    });
    response.end(JSON.stringify(value));
}

class HttpError extends Error {
    readonly status: number;

    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

/** ENOENT 判定：只需要区分"文件不存在"这一种。 */
function isMissing(error: unknown): boolean {
    return typeof error === "object" && error !== null && (error as { code?: string }).code === "ENOENT";
}
