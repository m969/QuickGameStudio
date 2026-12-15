import { defineConfig } from "vite";
import { existsSync } from "node:fs";
import path from "node:path";
import { createStoryApi } from "./src/server/api.ts";

/**
 * StoryStudio 的 Vite 配置。
 *
 * 端口 4336 固定且 strictPort。
 * 中间件读写剧本文件（游戏工程的 public/data/story.json）：
 *   GET  /api/story   读
 *   PUT  /api/story   校验后覆写（校验用游戏内核的 validateStory，编辑器不另写一份）
 *
 * 依赖方向：工具读游戏工程（R-004）——@game-kernel 别名直接指向游戏的 kernel 目录，
 * 游戏的校验、条件求值、试玩推进都原样复用，不存在两套规则。
 */
const PROJECT = process.env.STORY_TARGET ?? "xiuxian-story";

const REPO_ROOT = findRepoRoot(process.cwd());
const GAME_KERNEL = REPO_ROOT ? path.join(REPO_ROOT, "GamePrograms", PROJECT, "src", "kernel") : null;

if (!GAME_KERNEL) {
    console.warn("[StoryStudio] 找不到仓库根，@game-kernel 将无法解析（设置 STORY_REPO 可显式指定）");
}

export default defineConfig({
    base: "./",
    server: { port: 4336, strictPort: true },
    resolve: {
        alias: {
            "@game-kernel": GAME_KERNEL ?? path.join(process.cwd(), "src", "kernel"),
        },
    },
    plugins: [
        {
            name: "story-studio-api",
            configureServer(server) {
                server.middlewares.use(createStoryApi({ root: REPO_ROOT ?? process.cwd(), project: PROJECT }));
            },
            configurePreviewServer(server) {
                server.middlewares.use(createStoryApi({ root: REPO_ROOT ?? process.cwd(), project: PROJECT }));
            },
        },
    ],
});

/** 从当前目录向上找含 `GamePrograms/` 的仓库根；不写死 `../../..`，工具搬家也能用。 */
function findRepoRoot(start: string): string | null {
    const override = process.env.STORY_REPO;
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
