#!/usr/bin/env node
/**
 * Tools/Cli/GameGen/gen_game.mjs —— 小游戏工程生成器。
 *
 * 定位：把 `templates/<模板名>/` 复制成 `GamePrograms/<工程名>/` 的一个新工程，
 *       顺带把工程名、显示名、端口这些占位符替换掉，省掉"新建目录 → 抄骨架 → 改名字 → 改端口"
 *       这一串每次都要重来的手工活。
 *
 * 输入（全部来自命令行，不接受"自己在仓库第几层"这种位置假设）：
 *   --name <kebab-case>   必填。工程目录名，同时也是 package.json 的 name。
 *   --title <显示名>      可选。页面标题与 README 标题，默认由 --name 转成 Title Case。
 *   --port <number>       可选。开发服务器端口，默认 4330（本仓库 4317 / 4318 / 4319 / 4320 已被占用）。
 *   --out <dir>           可选。生成到哪个父目录，默认 `<当前工作目录>/GamePrograms`。
 *                         想在别的仓库里生成时显式传这个，而不是靠相对路径数层数。
 *   --template <name>     可选。模板目录名，默认 game-2d（当前唯一模板）。
 *
 * 输出：在 `<out>/<name>/` 落地一个可 `npm install && npm run dev` 直接玩的工程，并打印后续步骤。
 *
 * 副作用：只在目标目录不存在时写入；目标已存在则报错退出，绝不覆盖已有工程。
 *
 * 退出码：0 生成成功 / 1 参数错误或目标已存在。
 */

import { readdir, mkdir, copyFile, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

/** 本脚本所在目录（`Tools/Cli/GameGen`）；模板与它同级，因此只用自身位置定位，不数仓库层数。 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
/** 模板源目录与各模板的默认端口。端口避开本仓库已占用的 4317（ConfigStudio）、4318（AssetStudio）、4319 / 4320（QuickStudioHub）、4338（StudioLauncher）。 */
const TEMPLATES_DIR = path.join(HERE, "templates");
const TEMPLATE_DEFAULT_PORTS = {
    "game-2d": 4330,
    "game-3d": 4331,
};
/** 模板未登记默认端口时的兜底值。 */
const FALLBACK_PORT = 4330;

/** 需要做占位符替换的文本扩展名。二进制与未知类型原样复制。 */
const TEXT_EXTENSIONS = new Set([".ts", ".js", ".json", ".html", ".css", ".md", ".txt", ".svg"]);

/** 这些目录名属于依赖或构建产物，模板里即使存在也不复制。 */
const SKIP_DIR_NAMES = new Set(["node_modules", "dist", ".git"]);

/**
 * 解析 `--key value` 形式的参数。
 * 未知参数直接报错：拼错 `--nmae` 时静默忽略会导致"生成了但名字不对"，比报错更难查。
 */
function parseArgs(argv) {
    const known = new Set(["--name", "--title", "--port", "--out", "--template"]);
    const args = {};

    for (let i = 0; i < argv.length; i += 1) {
        const flag = argv[i];
        if (flag === "--help" || flag === "-h") {
            args.help = true;
            continue;
        }
        if (!known.has(flag)) {
            throw new Error(`未知参数：${flag}（可用：${[...known].join(" / ")}）`);
        }
        const value = argv[i + 1];
        if (value === undefined || value.startsWith("--")) {
            throw new Error(`参数 ${flag} 缺少取值`);
        }
        args[flag.slice(2)] = value;
        i += 1;
    }

    return args;
}

/** 把 `my-first-game` 转成 `My First Game`，作为 --title 未传时的默认显示名。 */
function toTitle(slug) {
    return slug
        .split("-")
        .filter(Boolean)
        .map((word) => word[0].toUpperCase() + word.slice(1))
        .join(" ");
}

/** 列出 `templates/` 下实际存在的模板名，用于报错时给出可选值。 */
async function listTemplates() {
    const entries = await readdir(TEMPLATES_DIR, { withFileTypes: true });
    return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
}

/** 校验模板存在：`--template` 拼错时直接报错并列出可用模板，而不是等复制时才报 ENOENT。 */
async function assertTemplate(templateName) {
    const available = await listTemplates();
    if (!available.includes(templateName)) {
        throw new Error(`模板不存在：${templateName}（可用：${available.join(" / ")}）`);
    }
}

/**
 * 递归把模板复制到目标目录，并对文本文件做占位符替换。
 * @param templateDir 模板绝对路径
 * @param targetDir   目标绝对路径
 * @param tokens      占位符表，形如 `{ __GAME_TITLE__: "My Game" }`，键是模板里的原样文本
 */
async function copyTemplate(templateDir, targetDir, tokens) {
    const entries = await readdir(templateDir, { withFileTypes: true });

    for (const entry of entries) {
        const source = path.join(templateDir, entry.name);
        const target = path.join(targetDir, entry.name);

        if (entry.isDirectory()) {
            if (SKIP_DIR_NAMES.has(entry.name)) continue;
            await mkdir(target, { recursive: true });
            await copyTemplate(source, target, tokens);
            continue;
        }

        if (!TEXT_EXTENSIONS.has(path.extname(entry.name)) && entry.name !== ".gitignore") {
            await copyFile(source, target);
            continue;
        }

        let content = await readFile(source, "utf8");
        for (const [token, value] of Object.entries(tokens)) {
            content = content.split(token).join(value);
        }
        await writeFile(target, content, "utf8");
    }
}

/** 打印用法；参数错误与 --help 都走这里。 */
function usage() {
    console.log(
        [
            "用法：node Tools/Cli/GameGen/gen_game.mjs --name <工程名> [选项]",
            "",
            "  --name <kebab-case>  必填，工程目录名（同时是 package.json 的 name）",
            "  --title <显示名>     可选，页面标题与 README 标题",
            `  --port <number>      可选，开发服务器端口，默认按模板（game-2d 为 4330，game-3d 为 4331）`,
            "  --out <dir>          可选，生成到哪个父目录，默认 <当前目录>/GamePrograms",
            "  --template <name>    可选，模板目录名，默认 game-2d（现有模板见 Tools/Cli/GameGen/templates/）",
        ].join("\n")
    );
}

/** 入口：校验参数 → 复制并替换 → 打印后续步骤。 */
async function main() {
    const args = parseArgs(process.argv.slice(2));

    if (args.help) {
        usage();
        return;
    }

    const name = args.name;
    if (!name) {
        usage();
        throw new Error("缺少必填参数 --name");
    }
    if (!/^[a-z][a-z0-9-]*$/.test(name)) {
        throw new Error(`工程名不合法：${name}（要求小写字母开头，只含小写字母、数字、连字符）`);
    }

    const templateName = args.template ?? "game-2d";
    await assertTemplate(templateName);

    const templateDir = path.join(TEMPLATES_DIR, templateName);
    const outDir = path.resolve(args.out ?? path.join(process.cwd(), "GamePrograms"));
    const targetDir = path.join(outDir, name);

    const port = args.port === undefined ? TEMPLATE_DEFAULT_PORTS[templateName] ?? FALLBACK_PORT : Number(args.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        throw new Error(`端口不合法：${args.port}（要求 1024–65535 的整数）`);
    }

    // 目标已存在时不给"合并/覆盖"选项：生成器的价值是一次性拿到干净骨架，覆盖只会毁掉已有改动。
    try {
        await readdir(targetDir);
        throw new Error(`目标目录已存在：${targetDir}（换一个 --name，或先手工删掉它）`);
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }

    await mkdir(targetDir, { recursive: true });
    // 先替换长的占位符：__SERVER_PORT__ 里含有 _PORT__ 片段，顺序反了会被误伤。
    await copyTemplate(templateDir, targetDir, {
        __GAME_SLUG__: name,
        __GAME_TITLE__: args.title ?? toTitle(name),
        __SERVER_PORT__: String(port + 1),
        __PORT__: String(port),
    });

    console.log(
        [
            `✅ 已生成：${targetDir}`,
            "",
            "后续：",
            `  cd ${path.relative(process.cwd(), targetDir) || "."}`,
            "  npm install",
            `  npm run dev      → http://localhost:${port}`,
            "",
            "模板：" + templateName,
            "",
            "按规则 G-004，记得在 GamePrograms/README.md 补一句这个工程的定位与启动方式。",
        ].join("\n")
    );
}

main().catch((error) => {
    console.error(`❌ ${error.message}`);
    process.exit(1);
});
