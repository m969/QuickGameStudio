import { defineConfig, type Plugin } from "vite";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { spawn, execFile } from "node:child_process";
import net from "node:net";
import path from "node:path";

/**
 * StudioLauncher · Vite 配置。
 *
 * 端口 4338 固定且 strictPort。
 * 中间件（Node 侧）负责三件事：
 *   1. 读清单：GamePrograms/manifest.json（游戏） + Tools/manifest.json / Tools/Apps（编辑器）
 *   2. 探活：HTTP 端口（IPv4 + IPv6 都试）
 *   3. 启停：`npm run dev` —— **独立存活**（detached + unref + 记 PID），启动器关了它照跑；
 *      下次打开按端口探测接管，也能 `taskkill /T /F` 停掉（记录在案或按端口找到 PID）。
 *
 * 为什么独立存活：启动器是"入口"，不是"宿主"；关了启动器游戏/编辑器不该跟着死。
 * 进程记录粒度到目录：`<kind>:<dir>` → { pid, port, startedAt }，写在 .state/processes.json。
 */
export default defineConfig({
    base: "./",
    server: {
        port: 4338,
        strictPort: true,
    },
    plugins: [launcherApi()],
});

const SELF_DIR = "StudioLauncher";

export interface ProgramEntry {
    name: string;
    title: string;
    path: string;
    purpose: string;
    engine: string;
    category: string;
    port: number;
    url: string;
    kind: "game";
    running: boolean;
    starting: boolean;
}

export interface EditorEntry {
    name: string;
    title: string;
    purpose: string;
    port: number | null;
    url: string | null;
    scope: string;
    kind: "editor" | "other";
    running: boolean;
    starting: boolean;
}

/** 一个被拉起的进程记录（持久化到 .state/processes.json）。 */
interface ProcessRecord {
    pid: number;
    port: number;
    kind: "game" | "editor";
    dir: string;
    startedAt: number;
}

/** 从当前目录向上找仓库根（同时含 Tools/ 与 GamePrograms/ 的那一层）；LAUNCHER_REPO 可覆盖。 */
function findRepoRoot(start: string): string | null {
    const override = process.env.LAUNCHER_REPO;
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

/** 端口探活：vite 在 Windows 上常只监听 IPv6 的 ::1，两个地址都试。 */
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

/** 按端口找监听进程的 PID（Windows netstat -ano；其它平台 lsof）。找不到返回 null。 */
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

/** 杀掉一棵进程树：Windows 用 taskkill /T，其它平台用进程组 / SIGTERM。 */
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
                // 已经退出。
            }
        }
        resolve();
    });
}

/** 进程是否还活着（仅用于清理陈旧记录）。 */
function pidAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/** 读 vite dev 端口（只认 `port: 数字`）。 */
function readPort(configPath: string): number | null {
    try {
        const match = readFileSync(configPath, "utf8").match(/port:\s*(\d{2,5})/);
        return match ? Number(match[1]) : null;
    } catch {
        return null;
    }
}

/** 读 JSON 文件，失败返回 null。 */
function readJson<T>(file: string): T | null {
    try {
        return JSON.parse(readFileSync(file, "utf8")) as T;
    } catch {
        return null;
    }
}

/** 游戏清单：GamePrograms/manifest.json（唯一真相源）。 */
function scanGames(repoRoot: string): Array<Omit<ProgramEntry, "running" | "starting">> {
    const manifest = readJson<{ programs?: Record<string, Record<string, unknown>> }>(
        path.join(repoRoot, "GamePrograms", "manifest.json")
    );
    const programs = manifest?.programs ?? {};
    return Object.entries(programs)
        .map(([name, meta]) => {
            const port = Number(meta.port);
            return {
                name,
                title: String(meta.title ?? name),
                path: String(meta.path ?? name),
                purpose: String(meta.purpose ?? ""),
                engine: String(meta.engine ?? ""),
                category: String(meta.category ?? ""),
                port,
                url: `http://localhost:${port}`,
                kind: "game" as const,
            };
        })
        .filter((program) => Number.isFinite(program.port))
        .sort((a, b) => a.port - b.port);
}

/** 编辑器清单：扫 Tools/Apps/*（自带 vite.config.ts），排除启动器自己；用途取 Tools/manifest.json。 */
function scanEditors(repoRoot: string): Array<Omit<EditorEntry, "running" | "starting">> {
    const slot = path.join(repoRoot, "Tools", "Apps");
    const manifest = readJson<{ tools?: Record<string, Record<string, unknown>> }>(
        path.join(repoRoot, "Tools", "manifest.json")
    );
    const tools = manifest?.tools ?? {};

    let names: string[] = [];
    try {
        names = readdirSync(slot, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort();
    } catch {
        return [];
    }

    const editors: Array<Omit<EditorEntry, "running" | "starting">> = [];
    for (const dir of names) {
        if (dir === SELF_DIR) continue;
        const projectDir = path.join(slot, dir);
        const configPath = path.join(projectDir, "vite.config.ts");
        if (!existsSync(configPath)) continue;

        let kind: EditorEntry["kind"] = "other";
        try {
            const pkg = JSON.parse(readFileSync(path.join(projectDir, "package.json"), "utf8")) as { editorstudio?: string };
            if (pkg.editorstudio === "editor") kind = "editor";
        } catch {
            // 没有 package.json 就按 other。
        }

        // manifest 里 path 形如 "Apps/StoryStudio"，按它匹配用途与 scope
        const meta = Object.entries(tools).find(([, value]) => value.path === `Apps/${dir}`)?.[1] ?? {};
        const port = readPort(configPath);
        editors.push({
            name: dir,
            title: dir,
            purpose: String(meta.purpose ?? ""),
            port,
            url: port ? `http://localhost:${port}` : null,
            scope: String(meta.scope ?? ""),
            kind,
        });
    }
    return editors;
}


/** ---- 模板商城（M2）：远程索引 + 成品工程整包安装 ---- */

/** 索引来源：可用 LAUNCHER_TEMPLATES_URL 覆盖（http(s) 地址或本地文件路径）。 */
const TEMPLATES_URL =
    process.env.LAUNCHER_TEMPLATES_URL ??
    "https://raw.githubusercontent.com/m969/GameProgramTemplates/main/templates.json";
/** 本地兄弟仓库兜底：远程索引拉不到（没推/没网）时读它。 */
const LOCAL_TEMPLATES_FILE = ["GameProgramTemplates", "templates.json"];
/** 单包限制：下载 ≤ 50MB，解压后总量 ≤ 200MB，条目 ≤ 5000。 */
const MAX_ZIP_BYTES = 50 * 1024 * 1024;
const MAX_UNZIP_BYTES = 200 * 1024 * 1024;
const MAX_ENTRIES = 5000;
/** 新装工程的端口建议区间（避开已有 4xxx 游戏端口）。 */
const PORT_RANGE_START = 4490;
const PORT_RANGE_END = 4599;

interface TemplateSource {
    type: "zip";
    /** 已按索引位置解析成绝对地址：http(s) URL 或本地文件路径。 */
    url: string;
    sha256?: string;
    size?: number;
}

interface TemplateEntry {
    id: string;
    name: string;
    version: string;
    engine: string;
    category: string;
    tags: string[];
    summary: string;
    description: string;
    author: string;
    license: string;
    preview: string | null;
    source: TemplateSource;
}

interface TemplatesPayload {
    source: { kind: "remote" | "local" | "cache" | "none"; url: string };
    templates: TemplateEntry[];
    fetchedAt: number | null;
}

/** 把索引 JSON 里的相对地址按索引所在位置解析（远程→URL，本地→绝对路径）。 */
function normalizeTemplates(raw: unknown, resolve: (url: string) => string): TemplateEntry[] {
    if (typeof raw !== "object" || raw === null) return [];
    const list = (raw as { templates?: unknown }).templates;
    if (!Array.isArray(list)) return [];

    const out: TemplateEntry[] = [];
    for (const item of list) {
        if (typeof item !== "object" || item === null) continue;
        const t = item as Record<string, any>;
        if (typeof t.id !== "string" || typeof t.name !== "string") continue;
        if (typeof t.source?.url !== "string") continue;
        out.push({
            id: t.id,
            name: t.name,
            version: String(t.version ?? "1.0.0"),
            engine: String(t.engine ?? ""),
            category: String(t.category ?? ""),
            tags: Array.isArray(t.tags) ? t.tags.map(String) : [],
            summary: String(t.summary ?? ""),
            description: String(t.description ?? ""),
            author: String(t.author ?? ""),
            license: String(t.license ?? ""),
            preview: typeof t.preview === "string" && t.preview ? resolve(t.preview) : null,
            source: {
                type: "zip",
                url: resolve(t.source.url),
                sha256: typeof t.source.sha256 === "string" ? t.source.sha256 : undefined,
                size: typeof t.source.size === "number" ? t.source.size : undefined,
            },
        });
    }
    return out;
}

/** 拉索引：远程 → 本地兄弟仓库 → 缓存。结果写 .state/templates-cache.json。 */
async function loadTemplates(repoRoot: string): Promise<TemplatesPayload> {
    const cacheFile = path.join(repoRoot, "Tools", "Apps", SELF_DIR, ".state", "templates-cache.json");
    const cache = readJson<{ at: number; source: TemplatesPayload["source"]; templates: TemplateEntry[] }>(cacheFile);
    const saveCache = (source: TemplatesPayload["source"], templates: TemplateEntry[]): void => {
        try {
            mkdirSync(path.dirname(cacheFile), { recursive: true });
            writeFileSync(cacheFile, JSON.stringify({ at: Date.now(), source, templates }), "utf8");
        } catch {
            // 缓存写失败不影响本次结果。
        }
    };

    // 1) 远程（只拉静态索引，没有服务器）
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);
        try {
            const response = await fetch(TEMPLATES_URL, { signal: controller.signal });
            if (response.ok) {
                const raw = await response.json();
                const templates = normalizeTemplates(raw, (url) => new URL(url, new URL(".", TEMPLATES_URL).href).href);
                if (templates.length > 0) {
                    const source = { kind: "remote" as const, url: TEMPLATES_URL };
                    saveCache(source, templates);
                    return { source, templates, fetchedAt: Date.now() };
                }
            }
        } finally {
            clearTimeout(timer);
        }
    } catch {
        // 远程不可用：继续试本地
    }

    // 2) 本地兄弟仓库（没推、或没网时的开发用法）
    const localFile = path.resolve(repoRoot, "..", ...LOCAL_TEMPLATES_FILE);
    if (existsSync(localFile)) {
        try {
            const raw = JSON.parse(readFileSync(localFile, "utf8"));
            const baseDir = path.dirname(localFile);
            const templates = normalizeTemplates(raw, (url) => path.resolve(baseDir, url));
            if (templates.length > 0) {
                const source = { kind: "local" as const, url: localFile };
                saveCache(source, templates);
                return { source, templates, fetchedAt: Date.now() };
            }
        } catch {
            // 本地索引坏了：落缓存
        }
    }

    // 3) 缓存
    if (cache && cache.templates.length > 0) {
        return { source: { ...cache.source, kind: "cache" }, templates: cache.templates, fetchedAt: cache.at };
    }
    return { source: { kind: "none", url: "" }, templates: [], fetchedAt: null };
}

/** 取模板包的字节：http(s) 或本地文件；限大小。 */
async function readTemplateBytes(url: string, maxBytes: number): Promise<Uint8Array> {
    if (/^https?:\/\//i.test(url)) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 30000);
        try {
            const response = await fetch(url, { signal: controller.signal });
            if (!response.ok) throw new Error(`下载模板失败：HTTP ${response.status}`);
            const declared = Number(response.headers.get("content-length") ?? 0);
            if (declared > maxBytes) throw new Error(`模板包过大：${declared} 字节`);
            const buffer = new Uint8Array(await response.arrayBuffer());
            if (buffer.byteLength > maxBytes) throw new Error(`模板包过大：${buffer.byteLength} 字节`);
            return buffer;
        } finally {
            clearTimeout(timer);
        }
    }
    const buffer = readFileSync(url);
    if (buffer.byteLength > maxBytes) throw new Error(`模板包过大：${buffer.byteLength} 字节`);
    return new Uint8Array(buffer);
}

/** 挑一个空闲端口：既不在 manifest 里，也没有人在听。 */
async function pickFreePort(repoRoot: string): Promise<number> {
    const taken = new Set(scanGames(repoRoot).map((game) => game.port));
    for (let port = PORT_RANGE_START; port <= PORT_RANGE_END; port += 1) {
        if (taken.has(port)) continue;
        if (await probePort(port)) continue;
        return port;
    }
    return PORT_RANGE_END;
}

/** 安装结果（回给前端，含"可直接粘贴的 manifest 条目"）。 */
interface InstallResult {
    ok: boolean;
    error?: string;
    name?: string;
    port?: number;
    files?: number;
    manifestEntry?: Record<string, unknown>;
}

/**
 * 安装一个成品模板：下载 → 校验 sha256 → 解压（防路径穿越 / 限大小）→ 写进 GamePrograms/<name> → 改写 name 与 port。
 * **不执行模板里的任何脚本，也不自动 npm install**（安全红线：模板是外部内容）。
 */
async function installTemplate(
    repoRoot: string,
    payload: TemplatesPayload,
    id: string,
    name: string,
    port: number | null
): Promise<InstallResult> {
    const template = payload.templates.find((item) => item.id === id);
    if (!template) return { ok: false, error: `索引里没有模板 ${id}` };
    if (!/^[a-z][a-z0-9-]{1,32}$/.test(name)) return { ok: false, error: "工程名需为小写字母开头的 kebab-case（≤33 字符）" };

    const targetDir = path.join(repoRoot, "GamePrograms", name);
    if (existsSync(targetDir)) return { ok: false, error: `GamePrograms/${name} 已存在` };
    if (scanGames(repoRoot).some((game) => game.name === name || game.path === name)) {
        return { ok: false, error: `manifest 里已有 ${name}，换个名字` };
    }

    // 端口：没指定就挑一个空闲的；指定了要校验空闲且不在 manifest 里
    let chosenPort = port;
    if (chosenPort === null) {
        chosenPort = await pickFreePort(repoRoot);
    } else {
        if (!Number.isInteger(chosenPort) || chosenPort < 1024 || chosenPort > 65535) {
            return { ok: false, error: "端口需为 1024~65535 的整数" };
        }
        if (scanGames(repoRoot).some((game) => game.port === chosenPort)) {
            return { ok: false, error: `端口 ${chosenPort} 已被 manifest 里的工程占用` };
        }
        if (await probePort(chosenPort)) return { ok: false, error: `端口 ${chosenPort} 正在被监听` };
    }

    // 下载 + 校验和
    const bytes = await readTemplateBytes(template.source.url, MAX_ZIP_BYTES);
    if (template.source.sha256) {
        const actual = createHash("sha256").update(bytes).digest("hex");
        if (actual !== template.source.sha256) {
            return { ok: false, error: `校验和不匹配：期望 ${template.source.sha256.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…` };
        }
    }

    // 解压：条目名校验（拒绝对路径 / .. / 盘符）+ 总量限制
    let files: Record<string, Uint8Array>;
    try {
        files = unzipSync(bytes, {
            filter: (file) => {
                const entry = file.name.replace(/\\/g, "/");
                if (entry.startsWith("/") || /^[a-z]:/i.test(entry)) {
                    throw new Error(`模板包含绝对路径：${file.name}`);
                }
                if (entry.split("/").includes("..")) throw new Error(`模板包含路径穿越：${file.name}`);
                return true;
            },
        });
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }

    const names = Object.keys(files);
    if (names.length > MAX_ENTRIES) return { ok: false, error: `模板条目过多（${names.length}）` };
    let total = 0;
    for (const key of names) total += files[key].byteLength;
    if (total > MAX_UNZIP_BYTES) return { ok: false, error: `解压后过大（${Math.round(total / 1024 / 1024)} MB）` };

    // 若所有条目都在同一个顶层目录下（zip 带了一层壳），剥掉它
    const segs = new Set(names.map((key) => key.split("/")[0]));
    const hasRootFile = names.some((key) => !key.includes("/"));
    const stripPrefix = segs.size === 1 && !hasRootFile;

    const written: string[] = [];
    for (const key of names) {
        const relative = stripPrefix ? key.split("/").slice(1).join("/") : key;
        if (!relative || relative.endsWith("/")) continue;
        const dest = path.resolve(targetDir, relative);
        if (!dest.startsWith(path.resolve(targetDir) + path.sep)) {
            return { ok: false, error: `模板包含越界路径：${key}` };
        }
        mkdirSync(path.dirname(dest), { recursive: true });
        writeFileSync(dest, files[key]);
        written.push(relative);
    }

    // 改写两处：package.json 的 name、vite.config.ts 的 port（其余原样保留）
    const pkgFile = path.join(targetDir, "package.json");
    if (!existsSync(pkgFile)) return { ok: false, error: "模板里没有 package.json（不是可运行的成品工程）" };
    try {
        const pkg = JSON.parse(readFileSync(pkgFile, "utf8")) as Record<string, unknown>;
        pkg.name = name;
        writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
    } catch {
        return { ok: false, error: "模板里的 package.json 不是合法 JSON" };
    }
    const viteFile = path.join(targetDir, "vite.config.ts");
    if (existsSync(viteFile)) {
        const text = readFileSync(viteFile, "utf8");
        writeFileSync(viteFile, text.replace(/port:\s*\d{2,5}/, `port: ${chosenPort}`), "utf8");
    }

    return {
        ok: true,
        name,
        port: chosenPort,
        files: written.length,
        manifestEntry: {
            title: template.name,
            path: name,
            purpose: template.summary,
            engine: template.engine,
            category: template.category,
            port: chosenPort,
            start: "npm run dev",
            status: "prototype",
        },
    };
}

/** 启动器专用中间件（清单 + 启停 + 进程记录）。 */
function launcherApi(): Plugin {
    const handler = (req: any, res: any, next: () => void): void => {
        if (!req.url || !req.url.startsWith("/api/launcher")) {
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
                json(502, { error: "找不到仓库根（含 Tools/ 与 GamePrograms/ 的目录）" });
                return;
            }

            const stateDir = path.join(repoRoot, "Tools", "Apps", SELF_DIR, ".state");
            const stateFile = path.join(stateDir, "processes.json");

            const loadRecords = (): Record<string, ProcessRecord> => readJson<Record<string, ProcessRecord>>(stateFile) ?? {};
            const saveRecords = (records: Record<string, ProcessRecord>): void => {
                mkdirSync(stateDir, { recursive: true });
                writeFileSync(stateFile, `${JSON.stringify(records, null, 2)}\n`, "utf8");
            };

            /** 清理已退出的进程记录。 */
            const prune = (records: Record<string, ProcessRecord>): Record<string, ProcessRecord> => {
                for (const [key, record] of Object.entries(records)) {
                    if (!pidAlive(record.pid)) delete records[key];
                }
                return records;
            };

            /** 把 (kind, dir) 解析成目标：端口 + 规范目录名（游戏取 manifest 的 path，编辑器取目录名）。 */
            const resolveTarget = (
                kind: "game" | "editor",
                dir: string
            ): { port: number; dirName: string } | { error: string } => {
                if (kind === "game") {
                    const game = scanGames(repoRoot).find((item) => item.path === dir || item.name === dir);
                    if (!game) return { error: `找不到游戏：${dir}` };
                    return { port: game.port, dirName: game.path };
                }
                const editor = scanEditors(repoRoot).find((item) => item.name === dir);
                if (!editor) return { error: `找不到编辑器：${dir}` };
                if (!editor.port) return { error: `${dir} 没有读到端口` };
                return { port: editor.port, dirName: editor.name };
            };

            /** 拉起一个工程：独立存活（detached + unref），PID 记进 state。 */
            const start = async (kind: "game" | "editor", dir: string): Promise<{ ok: boolean; already?: boolean; error?: string }> => {
                const target = resolveTarget(kind, dir);
                if ("error" in target) return { ok: false, error: target.error };
                if (await probePort(target.port)) return { ok: true, already: true };

                const projectDir =
                    kind === "game"
                        ? path.join(repoRoot, "GamePrograms", target.dirName)
                        : path.join(repoRoot, "Tools", "Apps", target.dirName);
                const isWindows = process.platform === "win32";
                const npm = isWindows ? "npm.cmd" : "npm";

                const child = spawn(npm, ["run", "dev"], {
                    cwd: projectDir,
                    detached: true,
                    shell: isWindows,
                    windowsHide: true,
                    stdio: "ignore",
                });
                child.unref();
                if (!child.pid) return { ok: false, error: "子进程没有 PID" };

                const records = prune(loadRecords());
                records[`${kind}:${target.dirName}`] = {
                    pid: child.pid,
                    port: target.port,
                    kind,
                    dir: target.dirName,
                    startedAt: Date.now(),
                };
                saveRecords(records);
                return { ok: true };
            };

            /** 停掉一个工程：优先杀记录里的 PID 树，否则按端口找 PID。 */
            const stop = async (kind: "game" | "editor", dir: string): Promise<{ ok: boolean; error?: string }> => {
                const target = resolveTarget(kind, dir);
                if ("error" in target) return { ok: false, error: target.error };

                const key = `${kind}:${target.dirName}`;
                const records = prune(loadRecords());
                const record = records[key];
                if (record) {
                    await killTree(record.pid);
                    delete records[key];
                    saveRecords(records);
                    return { ok: true };
                }

                const pid = await findPidByPort(target.port);
                if (pid !== null) await killTree(pid);
                return { ok: true };
            };

            // ---- 清单 + 运行状态 ----
            if (req.method === "GET" && url.pathname === "/api/launcher/state") {
                const records = prune(loadRecords());
                const gamesRaw = scanGames(repoRoot);
                const editorsRaw = scanEditors(repoRoot);

                const games: ProgramEntry[] = await Promise.all(
                    gamesRaw.map(async (game) => {
                        const running = await probePort(game.port);
                        const record = records[`game:${game.path}`];
                        return { ...game, running, starting: Boolean(record) && !running };
                    })
                );

                const editors: EditorEntry[] = await Promise.all(
                    editorsRaw.map(async (editor) => {
                        const running = editor.port ? await probePort(editor.port) : false;
                        const record = records[`editor:${editor.name}`];
                        return { ...editor, running, starting: Boolean(record) && !running };
                    })
                );

                // 已落地但没在 manifest 登记的工程（例如刚由模板商城装出来的）
                const known = new Set(gamesRaw.map((game) => game.path));
                let unregistered: string[] = [];
                try {
                    unregistered = readdirSync(path.join(repoRoot, "GamePrograms"), { withFileTypes: true })
                        .filter((entry) => entry.isDirectory())
                        .map((entry) => entry.name)
                        .filter((dir) => !known.has(dir) && existsSync(path.join(repoRoot, "GamePrograms", dir, "package.json")))
                        .sort();
                } catch {
                    unregistered = [];
                }

                json(200, { repo: repoRoot, games, editors, unregistered });
                return;
            }

            if (req.method === "POST" && (url.pathname === "/api/launcher/start" || url.pathname === "/api/launcher/stop")) {
                const body = await readBody(req);
                const kind = body.kind === "editor" ? "editor" : "game";
                const dir = typeof body.dir === "string" ? body.dir : "";
                if (!dir) {
                    json(400, { ok: false, error: "缺少 dir" });
                    return;
                }
                const result = url.pathname.endsWith("/start") ? await start(kind, dir) : await stop(kind, dir);
                json(result.ok ? 200 : 400, result);
                return;
            }

            if (req.method === "POST" && url.pathname === "/api/launcher/stopAll") {
                const records = prune(loadRecords());
                for (const record of Object.values(records)) await killTree(record.pid);
                saveRecords({});
                json(200, { ok: true, stopped: Object.keys(records).length });
                return;
            }


            // 模板预览图：本地 file 路径 / 远程 URL 统一由中间件转成图片流
            if (req.method === "GET" && url.pathname === "/api/launcher/template-preview") {
                const id = url.searchParams.get("id") ?? "";
                const payload = await loadTemplates(repoRoot);
                const template = payload.templates.find((item) => item.id === id);
                if (!template?.preview) {
                    res.statusCode = 404;
                    res.end();
                    return;
                }
                try {
                    const bytes = await readTemplateBytes(template.preview, 10 * 1024 * 1024);
                    const mime = /\.jpe?g$/i.test(template.preview) ? "image/jpeg" : /\.webp$/i.test(template.preview) ? "image/webp" : "image/png";
                    res.statusCode = 200;
                    res.setHeader("content-type", mime);
                    res.setHeader("cache-control", "max-age=300");
                    res.end(Buffer.from(bytes));
                } catch {
                    res.statusCode = 404;
                    res.end();
                }
                return;
            }

            // ---- 模板商城：索引（远程 → 本地 → 缓存）+ 安装 ----
            if (req.method === "GET" && url.pathname === "/api/launcher/templates") {
                const payload = await loadTemplates(repoRoot);
                json(200, { ...payload, suggestedPort: await pickFreePort(repoRoot) });
                return;
            }

            if (req.method === "POST" && url.pathname === "/api/launcher/templates/install") {
                const body = await readBody(req);
                const id = typeof body.id === "string" ? body.id : "";
                const name = typeof body.name === "string" ? body.name.trim() : id;
                const port = Number.isFinite(body.port) && body.port !== null ? Number(body.port) : null;
                const payload = await loadTemplates(repoRoot);
                let result: InstallResult;
                try {
                    result = await installTemplate(repoRoot, payload, id, name, port);
                } catch (error) {
                    result = { ok: false, error: error instanceof Error ? error.message : String(error) };
                }
                json(result.ok ? 200 : 400, result);
                return;
            }

            json(404, { error: "找不到该接口" });
        })();
    };

    return {
        name: "studiolauncher-api",
        configureServer(server) {
            server.middlewares.use(handler);
        },
        configurePreviewServer(server) {
            server.middlewares.use(handler);
        },
    };
}

/** 读 JSON 请求体（小请求，超过 64 KB 截断）。 */
function readBody(req: any): Promise<any> {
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
