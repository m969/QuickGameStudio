#!/usr/bin/env node
/**
 * Tools/gf.mjs —— QuickGameStudio 槽位的「索引派生」脚本。
 *
 * 定位：框架自带的基础设施，**不是工具槽成员**（因此不登记在 manifest.json 里，也不出现在索引表中）。
 * 作用：把槽位的 manifest.json（唯一真相源）渲染成各自 README.md 里的索引表，
 *       消除"README 手写一行 + manifest 手动一条，两处必须同时更新"的双写漂移。
 *
 * 用法（在仓库根或任意目录执行均可，脚本按自身位置定位）：
 *   node Tools/gf.mjs docs            重新生成 Tools/README.md 的工具索引表（Tools/manifest.json）
 *   node Tools/gf.mjs docs --check    只校验索引表是否为最新，过期则退出码 1
 *   node Tools/gf.mjs programs        重新生成 GamePrograms/README.md 的工程索引表（GamePrograms/manifest.json）
 *   node Tools/gf.mjs programs --check 校验索引表 + 交叉校验每个工程的 port 与 vite.config.ts 一致
 *
 * 副作用：会原地改写对应的 README.md，只替换 `<!-- gf:index:begin -->` 与 `<!-- gf:index:end -->` 之间
 *         的内容，其余文字保持不变。
 *
 * 退出码：0 成功 / 表已最新；1 校验失败或使用错误。
 */

import { readFile, writeFile, access } from "node:fs/promises";
import path from "node:path";

/** 本脚本所在目录，即 `Tools/`；所有相对路径都以它为基准（与 manifest 的 `path` 字段约定一致）。 */
const TOOLS_DIR = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
/** 仓库根（Tools 的上一级）。 */
const REPO_ROOT = path.resolve(TOOLS_DIR, "..");

/** 工具注册表（唯一真相源）与它的索引文档。 */
const MANIFEST_PATH = path.join(TOOLS_DIR, "manifest.json");
const README_PATH = path.join(TOOLS_DIR, "README.md");

/** 游戏工程注册表与它的索引文档。 */
const GAMES_DIR = path.join(REPO_ROOT, "GamePrograms");
const GAMES_MANIFEST_PATH = path.join(GAMES_DIR, "manifest.json");
const GAMES_README_PATH = path.join(GAMES_DIR, "README.md");

/** 索引表区段的起止标记；脚本只替换这两行之间的内容。 */
const BEGIN_MARK = "<!-- gf:index:begin 由 Tools/gf.mjs 生成，勿手改 -->";
const END_MARK = "<!-- gf:index:end -->";

/** 四个槽位形态对应的中文说明，仅用于表格「形态」列；未登记的形态原样输出。 */
const FORM_LABELS = { Apps: "Apps", Editor: "Editor", Cli: "Cli" };

/** 状态码 → 中文标签，未登记的状态码原样输出。 */
const STATUS_LABELS = { prototype: "原型", usable: "可用", frozen: "冻结" };

/** 引擎码 → 中文标签。 */
const ENGINE_LABELS = { "2d": "2D", "3d": "3D" };

/**
 * 把 manifest 中的 `scope` 转成表格里的「专用 / 通用」标签。
 * `generic` → 通用；`game:<工程名>` → 专用 · <工程名>。
 */
function scopeLabel(scope) {
    if (scope === "generic") return "通用";
    if (typeof scope === "string" && scope.startsWith("game:")) return `专用 · ${scope.slice("game:".length)}`;
    return scope ?? "—";
}

/** 表格单元格转义：竖线会把 Markdown 表格切错列。 */
function cell(value) {
    return String(value ?? "—").replace(/\|/g, "\\|");
}

/** 判断文件是否存在（用于决定是否追加"或双击 start-dev.cmd"的提示）。 */
async function exists(filePath) {
    try {
        await access(filePath);
        return true;
    } catch {
        return false;
    }
}

/**
 * 由 Tools/manifest.json 生成工具索引表 Markdown。
 * 校验：每个工具的 `path` 必须真实存在、`start` 必须非空 —— 登记了但没落地，直接报错而不是渲染一行死链接。
 */
async function renderToolsIndex(manifest) {
    const tools = Object.entries(manifest.tools ?? {})
        .map(([name, meta]) => ({ name, ...meta }))
        .sort((a, b) => String(a.path).localeCompare(String(b.path)));

    if (tools.length === 0) {
        return "> 当前未装载任何工具。把工具放进 `Apps/`、`Editor/` 或 `Cli/` 后在 [`manifest.json`](./manifest.json) 登记。";
    }

    const rows = [];
    for (const tool of tools) {
        const dir = path.join(TOOLS_DIR, tool.path);
        if (!(await exists(dir))) {
            throw new Error(`manifest 中的工具「${tool.name}」路径不存在：${tool.path}（相对 Tools/）`);
        }
        if (!tool.start) {
            throw new Error(`manifest 中的工具「${tool.name}」缺少 start 字段（启动命令）`);
        }

        // 「形态」不单独存字段：路径的一级目录（Apps/Editor/Cli）就是形态，避免两处描述打架。
        const form = String(tool.path).split("/")[0];
        const hasStartScript = await exists(path.join(dir, "start-dev.cmd"));
        const startCell = `\`cd Tools/${tool.path} && ${tool.start}\`` + (hasStartScript ? "（或双击 `start-dev.cmd`）" : "");

        rows.push(
            `| [${tool.name}](./${tool.path}/) | ${FORM_LABELS[form] ?? form} | ${cell(tool.purpose)} | ${scopeLabel(tool.scope)} | ${startCell} | ${STATUS_LABELS[tool.status] ?? cell(tool.status)} |`
        );
    }

    return [
        "| 工具 | 形态 | 用途 | 专用 / 通用 | 启动命令 | 状态 |",
        "|------|------|------|-------------|----------|------|",
        ...rows,
    ].join("\n");
}

/** 从工程的 vite.config.ts 里读端口（只认 `port: 数字`）；没有该文件返回 null。 */
async function readVitePort(projectDir) {
    const configPath = path.join(projectDir, "vite.config.ts");
    if (!(await exists(configPath))) return null;
    const text = await readFile(configPath, "utf8");
    const match = text.match(/port:\s*(\d{2,5})/);
    return match ? Number(match[1]) : null;
}

/**
 * 由 GamePrograms/manifest.json 生成工程索引表 Markdown。
 * 校验：path 真实存在、start 非空、port 是数字，并**交叉校验** manifest 的 port 与工程 vite.config.ts 的 port 一致
 *（两处各存一份，不一致会导致"README 写着 4350、启动器打 4351"这种脏数据）。
 */
async function renderProgramsIndex(manifest) {
    const programs = Object.entries(manifest.programs ?? {})
        .map(([name, meta]) => ({ name, ...meta }))
        .sort((a, b) => String(a.path).localeCompare(String(b.path)));

    if (programs.length === 0) {
        return "> 当前未装载任何游戏工程。把工程放进 `GamePrograms/` 后在 [`manifest.json`](./manifest.json) 登记。";
    }

    const rows = [];
    for (const program of programs) {
        const dir = path.join(GAMES_DIR, program.path);
        if (!(await exists(dir))) {
            throw new Error(`manifest 中的工程「${program.name}」路径不存在：GamePrograms/${program.path}`);
        }
        if (!program.start) {
            throw new Error(`manifest 中的工程「${program.name}」缺少 start 字段（启动命令）`);
        }
        if (!Number.isInteger(program.port)) {
            throw new Error(`manifest 中的工程「${program.name}」缺少 port（应为数字）`);
        }

        const vitePort = await readVitePort(dir);
        if (vitePort !== null && vitePort !== program.port) {
            throw new Error(
                `工程「${program.name}」端口不一致：manifest 写 ${program.port}，vite.config.ts 是 ${vitePort}（改一处即可，别让启动器打空）`
            );
        }

        const title = program.title ?? program.name;
        const startCell = `\`cd GamePrograms/${program.path} && ${program.start}\`（<http://localhost:${program.port}>）`;
        rows.push(
            `| [${cell(title)}](./${program.path}/) | ${cell(program.purpose)} | ${ENGINE_LABELS[program.engine] ?? cell(program.engine)} | ${cell(program.category)} | ${program.port} | ${startCell} | ${STATUS_LABELS[program.status] ?? cell(program.status)} |`
        );
    }

    return [
        "| 工程 | 定位 | 引擎 | 分类 | 端口 | 启动方式 | 状态 |",
        "|------|------|------|------|------|----------|------|",
        ...rows,
    ].join("\n");
}

/** 把生成的索引表写回 README 的标记区段之间；标记缺失时报错，避免静默失效。 */
function spliceInto(doc, block, label) {
    const beginAt = doc.indexOf(BEGIN_MARK);
    const endAt = doc.indexOf(END_MARK);
    if (beginAt < 0 || endAt < 0 || endAt < beginAt) {
        throw new Error(`${label} 缺少索引标记：${BEGIN_MARK} / ${END_MARK}`);
    }
    const head = doc.slice(0, beginAt + BEGIN_MARK.length);
    const tail = doc.slice(endAt);
    return `${head}\n\n${block}\n\n${tail}`;
}

/** 一次索引派生任务：读 manifest → 渲染 → 写回或校验。 */
async function run({ manifestPath, readmePath, readmeName, render, regenerateHint }) {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const readme = await readFile(readmePath, "utf8");
    const next = spliceInto(readme, await render(manifest), readmeName);

    if (flags.checkOnly) {
        if (next !== readme) {
            console.error(`❌ ${readmeName} 的索引表已过期，请运行：node Tools/gf.mjs ${regenerateHint}`);
            process.exit(1);
        }
        console.log(`✅ ${readmeName} 的索引表与 manifest 一致`);
        return;
    }

    if (next === readme) {
        console.log(`${readmeName} 索引表已是最新，无需改写`);
        return;
    }
    await writeFile(readmePath, next, "utf8");
    console.log(`✅ 已根据 manifest.json 重新生成 ${readmeName} 索引表`);
}

/** 命令行参数（main 里填充）。 */
const flags = { checkOnly: false };

/** 入口。 */
async function main() {
    const [, , command = "docs", ...rest] = process.argv;
    flags.checkOnly = rest.includes("--check");

    if (command === "docs") {
        await run({
            manifestPath: MANIFEST_PATH,
            readmePath: README_PATH,
            readmeName: "Tools/README.md",
            render: renderToolsIndex,
            regenerateHint: "docs",
        });
        return;
    }

    if (command === "programs") {
        await run({
            manifestPath: GAMES_MANIFEST_PATH,
            readmePath: GAMES_README_PATH,
            readmeName: "GamePrograms/README.md",
            render: renderProgramsIndex,
            regenerateHint: "programs",
        });
        return;
    }

    console.error("用法：node Tools/gf.mjs docs|programs [--check]");
    process.exit(1);
}

main().catch((error) => {
    console.error(`❌ ${error.message}`);
    process.exit(1);
});
