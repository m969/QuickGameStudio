/**
 * server · 读写游戏工程的 tuning.json
 *
 * 定位：五层架构的第五层（在这里它不是一个常驻进程，而是**Vite 的开发期中间件**）。
 *       仍然是"权威写入方"：编辑器只发意图，写盘由它做，路径由参数决定。
 *
 * 为什么不做成独立 node 进程：编辑器是本地工具，`npm run dev` 一条命令能同时提供
 * 前端与这个只读/单文件写的接口，省掉一次进程管理。要拆成双进程时，把本文件
 * 放进 `src/server/index.ts` 用 `createServer` 起即可，逻辑不用改。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface TuningApiOptions {
    /** 仓库根。 */
    root: string;
    /** 目标工程名（GamePrograms/<工程>）。 */
    project: string;
}

/** 中间件签名（Vite 的 Connect 风格，不引额外类型包）。 */
export type Middleware = (req: any, res: any, next: () => void) => void;

/**
 * 创建一个只处理 `/api/tuning` 的中间件：
 *   GET  → 原样返回文件内容；不存在返回 `null`
 *   POST → 校验是合法 JSON 后覆写（父目录不存在会建）
 */
export function createTuningApi(opts: TuningApiOptions): Middleware {
    const file = path.join(opts.root, "GamePrograms", opts.project, "public", "data", "tuning.json");

    return (req, res, next) => {
        if (!req.url || !req.url.startsWith("/api/tuning")) {
            next();
            return;
        }

        res.setHeader("content-type", "application/json; charset=utf-8");
        res.setHeader("cache-control", "no-store");

        if (!req.method || req.method === "GET") {
            res.statusCode = 200;
            res.end(existsSync(file) ? readFileSync(file, "utf8") : "null");
            return;
        }

        if (req.method !== "POST") {
            res.statusCode = 405;
            res.end(JSON.stringify({ error: "只支持 GET / POST" }));
            return;
        }

        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            try {
                JSON.parse(text);
            } catch (error) {
                res.statusCode = 400;
                res.end(JSON.stringify({ error: `不是合法 JSON：${(error as Error).message}` }));
                return;
            }

            mkdirSync(path.dirname(file), { recursive: true });
            writeFileSync(file, `${text.trim()}\n`, "utf8");
            res.statusCode = 200;
            res.end(JSON.stringify({ ok: true, file: path.relative(opts.root, file).replace(/\\/g, "/") }));
        });
    };
}
