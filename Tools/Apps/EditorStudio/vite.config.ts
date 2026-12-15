import { defineConfig, type Plugin } from "vite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import net from "node:net";
import path from "node:path";

/**
 * EditorStudio 的 Vite 配置。
 *
 * 端口 4334 固定且 strictPort：被占用时直接报错。
 *
 * 挂一个中间件，既**发现**也**管理** Tools/Apps 下的各工程：
 *   GET  /api/editors          编辑器清单（含端口与是否在跑）
 *   GET  /api/editors/status   单个工程的运行状态 + 启动日志尾巴（?dir=）
 *   POST /api/editors/start    拉起 `npm run dev`（cwd = 目标工程）
 *   POST /api/editors/stop     停掉它（PID 树；不是本进程起的也能按端口找到）
 *
 * 为什么放在 dev 中间件而不是前端：拉起进程需要 Node 能力；而且 EditorStudio 本身
 * 就是 `npm run dev` 起的 vite，中间件与进程同生共死，没多一个常驻服务。
 *
 * 与 PlayStudio 的分工：
 *   PlayStudio   扫 `GamePrograms/`（看游戏，带手机设备框）
 *   EditorStudio 扫 `Tools/Apps/`（看编辑器 + 管理它们的进程，桌面尺寸）
 */
export default defineConfig({
    base: "./",
    server: {
        port: 4334,
        strictPort: true,
    },
    plugins: [editorsApi()],
});

/** 一个可打开的编辑器工程。port 为 null 表示没在 vite.config.ts 里读到端口。 */
interface EditorEntry {
    name: string;
    /** 目录名（Tools/Apps 下的一级子目录）。 */
    dir: string;
    /** package.json 的 name，取不到就用目录名。 */
    packageName: string;
    port: number | null;
    url: string | null;
    /**
     * `editor` = 本职是编辑器（package.json 里写了 `"editorstudio": "editor"`）；
     * `other` = 其它本地 Web 工具，也允许塞进 iframe 看，但不保证体验。
     */
    kind: "editor" | "other";
    /** 端口当前是否有人在听（请求时现场探测）。 */
    running?: boolean;
}

/** 本进程拉起的子进程：只记日志尾巴，够排错就行（不往磁盘写日志）。 */
interface ManagedChild {
    child: ChildProcess;
    logs: string[];
    startedAt: number;
    exited: boolean;
}

const children = new Map<string, ManagedChild>();
const LOG_MAX_LINES = 40;

/**
 * 从当前目录向上找仓库根（含 `Tools/` 的那一层）。
 * 不写死 `../../..`：工具搬家、层级变了也能找到；`EDITORSTUDIO_REPO` 可显式覆盖。
 */
function findRepoRoot(start: string): string | null {
    const override = process.env.EDITORSTUDIO_REPO;
    if (override && existsSync(path.join(override, "Tools"))) return path.resolve(override);

    let dir = path.resolve(start);
    for (let depth = 0; depth < 6; depth += 1) {
        if (existsSync(path.join(dir, "Tools")) && existsSync(path.join(dir, "GamePrograms"))) return dir;
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return null;
}

/** 读 vite dev 端口：只认 `port: 数字` 这种写法。 */
function readPort(configPath: string): number | null {
    try {
        const match = readFileSync(configPath, "utf8").match(/port:\s*(\d{2,5})/);
        return match ? Number(match[1]) : null;
    } catch {
        return null;
    }
}

/** 扫描 Tools/Apps 下的所有 Vite 工程（排除自己）。 */
function scanEditors(repoRoot: string): EditorEntry[] {
    const slot = path.join(repoRoot, "Tools", "Apps");
    let names: string[];

    try {
        names = readdirSync(slot, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort();
    } catch {
        return [];
    }

    const editors: EditorEntry[] = [];

    for (const dir of names) {
        // 自己不算"可切换的编辑器"。
        if (dir === "EditorStudio") continue;

        const projectDir = path.join(slot, dir);
        const configPath = path.join(projectDir, "vite.config.ts");
        if (!existsSync(configPath)) continue;

        let packageName = dir;
        let kind: EditorEntry["kind"] = "other";
        try {
            const pkg = JSON.parse(readFileSync(path.join(projectDir, "package.json"), "utf8")) as {
                name?: string;
                editorstudio?: string;
            };
            packageName = pkg.name ?? dir;
            if (pkg.editorstudio === "editor") kind = "editor";
        } catch {
            // 没有 package.json 就用目录名。
        }

        const port = readPort(configPath);
        editors.push({
            name: dir,
            dir,
            packageName,
            port,
            url: port ? `http://localhost:${port}` : null,
            kind,
        });
    }

    return editors;
}

/**
 * 探测某个端口有没有人在听。
 * vite 在 Windows 上常常只监听 IPv6 的 `::1`，所以两个地址都要试。
 */
function probePort(port: number): Promise<boolean> {
    return Promise.all([probeHost("127.0.0.1", port), probeHost("::1", port)]).then((results) => results.some(Boolean));
}

function probeHost(host: string, port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = net.connect({ host, port });
        const finish = (ok: boolean) => {
            socket.destroy();
            resolve(ok);
        };
        socket.setTimeout(300);
        socket.once("connect", () => finish(true));
        socket.once("timeout", () => finish(false));
        socket.once("error", () => finish(false));
    });
}

/** 按端口找监听进程的 PID（Windows：netstat -ano；别的平台：lsof）。找不到返回 null。 */
function findPidByPort(port: number): Promise<number | null> {
    return new Promise((resolve) => {
        const command = process.platform === "win32" ? "netstat" : "lsof";
        const args = process.platform === "win32" ? ["-ano"] : ["-ti", `tcp:${port}`];
        execFile(command, args, { windowsHide: true }, (error, stdout) => {
            if (error && !stdout) {
                resolve(null);
                return;
            }
            if (process.platform !== "win32") {
                const pid = Number(String(stdout).trim().split(/\s+/)[0]);
                resolve(Number.isFinite(pid) ? pid : null);
                return;
            }
            for (const line of String(stdout).split(/\r?\n/)) {
                // 例：  TCP    [::1]:4336             [::]:0                 LISTENING       69140
                if (!line.includes("LISTENING")) continue;
                if (!new RegExp(`:${port}\\s`).test(line)) continue;
                const parts = line.trim().split(/\s+/);
                const pid = Number(parts[parts.length - 1]);
                if (Number.isFinite(pid) && pid > 0) {
                    resolve(pid);
                    return;
                }
            }
            resolve(null);
        });
    });
}

/** 杀掉一棵进程树：Windows 用 taskkill /T，其它平台用进程组。 */
function killTree(pid: number): Promise<void> {
    return new Promise((resolve) => {
        if (process.platform === "win32") {
            execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve());
            return;
        }
        try {
            process.kill(-pid, "SIGTERM");
        } catch {
            try {
                process.kill(pid, "SIGTERM");
            } catch {
                // 进程已经没了。
            }
        }
        resolve();
    });
}

/** 拉起一个工程的 dev server。返回 { ok, already?, error? }。 */
async function startEditor(repoRoot: string, dir: string): Promise<{ ok: boolean; already?: boolean; error?: string }> {
    const entry = scanEditors(repoRoot).find((item) => item.dir === dir);
    if (!entry) return { ok: false, error: `找不到工程 ${dir}` };
    if (!entry.port) return { ok: false, error: `${dir} 的 vite.config.ts 里没有读到端口` };
    if (await probePort(entry.port)) return { ok: true, already: true };

    const existing = children.get(dir);
    if (existing && !existing.exited) return { ok: true };

    const projectDir = path.join(repoRoot, "Tools", "Apps", dir);
    const isWindows = process.platform === "win32";
    // Windows 上 npm 是 npm.cmd，必须经 shell 才能 spawn。
    const npm = isWindows ? "npm.cmd" : "npm";

    const child = spawn(npm, ["run", "dev"], {
        cwd: projectDir,
        env: { ...process.env, FORCE_COLOR: "0" },
        shell: isWindows,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
    });

    const record: ManagedChild = { child, logs: [], startedAt: Date.now(), exited: false };
    const pushLog = (chunk: Buffer): void => {
        for (const line of chunk.toString("utf8").split(/\r?\n/)) {
            const text = line.trimEnd();
            if (!text) continue;
            record.logs.push(text);
            while (record.logs.length > LOG_MAX_LINES) record.logs.shift();
        }
    };
    child.stdout?.on("data", pushLog);
    child.stderr?.on("data", pushLog);
    child.once("exit", (code) => {
        record.exited = true;
        record.logs.push(`[进程退出] code=${code ?? "?"}`);
        while (record.logs.length > LOG_MAX_LINES) record.logs.shift();
    });
    child.once("error", (error) => {
        record.exited = true;
        record.logs.push(`[启动失败] ${error.message}`);
    });

    children.set(dir, record);
    return { ok: true };
}

/** 停掉一个工程：优先杀本进程拉起的子进程树，否则按端口找 PID 杀。 */
async function stopEditor(repoRoot: string, dir: string): Promise<{ ok: boolean; error?: string }> {
    const entry = scanEditors(repoRoot).find((item) => item.dir === dir);
    if (!entry) return { ok: false, error: `找不到工程 ${dir}` };

    const record = children.get(dir);
    if (record && !record.exited && record.child.pid) {
        await killTree(record.child.pid);
        children.delete(dir);
        return { ok: true };
    }
    children.delete(dir);

    if (!entry.port) return { ok: true };
    const pid = await findPidByPort(entry.port);
    if (pid !== null) await killTree(pid);
    return { ok: true };
}

/** 读 JSON 请求体（小请求体，超过 64 KB 直接丢）。 */
function readJsonBody(req: any): Promise<any> {
    return new Promise((resolve) => {
        let raw = "";
        req.on("data", (chunk: Buffer) => {
            raw += chunk.toString("utf8");
            if (raw.length > 65536) raw = raw.slice(0, 65536);
        });
        req.on("end", () => {
            try {
                resolve(raw ? JSON.parse(raw) : {});
            } catch {
                resolve({});
            }
        });
        req.on("error", () => resolve({}));
    });
}

/** 编辑器管理中间件：清单 + 状态 + 启动 + 停止。 */
function editorsApi(): Plugin {
    const handler = (req: any, res: any, next: () => void): void => {
        if (!req.url || !req.url.startsWith("/api/editors")) {
            next();
            return;
        }

        void (async () => {
            const url = new URL(req.url, "http://127.0.0.1");
            const repoRoot = findRepoRoot(process.cwd());
            const json = (status: number, value: unknown): void => {
                res.statusCode = status;
                res.setHeader("content-type", "application/json; charset=utf-8");
                res.setHeader("cache-control", "no-store");
                res.end(JSON.stringify(value));
            };

            if (!repoRoot) {
                json(200, { repo: null, editors: [] });
                return;
            }

            // 清单 + 运行状态（端口现场探测）
            if (req.method === "GET" && url.pathname === "/api/editors") {
                const editors = scanEditors(repoRoot);
                await Promise.all(
                    editors.map(async (editor) => {
                        editor.running = editor.port ? await probePort(editor.port) : false;
                    })
                );
                json(200, { repo: repoRoot, editors });
                return;
            }

            // 单个工程的状态 + 日志尾巴
            if (req.method === "GET" && url.pathname === "/api/editors/status") {
                const dir = url.searchParams.get("dir") ?? "";
                const entry = scanEditors(repoRoot).find((item) => item.dir === dir);
                if (!entry) {
                    json(404, { error: `找不到工程 ${dir}` });
                    return;
                }
                const record = children.get(dir);
                const running = entry.port ? await probePort(entry.port) : false;
                json(200, {
                    dir,
                    port: entry.port,
                    running,
                    starting: Boolean(record && !record.exited && !running),
                    logs: record ? record.logs.slice(-12) : [],
                });
                return;
            }

            if (req.method === "POST" && url.pathname === "/api/editors/start") {
                const body = await readJsonBody(req);
                const dir = typeof body.dir === "string" ? body.dir : "";
                const result = await startEditor(repoRoot, dir);
                json(result.ok ? 200 : 400, result);
                return;
            }

            if (req.method === "POST" && url.pathname === "/api/editors/stop") {
                const body = await readJsonBody(req);
                const dir = typeof body.dir === "string" ? body.dir : "";
                const result = await stopEditor(repoRoot, dir);
                json(result.ok ? 200 : 400, result);
                return;
            }

            json(404, { error: "找不到该接口" });
        })();
    };

    return {
        name: "editorstudio-editors-api",
        configureServer(server) {
            server.middlewares.use(handler);
            server.httpServer?.once("close", () => {
                // vite 退出时把它拉起的子进程一起收掉，避免留下孤儿 dev server。
                for (const [dir, record] of children) {
                    if (record.child.pid && !record.exited) void killTree(record.child.pid);
                    children.delete(dir);
                }
            });
        },
        configurePreviewServer(server) {
            server.middlewares.use(handler);
        },
    };
}
