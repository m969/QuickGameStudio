#!/usr/bin/env node
/**
 * Tools/Cli/GameGen/template_spec_check.mjs —— 模板规范校验（TEMPLATE-SPEC §11）。
 *
 * 定位：把规范里的硬条款变成可执行的检查，避免"文档写了一版、模板长成另一版"。
 *       只做静态检查（读文件、看 import、看 package.json），不启动工程、不跑测试。
 *
 * 用法：
 *   node Tools/Cli/GameGen/template_spec_check.mjs game-3d      校验单个模板
 *   node Tools/Cli/GameGen/template_spec_check.mjs --all        校验 templates/ 下全部模板
 *
 * 退出码：0 全部通过 / 1 有失败项或用法错误。
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** 本脚本所在目录（Tools/Cli/GameGen）；模板都在它的 templates/ 下。 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.join(HERE, "templates");

/** 规范 §1 要求的五层，顺序与依赖方向一致。 */
const LAYERS = ["kernel", "present", "render", "client", "server"];

/** §4 要求 kernel/index.ts 必须导出的六个函数。 */
const KERNEL_EXPORTS = ["createWorld", "applyIntent", "step", "drainEvents", "snapshot", "hashState"];

/** §9 要求的脚本；同时禁止 test / simulate（§12）。 */
const REQUIRED_SCRIPTS = ["dev", "build", "preview", "serve", "typecheck"];
const FORBIDDEN_SCRIPTS = ["test", "simulate"];

/** §3：kernel 与 present 里禁止出现的代码（注释行会先被剔除，文档里提到这些词不算违规）。 */
const PURE_LAYER_FORBIDDEN = [
    { pattern: /from\s+["']three(\/[^"']*)?["']/, label: "import three" },
    { pattern: /\bMath\.random\s*\(/, label: "Math.random()" },
    { pattern: /\bnew Date\s*\(/, label: "new Date()" },
    { pattern: /\bDate\.now\s*\(/, label: "Date.now()" },
    { pattern: /\bperformance\.now\s*\(/, label: "performance.now()" },
    { pattern: /\bdocument\s*\./, label: "document.*" },
    { pattern: /\bwindow\s*\./, label: "window.*" },
    { pattern: /\bfetch\s*\(/, label: "fetch()" },
    { pattern: /\blocalStorage\b/, label: "localStorage" },
    { pattern: /\bsetTimeout\s*\(/, label: "setTimeout()" },
    { pattern: /\bsetInterval\s*\(/, label: "setInterval()" },
];

/** §2 依赖方向：键为层名，值为该层禁止 import 的上层目录。 */
const FORBIDDEN_IMPORTS = {
    kernel: ["present", "render", "client", "server"],
    present: ["render", "client", "server"],
    render: ["client", "server"],
    server: ["present", "render", "client"],
    client: [],
};

/** 检查结果收集器。 */
class Report {
    constructor(templateName) {
        this.templateName = templateName;
        this.passed = 0;
        this.failed = [];

        /** 缓存读过的文件内容，避免同一文件反复读盘。 */
        this.cache = new Map();
    }

    ok(label) {
        this.passed += 1;
        console.log(`  ✅ ${label}`);
    }

    fail(label, detail) {
        this.failed.push({ label, detail });
        console.log(`  ❌ ${label}`);
        for (const line of detail) console.log(`       ${line}`);
    }

    /** 读文本文件；不存在时返回 null。 */
    async read(relativePath) {
        if (this.cache.has(relativePath)) return this.cache.get(relativePath);
        let text = null;
        try {
            text = await readFile(path.join(TEMPLATES_DIR, this.templateName, relativePath), "utf8");
        } catch {
            text = null;
        }
        this.cache.set(relativePath, text);
        return text;
    }
}

/**
 * 递归列出目录下的源文件（相对模板根的路径）。
 * 跳过 node_modules / dist，避免扫到依赖与产物。
 */
async function listSourceFiles(templateDir, relativeDir = "src") {
    const found = [];
    let entries;
    try {
        entries = await readdir(path.join(templateDir, relativeDir), { withFileTypes: true });
    } catch {
        return found;
    }

    for (const entry of entries) {
        const relative = `${relativeDir}/${entry.name}`;
        if (entry.isDirectory()) {
            if (entry.name === "node_modules" || entry.name === "dist") continue;
            found.push(...(await listSourceFiles(templateDir, relative)));
            continue;
        }
        if (entry.name.endsWith(".ts")) found.push(relative);
    }
    return found.sort();
}

/** 去掉整行注释，保留代码行。行尾注释保留（正则仍能命中代码）。 */
function stripCommentLines(text) {
    return text
        .split("\n")
        .filter((line) => {
            const trimmed = line.trim();
            return !(trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*"));
        })
        .join("\n");
}

/** 抽出所有 import / export-from 的相对路径。 */
function relativeImports(code) {
    const results = [];
    const pattern = /from\s+["'](\.{1,2}\/[^"']+)["']/g;
    let match = pattern.exec(code);
    while (match) {
        results.push(match[1]);
        match = pattern.exec(code);
    }
    return results;
}

/** 判读某文件属于哪一层：src/<layer>/... */
function layerOf(relativePath) {
    const parts = relativePath.split("/");
    return parts[0] === "src" ? parts[1] : null;
}

/** 逐条跑检查，返回退出码。 */
async function checkTemplate(templateName) {
    const report = new Report(templateName);
    const templateDir = path.join(TEMPLATES_DIR, templateName);
    console.log(`\n检查模板：${templateName}`);
    console.log(`路径：${templateDir}`);

    // ---- §1 五层目录与每层文件 ----
    const missing = [];
    for (const layer of LAYERS) {
        const files = await listSourceFiles(templateDir, `src/${layer}`);
        if (files.length === 0) missing.push(`src/${layer}/`);
    }
    if (missing.length === 0) report.ok(`五层目录齐全（${LAYERS.join(" / ")}）且每层有 .ts 文件`);
    else report.fail("五层目录不完整", missing.map((dir) => `缺少：${dir}`));

    // ---- §3 kernel / present 纯净性 ----
    const violations = [];
    for (const layer of ["kernel", "present"]) {
        for (const file of await listSourceFiles(templateDir, `src/${layer}`)) {
            const text = await readFile(path.join(templateDir, file), "utf8");
            const code = stripCommentLines(text);
            for (const rule of PURE_LAYER_FORBIDDEN) {
                if (rule.pattern.test(code)) violations.push(`${file}: 出现 ${rule.label}`);
            }
        }
    }
    if (violations.length === 0) report.ok("kernel / present 无 three、无 DOM、无随机源、无时钟");
    else report.fail("kernel / present 出现禁止项", violations);

    // ---- §2 依赖方向 ----
    const direction = [];
    for (const file of await listSourceFiles(templateDir)) {
        const layer = layerOf(file);
        if (!layer || !(layer in FORBIDDEN_IMPORTS)) continue;

        const code = await readFile(path.join(templateDir, file), "utf8");
        for (const target of relativeImports(code)) {
            // "../render/scene.ts" → "render"
            const normalized = target.replace(/^\.\.?\//, "");
            const importedLayer = normalized.split("/")[0];
            if (FORBIDDEN_IMPORTS[layer].includes(importedLayer)) {
                direction.push(`${file}: ${layer} 反向 import 了 ${importedLayer}（${target}）`);
            }
        }
    }
    if (direction.length === 0) report.ok("依赖方向单向（client→render→present→kernel，server→kernel）");
    else report.fail("存在反向 import", direction);

    // ---- §4 内核六个入口 ----
    const kernelIndex = await report.read("src/kernel/index.ts");
    if (kernelIndex === null) {
        report.fail("缺少 src/kernel/index.ts", []);
    } else {
        const absent = KERNEL_EXPORTS.filter((name) => !new RegExp(`\\b${name}\\b`).test(kernelIndex));
        if (absent.length === 0) report.ok(`kernel/index.ts 导出六个契约入口`);
        else report.fail("kernel 契约入口缺失", absent.map((name) => `缺少：${name}`));
    }

    // ---- §9 相对 import 带 .ts ----
    const extensionless = [];
    for (const file of await listSourceFiles(templateDir)) {
        const code = await readFile(path.join(templateDir, file), "utf8");
        for (const target of relativeImports(code)) {
            // 样式与资源不需要 .ts；只看脚本模块。
            if (target.endsWith(".css") || target.endsWith(".svg") || target.endsWith(".json")) continue;
            if (!target.endsWith(".ts")) extensionless.push(`${file}: ${target}`);
        }
    }
    if (extensionless.length === 0) report.ok("相对 import 均带 .ts 扩展名");
    else report.fail("相对 import 缺 .ts 扩展名（node 直接跑 .ts 会失败）", extensionless);

    // ---- §9 package.json ----
    const pkgText = await report.read("package.json");
    if (pkgText === null) {
        report.fail("缺少 package.json", []);
    } else {
        let pkg = null;
        try {
            pkg = JSON.parse(pkgText);
        } catch (error) {
            report.fail("package.json 不是合法 JSON", [error.message]);
        }
        if (pkg) {
            const scripts = pkg.scripts ?? {};
            const missingScripts = REQUIRED_SCRIPTS.filter((name) => !scripts[name]);
            const forbiddenScripts = FORBIDDEN_SCRIPTS.filter((name) => scripts[name]);

            if (missingScripts.length === 0 && forbiddenScripts.length === 0) {
                report.ok(`package.json 有 ${REQUIRED_SCRIPTS.join(" / ")}，无 test / simulate`);
            } else {
                report.fail(
                    "package.json 脚本不符合规范",
                    [
                        missingScripts.length ? `缺少：${missingScripts.join(", ")}` : null,
                        forbiddenScripts.length ? `不应存在：${forbiddenScripts.join(", ")}` : null,
                    ].filter(Boolean)
                );
            }
        }
    }

    // ---- §9 tsconfig 三项开关 ----
    const tsconfig = await report.read("tsconfig.json");
    if (tsconfig === null) {
        report.fail("缺少 tsconfig.json", []);
    } else {
        const required = ["allowImportingTsExtensions", "erasableSyntaxOnly", "strict", "noEmit"];
        const absent = required.filter((key) => !new RegExp(`"${key}"\\s*:\\s*true`).test(tsconfig));
        if (absent.length === 0) report.ok("tsconfig 开启 allowImportingTsExtensions / erasableSyntaxOnly / strict / noEmit");
        else report.fail("tsconfig 缺少必需开关", absent.map((key) => `未开启：${key}`));
    }

    // ---- §8 文档 ----
    const architecture = await report.read("docs/ARCHITECTURE.md");
    if (architecture) report.ok("docs/ARCHITECTURE.md 存在");
    else report.fail("缺少 docs/ARCHITECTURE.md", []);

    const readme = await report.read("README.md");
    if (readme && readme.includes("架构决策")) report.ok("README 含「架构决策 → 条款对应」表");
    else report.fail("README 缺少「架构决策 → 条款对应」表", []);

    // ---- §10 可玩闭环：index.html 指向 client 入口 ----
    const html = await report.read("index.html");
    if (html && /src\/client\/main\.ts/.test(html)) report.ok("index.html 指向 src/client/main.ts");
    else report.fail("index.html 未指向 src/client/main.ts", []);

    return report;
}

/** 列出 templates/ 下的模板名。 */
async function listTemplates() {
    const entries = await readdir(TEMPLATES_DIR, { withFileTypes: true });
    return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
}

/** 入口：解析参数 → 逐个检查 → 汇总退出码。 */
async function main() {
    const args = process.argv.slice(2);
    const targets = args.includes("--all") ? await listTemplates() : args.filter((arg) => !arg.startsWith("--"));

    if (targets.length === 0) {
        console.error("用法：node Tools/Cli/GameGen/template_spec_check.mjs <模板名…> | --all");
        console.error(`现有模板：${(await listTemplates()).join(" / ")}`);
        process.exit(1);
    }

    let failed = 0;
    let passed = 0;
    for (const name of targets) {
        const report = await checkTemplate(name);
        passed += report.passed;
        failed += report.failed.length;
    }

    console.log(`\n汇总：${passed} 项通过，${failed} 项失败`);
    process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
    console.error(`❌ ${error.message}`);
    process.exit(1);
});
