/**
 * Tools/Apps/QuickStudioHub/server/index.js
 *
 * 定位：QuickStudioHub 的本地只读服务。QuickStudioHub 是「仓库装配工作台」，只回答
 *       "现在仓库里装了什么、注册表与实际目录有没有漂移、索引文档是否过期"，
 *       不负责编辑任何工具的内容数据，也不写入 manifest.json。
 *
 * 输入：
 *   --repo <path>   仓库根目录。也可用环境变量 GSHUB_REPO 传入（start-dev.cmd 用 %~dp0
 *                   拼出后走这条路径，因为 npm 会曲解自定义 --flag）。工具不接受跨目录数层数的
 *                   相对路径，仓库根必须由调用方显式给出。
 *   --port <number> 可选。监听端口，默认 4319（AssetStudio 占用 4318、ConfigStudio 占用 4317，避开）。
 *
 * 输出：绑定 127.0.0.1 的 HTTP JSON 接口
 *   GET  /api/overview  槽位总览 + 索引文档校验结果
 *   GET  /api/rules     读两份 rules.json（仓库级 + GamePrograms 槽位级）
 *   POST /api/rules     写回其中一份的 rules 数组（唯一允许修改文档内容的接口，带校验）
 *   POST /api/check     执行 node Tools/gf.mjs docs --check（只读校验）
 *   POST /api/docs      执行 node Tools/gf.mjs docs（唯一会改 Tools/README.md 的动作，且改动由 gf.mjs 完成）
 *   POST /api/open      { path } 在系统文件管理器中打开仓库内目录
 *
 * 副作用：/api/docs 间接改写 Tools/README.md 的索引区段；/api/rules 改写两份 rules.json 的 rules 数组。
 *         两者都不会触碰 manifest.json（规则 R-006：注册表只能手工编辑）。服务只监听回环地址。
 */

import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir, access, writeFile } from "node:fs/promises";
import path from "node:path";

/** Tools/ 下按形态划分的一级目录；扫描"目录存在但未登记"时按这些目录找。 */
const FORM_DIRS = ["Apps", "Editor", "Cli", "Shared"];

/** 索引文档校验/派生所调用的脚本，始终用仓库内的那一份作为唯一实现（规则 R-006）。 */
const GF_SCRIPT_RELATIVE = path.join("Tools", "gf.mjs");

/**
 * 允许通过界面编辑的规则文件白名单（相对仓库根）。
 * 只允许改文件里的 rules 数组，其余顶层字段（note / levels / parent / developerOnly）只读。
 */
const EDITABLE_RULE_FILES = ["rules.json", "GamePrograms/rules.json"];

/** 取命令行参数的值，例如 argValue("--repo")。 */
function argValue(flag) {
    const at = process.argv.indexOf(flag);
    return at >= 0 ? process.argv[at + 1] : undefined;
}

// 仓库根：优先 --repo 参数，其次 GSHUB_REPO 环境变量（npm 会把自定义 --flag 当成自己的配置项，
// 所以 start-dev.cmd 用环境变量传）。两者都没有时直接报错，不猜目录层级。
const repoArg = argValue("--repo") ?? process.env.GSHUB_REPO;
if (!repoArg) {
    console.error("用法：node server/index.js --repo <仓库根> [--port 4319]（或设置 GSHUB_REPO）");
    process.exit(1);
}
const REPO = path.resolve(repoArg);
const PORT = Number(argValue("--port") ?? 4319);

/** 扫描目录树时跳过的目录名：第三方依赖与构/build 产物，避免扫穿整个 node_modules。 */
const SKIP_DIR_NAMES = new Set(["node_modules", ".git", "target", "dist", "bin", "obj", "Library", "Temp"]);

/**
 * 递归列出目录下所有子目录（相对路径，用 / 分隔），限定最大深度。
 * 用于 Packages 的嵌套匹配：副本可能不是顶层目录，而是装在另一个副本里面。
 */
async function listDirectoriesDeep(dir, maxDepth = 4) {
    const found = [];

    async function walk(absoluteDir, relativePrefix, depth) {
        if (depth > maxDepth) return;
        let entries;
        try {
            entries = await readdir(absoluteDir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (!entry.isDirectory() || SKIP_DIR_NAMES.has(entry.name)) continue;
            const relative = relativePrefix ? `${relativePrefix}/${entry.name}` : entry.name;
            found.push(relative);
            await walk(path.join(absoluteDir, entry.name), relative, depth + 1);
        }
    }

    await walk(dir, "", 1);
    return found.sort((a, b) => a.localeCompare(b));
}

/** 判断路径是否存在。 */
async function exists(target) {
    try {
        await access(target);
        return true;
    } catch {
        return false;
    }
}

/** 列出某目录下的直接子目录名（按名称排序）；目录不存在时返回空数组，便于扫描槽位。 */
async function listDirectories(dir) {
    try {
        const entries = await readdir(dir, { withFileTypes: true });
        return entries
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort((a, b) => a.localeCompare(b));
    } catch {
        return [];
    }
}

/** 读取并解析 JSON 文件；格式错误时抛出带文件名的错误，避免静默失败。 */
async function readJson(relativePath) {
    const full = path.join(REPO, relativePath);
    const text = await readFile(full, "utf8");
    try {
        return JSON.parse(text);
    } catch (error) {
        throw new Error(`${relativePath} 不是合法 JSON：${error.message}`);
    }
}

/** 执行 node Tools/gf.mjs 的某个子命令，返回退出码与合并输出（供界面直接展示）。 */
function runGf(flags) {
    return new Promise((resolve) => {
        execFile(
            "node",
            [path.join(REPO, GF_SCRIPT_RELATIVE), ...flags],
            { cwd: REPO, windowsHide: true },
            (error, stdout, stderr) => {
                // gf.mjs 用退出码表意，非 0 是正常结果（索引过期），因此只看 error.code。
                resolve({
                    ok: !error,
                    exitCode: error?.code ?? 0,
                    output: `${stdout}${stderr}`.trim(),
                });
            }
        );
    });
}

/** 收集 Tools 槽：manifest 条目 + 目录实况 + 双向漂移（登记未落地 / 落地未登记）。 */
async function collectTools() {
    const manifest = await readJson(path.join("Tools", "manifest.json"));
    const entries = [];

    for (const [name, meta] of Object.entries(manifest.tools ?? {})) {
        const dir = path.join(REPO, "Tools", meta.path);
        const dirExists = await exists(dir);
        const hasStartScript = dirExists && (await exists(path.join(dir, "start-dev.cmd")));
        entries.push({
            name,
            path: `Tools/${meta.path}`,
            form: String(meta.path).split("/")[0],
            purpose: meta.purpose ?? "",
            scope: meta.scope ?? "",
            start: meta.start ?? "",
            status: meta.status ?? "",
            dirExists,
            hasStartScript,
            // 界面上的可复制启动命令，与 Tools/README.md 索引表的写法保持一致。
            startLine: `cd ${`Tools/${meta.path}`} && ${meta.start}`,
        });
    }
    entries.sort((a, b) => a.path.localeCompare(b.path));

    const registeredDirs = new Set(entries.map((entry) => entry.path));
    const unregistered = [];
    for (const formDir of FORM_DIRS) {
        for (const name of await listDirectories(path.join(REPO, "Tools", formDir))) {
            const dirPath = `Tools/${formDir}/${name}`;
            if (!registeredDirs.has(dirPath)) unregistered.push(dirPath);
        }
    }

    return {
        entries,
        unregistered,
        missing: entries.filter((entry) => !entry.dirExists).map((entry) => entry.path),
    };
}

/**
 * 收集 Packages 槽：manifest 登记的来源 URL 与目录实况。
 *
 * 匹配规则（嵌套允许）：先找顶层的 `Packages/<名>`，找不到再在整棵目录树里找同名目录；
 * 因为副本可能是嵌套的（例：`Packages/SkillPlayground/SkillFlow`），只比顶层会把它们误报为缺失。
 */
async function collectPackages() {
    const manifest = await readJson(path.join("Packages", "manifest.json"));
    const deepDirs = await listDirectoriesDeep(path.join(REPO, "Packages"));
    const entries = [];

    for (const [name, meta] of Object.entries(manifest.packages ?? {})) {
        // 顶层同名优先，其次任意深度的同名目录。
        const hit = deepDirs.find((dir) => dir === name) ?? deepDirs.find((dir) => dir.endsWith(`/${name}`));
        // 兼容两种格式：旧版是 name → url 字符串，新版是带 purpose/use/form 的对象。
        const detail = typeof meta === "string" ? { url: meta } : (meta ?? {});
        entries.push({
            name,
            url: detail.url ?? "",
            /** 一行用途摘要，选型时直接读它，不必进目录翻 README。 */
            purpose: detail.purpose ?? "",
            use: detail.use ?? "",
            form: detail.form ?? "",
            /** 期望位置，始终是顶层的 Packages/<名>。 */
            path: `Packages/${name}`,
            /** 实际命中的相对路径（嵌套时为多层），未命中为空字符串。 */
            actualPath: hit ? `Packages/${hit}` : "",
            dirExists: Boolean(hit),
            nested: hit ? hit.includes("/") : false,
        });
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    const registered = new Set(entries.map((entry) => entry.name));
    const unregistered = (await listDirectories(path.join(REPO, "Packages")))
        .filter((name) => !registered.has(name))
        .map((name) => `Packages/${name}`);

    return {
        entries,
        unregistered,
        missing: entries.filter((entry) => !entry.dirExists).map((entry) => entry.path),
    };
}

/**
 * 收集 GamePrograms 槽：本槽位没有注册表（"下有什么就是什么"），只扫一级子目录。
 * rules.json 与 README.md 是槽位自身文件，不是游戏工程，扫描子目录时天然不会混进来。
 */
async function collectGamePrograms() {
    const names = await listDirectories(path.join(REPO, "GamePrograms"));
    return names.map((name) => ({ name, path: `GamePrograms/${name}` }));
}

/** 汇总一次完整总览：三个槽位 + 索引文档校验结果。 */
async function buildOverview() {
    const [tools, packages, gamePrograms, docsIndex] = await Promise.all([
        collectTools(),
        collectPackages(),
        collectGamePrograms(),
        runGf(["docs", "--check"]),
    ]);

    return {
        repo: REPO,
        generatedAt: new Date().toISOString(),
        tools,
        packages,
        gamePrograms,
        docsIndex,
    };
}

/** 读取白名单内的规则文件；缺失的跳过（例如尚未创建槽位规则时）。 */
async function collectRules() {
    const documents = [];
    for (const relative of EDITABLE_RULE_FILES) {
        if (!(await exists(path.join(REPO, relative)))) continue;
        documents.push({ path: relative, document: await readJson(relative) });
    }
    return { documents };
}

/**
 * 校验规则文档。
 * errors 会拦住保存；warnings 只提示（例如 doc 指向的文件不存在）。
 */
function validateRulesDocument(document) {
    const errors = [];
    const warnings = [];

    if (!Array.isArray(document.rules)) {
        return { errors: ["rules 必须是数组"], warnings };
    }

    const levels = Object.keys(document.levels ?? {});
    const seenIds = new Set();

    document.rules.forEach((rule, index) => {
        const label = rule.id?.trim() ? rule.id.trim() : `第 ${index + 1} 条`;

        if (!rule.id?.trim()) errors.push(`${label}：缺少 id`);
        else if (seenIds.has(rule.id.trim())) errors.push(`${label}：id 重复`);
        else seenIds.add(rule.id.trim());

        if (!levels.includes(rule.level)) errors.push(`${label}：level 必须是 ${levels.join(" / ")}`);
        if (!rule.title?.trim()) errors.push(`${label}：title 不能为空`);
        if (!rule.text?.trim()) errors.push(`${label}：text 不能为空`);

        const doc = rule.doc?.split("#")[0] ?? "";
        if (doc && !doc.startsWith("~") && !existsSync(path.join(REPO, doc))) {
            warnings.push(`${label}：doc 指向的文件不存在 → ${rule.doc}`);
        }
    });

    return { errors, warnings };
}

/**
 * 写回一份规则文件的 rules 数组。
 * 只替换 rules，保留原文件其余顶层字段；输出格式（2 空格缩进 + 结尾换行）与手工编辑保持一致。
 */
async function saveRules(relativePath, rules) {
    if (!EDITABLE_RULE_FILES.includes(relativePath)) {
        throw httpError(400, `不允许写这个文件：${relativePath}`);
    }

    const current = await readJson(relativePath);
    const next = { ...current, rules };
    const { errors, warnings } = validateRulesDocument(next);
    if (errors.length > 0) throw httpError(400, errors.join("；"));

    await writeFile(path.join(REPO, relativePath), `${JSON.stringify(next, null, 2)}\n`, "utf8");
    return { ok: true, saved: relativePath, warnings, document: next };
}

/** 把仓库内的相对路径解析成绝对路径；越出仓库根或不是目录时拒绝。 */
async function resolveRepoDirectory(relativePath) {
    const full = path.resolve(REPO, relativePath);
    const repoWithSep = REPO.endsWith(path.sep) ? REPO : `${REPO}${path.sep}`;
    if (full !== REPO && !full.startsWith(repoWithSep)) {
        throw new Error(`路径不在仓库内：${relativePath}`);
    }
    if (!(await exists(full))) {
        throw new Error(`目录不存在：${relativePath}`);
    }
    return full;
}

/** 在系统文件管理器中打开目录（仅用于本地 Web 版，跨平台取各自的默认命令）。 */
function openInFileManager(directory) {
    const [command, args] =
        process.platform === "win32"
            ? ["explorer", [directory]]
            : process.platform === "darwin"
              ? ["open", [directory]]
              : ["xdg-open", [directory]];
    execFile(command, args, { windowsHide: true }, () => {});
}

/** 读取请求体并解析 JSON；空体返回空对象。 */
function readBody(request) {
    return new Promise((resolve, reject) => {
        let raw = "";
        request.on("data", (chunk) => {
            raw += chunk;
        });
        request.on("end", () => {
            if (!raw) return resolve({});
            try {
                resolve(JSON.parse(raw));
            } catch (error) {
                reject(new Error(`请求体不是合法 JSON：${error.message}`));
            }
        });
        request.on("error", reject);
    });
}

/** 构造带 HTTP 状态码的错误，让统一错误处理能返回 400 而不是 500。 */
function httpError(statusCode, message) {
    return Object.assign(new Error(message), { statusCode });
}

/** 统一 JSON 响应。 */
function sendJson(response, statusCode, payload) {
    const body = JSON.stringify(payload);
    response.writeHead(statusCode, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
    });
    response.end(body);
}

const server = createServer(async (request, response) => {
    const url = new URL(request.url, `http://127.0.0.1:${PORT}`);
    try {
        if (request.method === "GET" && url.pathname === "/api/overview") {
            return sendJson(response, 200, await buildOverview());
        }

        if (request.method === "GET" && url.pathname === "/api/rules") {
            return sendJson(response, 200, await collectRules());
        }

        if (request.method === "POST" && url.pathname === "/api/rules") {
            const body = await readBody(request);
            return sendJson(response, 200, await saveRules(body.path, body.rules));
        }

        if (request.method === "POST" && url.pathname === "/api/check") {
            return sendJson(response, 200, await runGf(["docs", "--check"]));
        }

        if (request.method === "POST" && url.pathname === "/api/docs") {
            const result = await runGf(["docs"]);
            // 派生完成后立即回读校验结果，界面不必再发一次请求。
            return sendJson(response, 200, { ...result, docsIndex: await runGf(["docs", "--check"]) });
        }

        if (request.method === "POST" && url.pathname === "/api/open") {
            const body = await readBody(request);
            const directory = await resolveRepoDirectory(body.path);
            openInFileManager(directory);
            return sendJson(response, 200, { ok: true, opened: directory });
        }

        return sendJson(response, 404, { error: `未知接口：${request.method} ${url.pathname}` });
    } catch (error) {
        return sendJson(response, error.statusCode ?? 500, { error: error.message });
    }
});

server.listen(PORT, "127.0.0.1", () => {
    console.log(`QuickStudioHub 本地服务已启动：http://127.0.0.1:${PORT}`);
    console.log(`仓库根：${REPO}`);
});
