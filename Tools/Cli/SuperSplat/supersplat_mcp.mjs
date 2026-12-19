#!/usr/bin/env node
/**
 * Tools/Cli/SuperSplat/supersplat_mcp.mjs —— SuperSplat Editor 的 stdio MCP 桥接服务器。
 *
 * 定位：SuperSplat（PlayCanvas 开源 3D Gaussian Splat 编辑器）自身通过浏览器原生 WebMCP API
 *       暴露 32 个编辑工具（无独立 server / 监听端口 / MCP bridge）。本脚本在仓库侧补上
 *       「stdio MCP ↔ 浏览器 WebMCP」桥：
 *         1. 用内置 http 服务器托管本地构建好的 SuperSplat dist/；
 *         2. 启动一个带 WebMCP 实验特性的隔离 Chrome（独立临时 profile）；
 *         3. 通过 CDP（Chrome DevTools Protocol）调用页面里的 document.modelContext.getTools()/executeTool()；
 *         4. 把 32 个 WebMCP 工具原样暴露为 MCP 工具，并额外提供两个仓库内便利工具：
 *            - `import_local_file`：本地高斯文件 → 本地临时只读 URL → 调用 WebMCP `import_url`
 *            - `export_scene_to`：指定目标目录导出（先用 CDP 把下载目录切到 outDir，再调 `export_scene`）
 *
 * 依赖：仅 Node ≥ 22（内置 fetch / WebSocket / http / crypto）与本地已构建的 SuperSplat，
 *       无需 npm 依赖、不访问外网。环境变量：
 *   SUPERSPLAT_APP_DIR       SuperSplat 源码目录（默认 `~/tools/supersplat`，需存在 dist/index.html）
 *   SUPERSPLAT_DOWNLOAD_DIR  默认导出下载目录（默认 `~/Downloads/SuperSplat`）
 *   CHROME_PATH              Chrome 可执行文件（缺省自动探测本机安装）
 *   SUPERSPLAT_HEADLESS=1    设为 1 时使用 `--headless=new`（WebGPU/WebMCP 兼容性视版本而定）
 *
 * 副作用：运行期间常驻一个 Chrome 进程与一个本地静态 HTTP 服务器（仅监听 127.0.0.1 随机端口），
 *         退出/断开时自动关闭并清理临时 profile；`export_scene_to` 会把导出文件写入指定 outDir；
 *         WebMCP 编辑会修改隔离浏览器里的编辑器会话（与手工打开的浏览器互相独立）。
 *
 * 协议：stdin 读换行分隔的 JSON-RPC 2.0 请求，stdout 写响应，日志只写 stderr；
 *       支持 initialize / notifications/initialized / ping / tools/list / tools/call。
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

/** Node 进程当前工作目录之外的默认路径常量。 */
const HOME = os.homedir();
const APP_DIR = path.resolve(process.env.SUPERSPLAT_APP_DIR || path.join(HOME, "tools", "supersplat"));
const DIST_DIR = path.join(APP_DIR, "dist");
const DEFAULT_DOWNLOAD_DIR = path.resolve(
    process.env.SUPERSPLAT_DOWNLOAD_DIR || path.join(HOME, "Downloads", "SuperSplat"),
);
const CHROME_PATH = process.env.CHROME_PATH || findChromePath();
const HEADLESS = process.env.SUPERSPLAT_HEADLESS === "1";

const SERVER_INFO = { name: "supersplat", version: "0.1.0" };
const WEB_TOOL_TIMEOUT_MS = 120000;
const DOWNLOAD_TIMEOUT_MS = 120000;

/** 文件扩展名 → Content-Type；本地静态服务器与临时导入路由共用。 */
const MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".wasm": "application/wasm",
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
};

/** 扩展名未知时回退到二进制流。 */
function mimeFor(filePath) {
    return MIME_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

/** 休眠指定毫秒（轮询 Chrome 启动 / 下载完成 / 页面就绪时使用）。 */
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 自动探测本机 Chrome：优先环境变量 CHROME_PATH，其次平台常见安装路径。 */
function findChromePath() {
    if (process.platform === "win32") {
        const candidates = [
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
            path.join(process.env.LOCALAPPDATA ?? "", "Google", "Chrome", "Application", "chrome.exe"),
        ];
        const found = candidates.find((candidate) => existsSync(candidate));
        if (found) return found;
        return "chrome.exe";
    }
    if (process.platform === "darwin") return "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    return "google-chrome";
}

/** 自定义工具清单：WebMCP 之外的本地文件导入 / 指定目录导出便利工具。 */
const CUSTOM_TOOLS = [
    {
        name: "import_local_file",
        description:
            "把本地高斯泼溅文件（.ply / .spz / .sog / .splat / .ksplat / .compressed.ply / .csv 等）导入当前 SuperSplat 编辑器，等价于内置 import_url 但直接接受本地路径。文件由桥接服务器在本机 127.0.0.1 上临时只读提供，不上传外网；导入完成即撤销临时路由。",
        inputSchema: {
            type: "object",
            properties: {
                path: { type: "string", description: "本地文件路径（建议绝对路径，如 GamePrograms/<工程>/assets/splats/scene.ply）" },
                filename: { type: "string", description: "可选：传给 import_url 的文件名（默认取本地文件 basename）" },
                lod: { type: "integer", description: "可选：多 LOD 源的 LOD 索引；缺省由加载器选推荐 LOD", minimum: 0, maximum: 255 },
            },
            required: ["path"],
            additionalProperties: false,
        },
    },
    {
        name: "export_scene_to",
        description:
            "把当前 SuperSplat 编辑器场景导出到指定的本地目录 outDir（先通过 CDP 把 Chrome 下载目录切到 outDir，再调用内置 export_scene）。支持 ply / compressed-ply / splat / sog / spz / viewer-html / viewer-zip；等待下载完成后返回实际文件路径。导出作用域与参数同内置 export_scene。",
        inputSchema: {
            type: "object",
            properties: {
                format: {
                    type: "string",
                    enum: ["ply", "compressed-ply", "splat", "sog", "spz", "viewer-html", "viewer-zip"],
                    description: "输出格式",
                },
                filename: { type: "string", description: "下载文件名（必须带与 format 匹配的扩展名，不能含路径分隔符）" },
                scope: { type: "string", enum: ["selection", "layer", "visible_layers"], description: "导出范围" },
                layer: { type: "integer", description: "scope 为 selection / layer 时的会话图层 ID（来自 get_scene）", minimum: 0 },
                shBands: { type: "integer", description: "可选：输出 SH 阶数，0~4", minimum: 0, maximum: 4 },
                sogIterations: { type: "integer", description: "可选：SOG 压缩迭代次数（默认 10）", minimum: 1, maximum: 100 },
                spzVersion: { type: "integer", description: "可选：SPZ 版本 3 或 4（默认 4）", minimum: 3, maximum: 4 },
                outDir: {
                    type: "string",
                    description: "输出目录（必填，显式指向目标工程目录，如 GamePrograms/<工程>/assets/splats）",
                },
            },
            required: ["format", "filename", "scope", "outDir"],
            additionalProperties: false,
        },
    },
];

/** 运行时状态：HTTP 静态服务器、Chrome 子进程、CDP WebSocket 连接、临时 profile 目录。 */
let httpServer = null;
let chromeProc = null;
let cdpWs = null;
let tempDir = null;
let baseUrl = "";
let cdpNextId = 0;
const cdpPending = new Map();
/** 临时本地导入路由：token → 本地文件绝对路径（仅 import_local_file 调用期间存在）。 */
const localFiles = new Map();
/** 浏览器初始化 Promise：tools/list 与 tools/call 共用一个就绪状态。 */
let browserReady = null;
let shuttingDown = false;

/** 启动本地静态服务器：托管 SuperSplat dist/，并临时提供 /__local/<token>/<name> 源文件。 */
async function startStaticServer() {
    const server = http.createServer(async (req, res) => {
        try {
            const url = new URL(req.url ?? "/", "http://127.0.0.1");
            const pathname = decodeURIComponent(url.pathname);
            if (pathname.startsWith("/__local/")) {
                const token = pathname.slice("/__local/".length).split("/")[0];
                const filePath = localFiles.get(token);
                if (!filePath) {
                    res.writeHead(404, { "Content-Type": "text/plain" }).end("local file route not found");
                    return;
                }
                res.writeHead(200, { "Content-Type": mimeFor(filePath), "Access-Control-Allow-Origin": "*" });
                createReadStream(filePath).on("error", () => res.destroy()).pipe(res);
                return;
            }
            const relative = pathname === "/" ? "/index.html" : pathname;
            const filePath = path.resolve(DIST_DIR, `.${relative}`);
            if (!filePath.startsWith(`${DIST_DIR}${path.sep}`) && filePath !== DIST_DIR) {
                res.writeHead(403).end("forbidden");
                return;
            }
            const fileStat = await stat(filePath).catch(() => null);
            if (!fileStat || !fileStat.isFile()) {
                res.writeHead(404, { "Content-Type": "text/plain" }).end("not found");
                return;
            }
            res.writeHead(200, { "Content-Type": mimeFor(filePath), "Cache-Control": "no-store" });
            createReadStream(filePath).pipe(res);
        } catch (error) {
            res.writeHead(500, { "Content-Type": "text/plain" }).end(String(error?.message ?? error));
        }
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    return server;
}

/** 发送一条 CDP 命令并等待响应；未连接的 WebSocket 会直接报错。 */
function cdpSend(method, params = {}) {
    if (!cdpWs || cdpWs.readyState !== 1) return Promise.reject(new Error("CDP 尚未连接"));
    return new Promise((resolve, reject) => {
        const id = (cdpNextId += 1);
        cdpPending.set(id, { resolve, reject });
        cdpWs.send(JSON.stringify({ id, method, params }));
        setTimeout(() => {
            if (!cdpPending.has(id)) return;
            cdpPending.delete(id);
            reject(new Error(`CDP 命令超时：${method}`));
        }, WEB_TOOL_TIMEOUT_MS);
    });
}

/** 在页面上下文执行 JS 表达式并返回值（awaitPromise=true，支持 Promise）。 */
async function cdpEvaluate(expression) {
    const result = await cdpSend("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
        timeout: WEB_TOOL_TIMEOUT_MS,
    });
    if (result.exceptionDetails) {
        const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "页面执行失败";
        throw new Error(String(detail));
    }
    return result.result?.value;
}

/** 启动隔离 Chrome 并导航到本地 SuperSplat，等待 window.editor 与 WebMCP 就绪。 */
async function startBrowser() {
    if (!existsSync(path.join(DIST_DIR, "index.html"))) {
        throw new Error(
            `未找到 SuperSplat 构建产物：${path.join(DIST_DIR, "index.html")}。请先安装并构建：` +
                `git clone --depth 1 --branch v3.10.2 https://github.com/playcanvas/supersplat.git "${APP_DIR}" && cd "${APP_DIR}" && npm install && npm run build`,
        );
    }
    await mkdir(DEFAULT_DOWNLOAD_DIR, { recursive: true });
    httpServer = await startStaticServer();
    const address = httpServer.address();
    baseUrl = `http://127.0.0.1:${address.port}/`;

    tempDir = await mkdtemp(path.join(os.tmpdir(), "qgs-supersplat-"));
    const profileDir = path.join(tempDir, "profile");
    const chromeArgs = [
        `--user-data-dir=${profileDir}`,
        "--remote-debugging-port=0",
        "--enable-blink-features=WebMCP,WebMCPTesting",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-sync",
        "--disable-extensions",
        "--disable-background-networking",
        "--window-size=1280,800",
        ...(HEADLESS ? ["--headless=new"] : []),
        "about:blank",
    ];
    let chromeLog = "";
    let spawnError = "";
    chromeProc = spawn(CHROME_PATH, chromeArgs, { stdio: ["ignore", "ignore", "pipe"] });
    chromeProc.stderr.on("data", (chunk) => {
        chromeLog = `${chromeLog}${chunk}`.slice(-4000);
    });
    chromeProc.on("error", (error) => {
        spawnError = error.message;
    });

    const portFile = path.join(profileDir, "DevToolsActivePort");
    let port = "";
    for (let i = 0; i < 300; i += 1) {
        try {
            port = readFileSync(portFile, "utf8").split("\n")[0].trim();
            if (port) break;
        } catch {
            // Chrome 还没写好 DevToolsActivePort，继续等
        }
        await sleep(100);
    }
    if (!port) {
        throw new Error(`Chrome 未启动（路径：${CHROME_PATH}）：${spawnError || chromeLog.slice(-800) || "超时"}`);
    }

    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find((target) => target.type === "page") ?? targets[0];
    if (!page?.webSocketDebuggerUrl) throw new Error("找不到可调试的 Chrome 页面");
    cdpWs = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        cdpWs.onopen = resolve;
        cdpWs.onerror = () => reject(new Error("CDP WebSocket 连接失败"));
    });
    cdpWs.onmessage = ({ data }) => {
        const message = JSON.parse(String(data));
        if (!message.id) return;
        const task = cdpPending.get(message.id);
        if (!task) return;
        cdpPending.delete(message.id);
        if (message.error) task.reject(new Error(message.error.message ?? JSON.stringify(message.error)));
        else task.resolve(message.result);
    };

    await cdpSend("Runtime.enable");
    await cdpSend("Page.enable");
    await cdpSend("Browser.setDownloadBehavior", {
        behavior: "allow",
        downloadPath: DEFAULT_DOWNLOAD_DIR,
        eventsEnabled: false,
    });
    await cdpSend("Emulation.setFocusEmulationEnabled", { enabled: true });
    await cdpSend("Page.navigate", { url: baseUrl });

    const deadline = Date.now() + 45000;
    let ready = false;
    while (Date.now() < deadline) {
        ready = await cdpEvaluate("Boolean(window.editor)").catch(() => false);
        if (ready) break;
        await sleep(150);
    }
    if (!ready) throw new Error("SuperSplat 编辑器未在 45 秒内初始化（检查 dist 构建与 Chrome WebGPU 支持）");

    const hasProvider = await cdpEvaluate("Boolean((document.modelContext ?? navigator.modelContext)?.getTools)");
    if (!hasProvider) {
        throw new Error(
            "当前 Chrome 未暴露 WebMCP API。请确认浏览器支持 WebMCP 实验特性，且以 --enable-blink-features=WebMCP,WebMCPTesting 启动。",
        );
    }
    console.error(`[supersplat-mcp] 已启动：${baseUrl}（Chrome：${CHROME_PATH}）`);
}

/** 确保浏览器只启动一次；失败后记录日志并向上抛出，供 tools/list / tools/call 返回协议错误。 */
async function ensureReady() {
    if (!browserReady) {
        browserReady = startBrowser().catch(async (error) => {
            console.error(`[supersplat-mcp] 启动失败：${error.message}`);
            await cleanup();
            throw error;
        });
    }
    return browserReady;
}

/** 读取页面里注册的 WebMCP 工具（名称 / 标题 / 说明 / JSON Schema），转换为可 JSON 序列化数组。 */
async function getWebTools() {
    await ensureReady();
    const raw = await cdpEvaluate(`(async () => {
        const provider = document.modelContext ?? navigator.modelContext;
        const tools = await provider.getTools();
        return JSON.stringify(tools.map((tool) => ({
            name: tool.name,
            title: tool.title ?? tool.name,
            description: tool.description ?? tool.title ?? tool.name,
            inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
            annotations: tool.annotations
        })));
    })()`);
    return JSON.parse(raw);
}

/** 在页面里通过 WebMCP executeTool 执行指定工具，返回原始 JSON 字符串。 */
async function callWebTool(name, args = {}) {
    await ensureReady();
    const nameLiteral = JSON.stringify(name);
    const argsLiteral = JSON.stringify(JSON.stringify(args ?? {}));
    const expression = `(async () => {
        const provider = document.modelContext ?? navigator.modelContext;
        const name = ${nameLiteral};
        const tools = await provider.getTools();
        const tool = tools.find((item) => item.name === name);
        if (!tool) {
            return JSON.stringify({ ok: false, error: { code: "unknown_tool", message: "WebMCP 工具不存在：" + name } });
        }
        try {
            const raw = await provider.executeTool(tool, JSON.parse(${argsLiteral}));
            return typeof raw === "string" ? raw : JSON.stringify(raw);
        } catch (error) {
            return JSON.stringify({ ok: false, error: { code: "bridge_error", message: error?.message ?? String(error) } });
        }
    })()`;
    const raw = await cdpEvaluate(expression);
    return typeof raw === "string" ? raw : JSON.stringify(raw);
}

/** 解析 WebMCP 返回的 JSON 字符串；非 JSON 时原样返回字符串。 */
function parseWebRaw(rawText) {
    try {
        return JSON.parse(rawText);
    } catch {
        return rawText;
    }
}

/**
 * 把 WebMCP 结果转换为 MCP tools/call 的 content 数组。
 * `render_view` 返回的 `{ image: { data, mimeType } }` 拆成 MCP image 内容块，
 * 文本部分省略超长 base64，避免模型上下文被图片编码淹没。
 */
function formatWebResult(rawText) {
    const parsed = parseWebRaw(rawText);
    if (parsed && typeof parsed === "object" && parsed.ok !== false && typeof parsed.image?.data === "string") {
        const summary = {
            ...parsed,
            image: {
                ...parsed.image,
                data: `<base64 已作为 MCP image 内容块返回，长度 ${parsed.image.data.length}>`,
            },
        };
        return {
            content: [
                {
                    type: "image",
                    data: parsed.image.data,
                    mimeType: parsed.image.mimeType ?? "image/jpeg",
                },
                { type: "text", text: JSON.stringify(summary, null, 2) },
            ],
        };
    }
    if (parsed && typeof parsed === "object") {
        const text = JSON.stringify(parsed, null, 2);
        return parsed.ok === false
            ? { content: [{ type: "text", text }], isError: true }
            : { content: [{ type: "text", text }] };
    }
    return { content: [{ type: "text", text: String(rawText) }] };
}

/** 读取目录快照（文件名 → 大小与 mtime），用于判断导出下载新增 / 覆盖了哪个文件。 */
async function snapshotDir(dir) {
    const snapshot = new Map();
    for (const name of await readdir(dir).catch(() => [])) {
        try {
            const info = await stat(path.join(dir, name));
            if (info.isFile()) snapshot.set(name, { size: info.size, mtimeMs: info.mtimeMs });
        } catch {
            // 文件可能在扫描间隙被浏览器改名，忽略
        }
    }
    return snapshot;
}

/** 等待浏览器把导出文件下载到 outDir 并返回最终路径；忽略 .crdownload 中间文件。 */
async function waitForDownload(outDir, before) {
    const deadline = Date.now() + DOWNLOAD_TIMEOUT_MS;
    let candidate = null;
    let stableRounds = 0;
    while (Date.now() < deadline) {
        const names = await readdir(outDir).catch(() => []);
        for (const name of names) {
            if (name.endsWith(".crdownload") || name.endsWith(".tmp")) continue;
            let info;
            try {
                info = await stat(path.join(outDir, name));
            } catch {
                continue;
            }
            const previous = before.get(name);
            const changed =
                !previous || previous.size !== info.size || Math.abs(previous.mtimeMs - info.mtimeMs) > 1;
            if (!info.isFile() || info.size <= 0 || !changed) continue;
            if (candidate && candidate.name === name && candidate.size === info.size) {
                stableRounds += 1;
            } else {
                candidate = { name, size: info.size };
                stableRounds = 1;
            }
            if (stableRounds >= 2) return path.join(outDir, name);
        }
        await sleep(250);
    }
    throw new Error(`等待导出文件下载超时（${DOWNLOAD_TIMEOUT_MS / 1000} 秒，目录：${outDir}）`);
}

/**
 * 自定义工具：本地文件导入。把本地文件登记为临时只读路由 token，再调用 WebMCP `import_url`。
 * @param {{path?: string, filename?: string, lod?: number}} args
 */
async function callImportLocalFile(args = {}) {
    if (!args.path) throw new Error("缺少必填参数 path（本地高斯文件路径）");
    const resolved = path.resolve(args.path);
    let info;
    try {
        info = await stat(resolved);
    } catch {
        throw new Error(`本地文件不存在：${resolved}`);
    }
    if (!info.isFile()) throw new Error(`不是文件：${resolved}`);
    await ensureReady();

    const token = randomUUID().replace(/-/g, "").slice(0, 12);
    localFiles.set(token, resolved);
    const filename = args.filename || path.basename(resolved);
    const url = `${baseUrl}__local/${token}/${encodeURIComponent(filename)}`;
    const importArgs = { url };
    if (args.filename) importArgs.filename = args.filename;
    if (args.lod !== undefined) importArgs.lod = args.lod;
    try {
        const raw = await callWebTool("import_url", importArgs);
        return formatWebResult(raw);
    } finally {
        localFiles.delete(token);
    }
}

/**
 * 自定义工具：指定目录导出。切换 CDP 下载目录到 outDir → 调 WebMCP `export_scene` → 等待文件落盘 → 恢复默认下载目录。
 * @param {object} args 含 export_scene 全部参数 + 必填 outDir
 */
async function callExportSceneTo(args = {}) {
    if (!args.outDir) throw new Error("缺少必填参数 outDir（导出目标目录）");
    const outDir = path.resolve(args.outDir);
    await mkdir(outDir, { recursive: true });
    await ensureReady();

    const exportArgs = {};
    for (const key of ["format", "filename", "scope", "layer", "shBands", "sogIterations", "spzVersion"]) {
        if (args[key] !== undefined) exportArgs[key] = args[key];
    }
    const before = await snapshotDir(outDir);
    try {
        await cdpSend("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: outDir, eventsEnabled: false });
        const raw = await callWebTool("export_scene", exportArgs);
        const parsed = parseWebRaw(raw);
        if (parsed && typeof parsed === "object" && parsed.ok === false) return formatWebResult(raw);
        if (typeof parsed !== "object" || parsed === null) return formatWebResult(raw);
        const savedPath = await waitForDownload(outDir, before);
        return {
            content: [{ type: "text", text: JSON.stringify({ ...parsed, downloadPath: savedPath }, null, 2) }],
        };
    } finally {
        await cdpSend("Browser.setDownloadBehavior", {
            behavior: "allow",
            downloadPath: DEFAULT_DOWNLOAD_DIR,
            eventsEnabled: false,
        }).catch(() => {});
    }
}

/** 执行 MCP tools/call：先分派两个自定义工具，其余交给页面 WebMCP。 */
async function callTool(name, args = {}) {
    switch (name) {
        case "import_local_file":
            return callImportLocalFile(args);
        case "export_scene_to":
            return callExportSceneTo(args);
        default:
            return formatWebResult(await callWebTool(name, args));
    }
}

/** 写出一条 JSON-RPC 响应 / 请求（换行分隔）。 */
function writeMessage(message) {
    process.stdout.write(`${JSON.stringify(message)}\n`);
}

/** 写 JSON-RPC 成功结果；通知（无 id）不响应。 */
function writeResult(id, result) {
    if (id === undefined) return;
    writeMessage({ jsonrpc: "2.0", id, result });
}

/** 写 JSON-RPC 协议级错误。 */
function writeError(id, code, message) {
    if (id === undefined) return;
    writeMessage({ jsonrpc: "2.0", id, error: { code, message } });
}

/** 处理单条 MCP JSON-RPC 请求。 */
async function handleMessage(message) {
    const { id, method, params = {} } = message;
    try {
        switch (method) {
            case "initialize":
                writeResult(id, {
                    protocolVersion: params.protocolVersion ?? "2024-11-05",
                    capabilities: { tools: {} },
                    serverInfo: SERVER_INFO,
                });
                return;
            case "notifications/initialized":
                return;
            case "ping":
                writeResult(id, {});
                return;
            case "tools/list": {
                const webTools = await getWebTools();
                const tools = [...CUSTOM_TOOLS, ...webTools].map((tool) => ({
                    name: tool.name,
                    description: tool.description,
                    inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
                    ...(tool.annotations ? { annotations: tool.annotations } : {}),
                }));
                writeResult(id, { tools });
                return;
            }
            case "tools/call": {
                const name = params.name;
                try {
                    const result = await callTool(name, params.arguments ?? {});
                    writeResult(id, result);
                } catch (error) {
                    writeResult(id, {
                        content: [{ type: "text", text: `错误：${error.message}` }],
                        isError: true,
                    });
                }
                return;
            }
            default:
                writeError(id, -32601, `未实现的方法：${method}`);
        }
    } catch (error) {
        writeError(id, -32603, `SuperSplat MCP 桥接错误：${error.message}`);
    }
}

/** 关闭 Chrome、CDP 连接、HTTP 服务器并删除临时 profile 目录。 */
async function cleanup() {
    try {
        if (cdpWs && cdpWs.readyState === 1) {
            await Promise.race([cdpSend("Browser.close"), sleep(1200)]).catch(() => {});
        }
    } catch {
        // 忽略关闭阶段错误
    }
    try {
        cdpWs?.close();
    } catch {
        // 忽略
    }
    cdpWs = null;
    try {
        chromeProc?.kill();
    } catch {
        // 忽略
    }
    chromeProc = null;
    if (httpServer) {
        await new Promise((resolve) => httpServer.close(resolve));
        httpServer = null;
    }
    if (tempDir) {
        await rm(tempDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }).catch(() => {});
        tempDir = null;
    }
    cdpPending.clear();
}

/** 优雅退出：清理完成后结束进程；多个退出信号只执行一次。 */
async function shutdown(code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    await cleanup();
    process.exit(code);
}

/** 启动 stdio 监听：逐行解析 JSON-RPC；解析失败返回 -32700。 */
function start() {
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on("line", (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let message;
        try {
            message = JSON.parse(trimmed);
        } catch (error) {
            writeError(null, -32700, `JSON 解析失败：${error.message}`);
            return;
        }
        void handleMessage(message);
    });
    rl.on("close", () => {
        void shutdown(0);
    });
    process.on("SIGINT", () => void shutdown(0));
    process.on("SIGTERM", () => void shutdown(0));
    // 启动日志在 ensureReady 里输出；这里不阻塞等待浏览器，便于先完成 initialize 握手。
}

start();
