/**
 * server · HTTP 应用（存档服务 + 静态托管）
 *
 * 定位：五层架构的第五层。本作是短篇单机，所以这一层不跑权威内核，
 *       只做两件事：读写存档（`/api/save`）、上线时托管 `dist/`。
 *
 * 为什么存档放 server：与 xiuxian-path 同一套约定，清浏览器缓存不会丢进度；
 *       存档写盘前用内核的 restoreSave 校验，坏档宁可不写也不覆盖。
 *
 * 接口：
 *   GET    /api/save    读存档；没有则 404
 *   PUT    /api/save    校验 + 原子写入
 *   DELETE /api/save    删除存档
 *   GET    /api/health  存活探测
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { SAVE_VERSION, applyStory, createWorld, restoreSave } from "../kernel/index.ts";

/** 单次请求体上限：存档只放玩家状态，1 MB 足够。 */
const MAX_BODY_BYTES = 1024 * 1024;

/** 静态文件的 MIME 表（只列小游戏会用到的）。 */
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
};

export interface AppOptions {
    root: string;
    serveStatic: boolean;
}

export interface App {
    listen(port: number, host: string): Promise<{ url: string }>;
    close(): Promise<void>;
}

export function createAppServer(options: AppOptions): App {
    const saveFile = path.join(options.root, "data", "save.json");
    const storyFile = path.join(options.root, "public", "data", "story.json");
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

    /** 存档的读 / 写 / 删。 */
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

            // 用当前剧本校验存档：剧本改过之后旧档指向的节点可能已经没了，要挡住。
            const story = JSON.parse(await readFile(storyFile, "utf8")) as unknown;
            const probe = createWorld();
            applyStory(probe, story);
            const restored = restoreSave(probe, parsed);
            if (!restored.ok) throw new HttpError(400, `存档校验失败：${restored.reason}`);

            await mkdir(path.dirname(saveFile), { recursive: true });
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
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(JSON.stringify(value));
}

class HttpError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

function isMissing(error: unknown): boolean {
    return typeof error === "object" && error !== null && (error as { code?: string }).code === "ENOENT";
}
