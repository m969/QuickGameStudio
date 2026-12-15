/**
 * server · 剧本文件的读写接口（Vite 开发期中间件）
 *
 * 定位：五层架构的第五层。它是**唯一的写入口**：编辑器只发意图，写盘在这里做。
 * 依赖方向符合 R-004：工具读/写游戏工程，游戏一行都不 import 编辑器。
 *
 * 接口：
 *   GET  /api/story      读 GamePrograms/<project>/public/data/story.json
 *   PUT  /api/story      校验（用游戏内核 validateStory）通过后原子覆写
 *   POST /api/story/check 只校验不写（编辑器实时校验用）
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export interface StoryApiOptions {
    root: string;
    project: string;
}

/** 中间件签名（Vite 的 Connect 风格）。 */
export type Middleware = (req: any, res: any, next: () => void) => void;

export function createStoryApi(opts: StoryApiOptions): Middleware {
    const file = path.join(opts.root, "GamePrograms", opts.project, "public", "data", "story.json");
    // 校验直接来自**目标游戏工程的 kernel**（工具读游戏工程，R-004）。
    // 这里用运行时动态 import 而不是静态 import：路径依赖 STORY_TARGET，
    // 而且 vite.config.ts 加载时还没有 @game-kernel 别名。
    const scriptUrl = pathToFileURL(path.join(opts.root, "GamePrograms", opts.project, "src", "kernel", "script.ts")).href;

    return (req, res, next) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (!url.pathname.startsWith("/api/story")) return next();

        if (req.method === "GET") {
            if (!existsSync(file)) {
                sendJson(res, 404, { error: `剧本文件不存在：${file}` });
                return;
            }
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(readFileSync(file, "utf8"));
            return;
        }

        if (req.method === "PUT" || req.method === "POST") {
            const chunks: Buffer[] = [];
            req.on("data", (chunk: Buffer) => chunks.push(chunk));
            req.on("end", () => {
                void handleWrite();
            });

            async function handleWrite(): Promise<void> {
                try {
                    const { validateStory } = (await import(scriptUrl)) as { validateStory: (value: unknown) => { errors: string[]; warnings: string[] } };
                    const body = Buffer.concat(chunks).toString("utf8");
                    const story = JSON.parse(body) as unknown;
                    const report = validateStory(story);

                    // 校验不通过就拒绝写入：不能把游戏读不出来的剧本写进游戏工程。
                    if (report.errors.length > 0) {
                        sendJson(res, 400, { error: "剧本校验未通过", report });
                        return;
                    }

                    if (req.method === "POST") {
                        sendJson(res, 200, { ok: true, report });
                        return;
                    }

                    mkdirSync(path.dirname(file), { recursive: true });
                    const temporary = `${file}.${process.pid}.tmp`;
                    writeFileSync(temporary, `${JSON.stringify(story, null, 2)}\n`, "utf8");
                    renameSync(temporary, file);
                    sendJson(res, 200, { ok: true, report });
                } catch (error) {
                    sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
                }
            }
            return;
        }

        sendJson(res, 405, { error: "只支持 GET / PUT / POST" });
    };
}

function sendJson(res: any, status: number, value: unknown): void {
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(value));
}
