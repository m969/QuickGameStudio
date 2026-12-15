import { defineConfig } from "vite";
import { existsSync } from "node:fs";
import path from "node:path";
import { createTuningApi } from "./src/server/api.ts";

/**
 * TuningEditor 的 Vite 配置。
 *
 * 端口 4332 固定且 strictPort：被占用时直接报错。
 *
 * 除了常规配置，这里挂了一个**读写调参文件**的中间件：
 *   GET  /api/tuning   读 GamePrograms/xiuxian-dungeon/public/data/tuning.json
 *   POST /api/tuning   覆写同一份文件（游戏与联机服务端启动时都会读它）
 *
 * 为什么由本工具写文件、而不是让游戏侧反向依赖：规则 R-004 要求依赖方向只能是"工具读游戏工程"。
 * 所以编辑器是唯一的写入口，游戏只读产物（G-005）。
 */
/** 目标工程与调参文件的相对路径（可用 TUNING_TARGET 覆盖工程名）。 */
const PROJECT = process.env.TUNING_TARGET ?? "xiuxian-dungeon";
/** 预览用的游戏 dev 地址（改端口用 TUNING_PREVIEW）。 */
const PREVIEW_URL = process.env.TUNING_PREVIEW ?? "http://localhost:4460/";


/**
 * 游戏内核目录：编辑器的默认值、Tuning 类型、applyTuning 校验都**直接来自游戏工程**，
 * 不在这里再抄一份。依赖方向符合规则（工具读游戏工程），游戏一行都不会 import 编辑器。
 *
 * 路径按「向上找仓库根」算出来，不写 `../../../../` 这种层数。
 */
const REPO_ROOT = findRepoRoot(process.cwd());
const GAME_KERNEL = REPO_ROOT ? path.join(REPO_ROOT, "GamePrograms", PROJECT, "src", "kernel") : null;

if (!GAME_KERNEL) {
    console.warn("[TuningEditor] 找不到仓库根，@game-kernel 将无法解析（设置 TUNING_REPO 可显式指定）");
}

export default defineConfig({
    base: "./",
    server: {
        port: 4332,
        strictPort: true,
    },
    resolve: {
        alias: {
            // 编辑器的 import 写 "@game-kernel/config.ts"，实际解析到游戏工程的 kernel 目录。
            "@game-kernel": GAME_KERNEL ?? path.join(process.cwd(), "src", "kernel"),
        },
    },
    // 预览地址从环境变量注入前端，改了端口不必改代码。
    define: {
        __PREVIEW_URL__: JSON.stringify(PREVIEW_URL),
    },
    plugins: [
        {
            name: "tuning-editor-api",
            configureServer(server) {
                server.middlewares.use(createTuningApi({ root: REPO_ROOT ?? process.cwd(), project: PROJECT }));
            },
            configurePreviewServer(server) {
                server.middlewares.use(createTuningApi({ root: REPO_ROOT ?? process.cwd(), project: PROJECT }));
            },
        },
    ],
});

/** 从当前目录向上找含 `GamePrograms/` 的仓库根；不写死 `../../..`，工具搬家也能用。 */
function findRepoRoot(start: string): string | null {
    const override = process.env.TUNING_REPO;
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

