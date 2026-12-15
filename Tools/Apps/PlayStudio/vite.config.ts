import { defineConfig, type Plugin } from "vite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * PlayStudio 的 Vite 配置。
 *
 * 端口 4326 固定且 strictPort：被占用时直接报错。
 * 端口分配现状（避免撞车）：1420 / 4318 AssetStudio，1421 / 4317 ConfigStudio，4319 / 4320 QuickStudioHub，4338 StudioLauncher，
 * 4326 PlayStudio，4350 / 4351 与 4450 / 4451 是游戏工程的 dev 端口。
 *
 * 除了常规配置，这里还挂了一个**开发期中间件** `/api/projects`：
 * 扫描 `GamePrograms/` 下各工程的 vite.config.ts 端口与 index.html 标题，
 * 让试玩台能下拉切换工程，而不是每次手打 URL。
 *
 * 为什么放在 Vite 插件里而不是单起一个 node 服务：
 *   试玩台本来就是"开发期工具"，只跑 `npm run dev`。用一个进程就能同时提供前端与
 *   这个只读的工程清单，省掉一次进程管理和跨端口请求。`npm run build` 出来的静态版
 *   没有这个接口，届时手动填地址仍可用（前端已做降级）。
 */
export default defineConfig({
    base: "./",
    server: {
        port: 4326,
        strictPort: true,
    },
    plugins: [projectsApi()],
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

/** 提供 `GET /api/projects`：工程清单（只读，无副作用）。 */
function projectsApi(): Plugin {
    /** dev 与 preview 都用同一份处理逻辑。 */
    const handler = (req: { url?: string }, res: any, next: () => void): void => {
        if (!req.url || !req.url.startsWith("/api/projects")) {
            next();
            return;
        }

        const repoRoot = findRepoRoot(process.cwd());
        const body = JSON.stringify({
            repo: repoRoot,
            projects: repoRoot ? scanProjects(repoRoot) : [],
        });

        res.statusCode = 200;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.setHeader("cache-control", "no-store");
        res.end(body);
    };

    return {
        name: "playstudio-projects-api",
        configureServer(server) {
            server.middlewares.use(handler);
        },
        configurePreviewServer(server) {
            server.middlewares.use(handler);
        },
    };
}
