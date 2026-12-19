#!/usr/bin/env node
/**
 * Tools/Cli/Sculta/gen_glb.mjs —— Sculta 硬表面模型生成包装器。
 *
 * 定位：把 Sculta-Pipe 脚本（.sculta）交给本目录依赖的 sculta-3d 引擎（WASM，无桌面软件依赖），
 *       一次调用完成校验、网格导出（GLB / OBJ / STL / 3MF / STEP）与可选的预览 PNG / 蓝图 SVG。
 *       输出路径由参数显式给出（--out / --render / --draw），工具目录不放游戏资产；
 *       按仓库规则，产物应写到目标游戏工程的 public/models/ 等固定子目录。
 *
 * 用法：
 *   node gen_glb.mjs --script <file.sculta> --out <file.glb>
 *        [--render <preview.png>] [--draw <blueprint.svg>]
 *        [--view quad|iso|front|back|right|left|top] [--size 512]
 *        [--unit m|cm|mm|um|in|ft] [--scene] [--critique] [--no-strict]
 *
 * 输入：--script 指向的 Sculta-Pipe 脚本（支持多命名部件，多部件导出/渲染时加 --scene）
 * 输出：--out 指定的模型文件；可选 --render 预览 PNG、--draw 三视图 SVG；缺失父目录会自动创建
 * 副作用：写输出文件与目录；无网络请求（引擎随 npm 依赖本地安装）
 *
 * 退出码：0 成功 / 1 参数或环境错误 / 其它透传 sculta 的退出码（2 用法、3 严格流形校验失败）
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const USAGE = `用法：
  node gen_glb.mjs --script <file.sculta> --out <file.glb>
       [--render <preview.png>] [--draw <blueprint.svg>]
       [--view quad|iso|front|back|right|left|top] [--size 512]
       [--unit m|cm|mm|um|in|ft] [--scene] [--critique] [--no-strict]`;

/** 解析 `--flag value` 与布尔开关；未知参数直接报错，避免拼错时静默忽略。 */
function parseArgs(argv) {
    const args = { scene: false, critique: false, strict: true, view: "quad", size: 512 };
    const valueFlags = new Set(["--script", "--out", "--render", "--draw", "--view", "--size", "--unit"]);
    for (let i = 0; i < argv.length; i += 1) {
        const flag = argv[i];
        if (flag === "--help" || flag === "-h") {
            args.help = true;
            continue;
        }
        if (flag === "--scene") {
            args.scene = true;
            continue;
        }
        if (flag === "--critique") {
            args.critique = true;
            continue;
        }
        if (flag === "--no-strict") {
            args.strict = false;
            continue;
        }
        if (!valueFlags.has(flag)) throw new Error(`未知参数：${flag}`);
        const value = argv[i + 1];
        if (value === undefined || value.startsWith("--")) throw new Error(`参数 ${flag} 缺少取值`);
        args[flag.slice(2)] = value;
        i += 1;
    }
    return args;
}

/** 定位本目录 node_modules 里的 sculta CLI 入口；未安装依赖时给出明确修复命令。 */
function resolveScultaBin() {
    const require = createRequire(import.meta.url);
    try {
        // sculta-3d 的 exports 未暴露 package.json，从入口 lib/index.mjs 向上找包根。
        const entry = require.resolve("sculta-3d");
        const pkgDir = path.resolve(path.dirname(entry), "..");
        const bin = path.join(pkgDir, "bin", "sculta.mjs");
        if (existsSync(bin)) return bin;
    } catch {
        // 落到下面的统一报错
    }
    throw new Error(`找不到本地 sculta-3d 依赖：请先执行 cd ${HERE} && npm install`);
}

/** 确保某个输出文件的父目录存在。 */
async function ensureParent(filePath) {
    await mkdir(path.dirname(path.resolve(filePath)), { recursive: true });
}

async function main() {
    let args;
    try {
        args = parseArgs(process.argv.slice(2));
    } catch (error) {
        console.error(`${error.message}\n\n${USAGE}`);
        process.exit(1);
    }
    if (args.help) {
        console.log(USAGE);
        return;
    }
    if (!args.script || !args.out) {
        console.error(`缺少必填参数 --script / --out\n\n${USAGE}`);
        process.exit(1);
    }
    if (!existsSync(args.script)) {
        console.error(`脚本文件不存在：${args.script}`);
        process.exit(1);
    }

    let bin;
    try {
        bin = resolveScultaBin();
    } catch (error) {
        console.error(error.message);
        process.exit(1);
    }

    const cliArgs = ["eval"];
    if (args.scene) cliArgs.push("--scene");
    if (args.critique) cliArgs.push("--critique");
    cliArgs.push(args.strict ? "--strict" : "--no-strict");
    cliArgs.push("--view", String(args.view));
    cliArgs.push("--size", String(args.size));
    if (args.unit) cliArgs.push("--unit", String(args.unit));
    cliArgs.push("--out", path.resolve(args.out));
    if (args.render) cliArgs.push("--render", path.resolve(args.render));
    if (args.draw) cliArgs.push("--draw", path.resolve(args.draw));
    cliArgs.push(path.resolve(args.script));

    try {
        await ensureParent(args.out);
        if (args.render) await ensureParent(args.render);
        if (args.draw) await ensureParent(args.draw);
    } catch (error) {
        console.error(`无法创建输出目录：${error.message}`);
        process.exit(1);
    }

    const child = spawn(process.execPath, [bin, ...cliArgs], { stdio: "inherit" });
    child.on("error", (error) => {
        console.error(`启动 sculta 失败：${error.message}`);
        process.exit(1);
    });
    child.on("exit", (code, signal) => {
        if (signal) {
            console.error(`sculta 被信号终止：${signal}`);
            process.exit(1);
        }
        process.exit(code ?? 0);
    });
}

void main();
