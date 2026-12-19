#!/usr/bin/env node
/**
 * Tools/Cli/Dust3D/gen_dust3d_asset.mjs —— Dust3D 桌面版批量导出包装器。
 *
 * 定位：调用本机安装的 Dust3D 桌面程序（默认 `~/tools/dust3d/dust3d.exe`，MIT v1.1.6）的无窗口批量模式，
 *       把 `.ds3` 源模型或 Dust3D snapshot XML（`--xml`，等价于 `-paste-xml`）导出为 GLB / FBX / OBJ。
 *       本目录不存放游戏资产；按仓库规则 R-003 / R-005，输出路径由 `--out` 显式指定，
 *       通常是目标游戏工程内的固定子目录（如 GamePrograms/<工程>/public/models/xxx.glb）。
 *
 * 用法：
 *   node gen_dust3d_asset.mjs --input <源模型.ds3> --out <输出.glb|.fbx|.obj> [--color true|false]
 *   node gen_dust3d_asset.mjs --xml <snapshot.xml> --out <输出.glb> [--color true|false]
 *   可选：--exe <dust3d.exe 路径>（默认环境变量 DUST3D_EXE 或 ~/tools/dust3d/dust3d.exe）
 *         --timeout <秒>（默认 300，超时杀掉子进程并退出码 1）
 *
 * 输入：--input 的 `.ds3` 文件，或 --xml 的 Dust3D snapshot XML 文件（二选一，必填）；
 *       `--color` 对应 Dust3D 的 `-toggle-color <true|false>`（切换渲染颜色模式）。
 * 输出：`--out` 指定的模型文件（父目录不存在会自动创建）；控制台透传 Dust3D 自身的导出日志。
 * 副作用：启动一个 Dust3D 子进程（批量模式不显示窗口）；子进程的当前目录设为临时目录并在结束后清理，
 *         避免 Dust3D 写出的 application.log 污染仓库或输出目录；仅写 `--out` 指定文件。
 *
 * 退出码：0 成功 / 1 参数、环境或导出失败 / 其它透传 Dust3D 子进程退出码。
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** 本机默认 Dust3D 安装路径（Windows 发布包解压目录）。 */
const DEFAULT_EXE = path.join(os.homedir(), "tools", "dust3d", "dust3d.exe");

/** 批量导出允许的目标扩展名（Dust3D 桌面导出支持 GLB / FBX / OBJ）。 */
const OUT_EXTENSIONS = new Set([".glb", ".fbx", ".obj"]);

/** 命令行用法说明。 */
const USAGE = `用法：
  node gen_dust3d_asset.mjs --input <源模型.ds3> --out <输出.glb|.fbx|.obj> [--color true|false]
  node gen_dust3d_asset.mjs --xml <snapshot.xml> --out <输出.glb> [--color true|false]

可选：
  --exe <dust3d.exe>     覆盖 Dust3D 可执行文件路径（默认 DUST3D_EXE 或 ${DEFAULT_EXE}）
  --timeout <秒>         批量导出超时，默认 300 秒

说明：
  --out 必填，应显式指向目标游戏工程内的输出文件（如 GamePrograms/<工程>/public/models/xxx.glb）；
  --input 与 --xml 二选一；--color 对应 Dust3D 的 -toggle-color 开关。`;

/**
 * 解析命令行参数；未知参数、重复选择输入源或缺取值时直接报错。
 * @param {string[]} argv 进程参数（不含 node 与脚本名）
 */
function parseArgs(argv) {
    const args = { timeout: 300, color: undefined };
    const valueFlags = new Map([
        ["--input", "input"],
        ["-i", "input"],
        ["--xml", "xml"],
        ["--out", "out"],
        ["-o", "out"],
        ["--color", "color"],
        ["--exe", "exe"],
        ["--timeout", "timeout"],
    ]);
    for (let i = 0; i < argv.length; i += 1) {
        const flag = argv[i];
        if (flag === "--help" || flag === "-h") {
            args.help = true;
            continue;
        }
        const key = valueFlags.get(flag);
        if (!key) throw new Error(`未知参数：${flag}`);
        const value = argv[i + 1];
        if (value === undefined || (value.startsWith("--") && value !== "-1")) {
            throw new Error(`参数 ${flag} 缺少取值`);
        }
        if ((key === "input" || key === "xml") && (args.input || args.xml)) {
            throw new Error("--input 与 --xml 只能二选一");
        }
        args[key] = value;
        i += 1;
    }
    return args;
}

/**
 * 验证输入 / 输出 / 可执行文件路径，并返回解析后的绝对路径。
 * @param {object} args parseArgs 的结果
 */
async function validate(args) {
    if (!args.input && !args.xml) throw new Error("缺少输入：请提供 --input <源模型.ds3> 或 --xml <snapshot.xml>");
    if (!args.out) throw new Error("缺少 --out（请显式指定目标工程内的输出模型文件）");

    const inputKey = args.input ? "input" : "xml";
    const inputPath = path.resolve(args[inputKey]);
    let inputStat;
    try {
        inputStat = await stat(inputPath);
    } catch {
        throw new Error(`输入文件不存在：${inputPath}`);
    }
    if (!inputStat.isFile()) throw new Error(`输入不是文件：${inputPath}`);

    const outPath = path.resolve(args.out);
    const outExt = path.extname(outPath).toLowerCase();
    if (!OUT_EXTENSIONS.has(outExt)) {
        throw new Error(`不支持的输出扩展名：${outExt || "(无)"}（仅支持 .glb / .fbx / .obj）`);
    }

    const exePath = path.resolve(args.exe || process.env.DUST3D_EXE || DEFAULT_EXE);
    if (!existsSync(exePath)) {
        throw new Error(
            `未找到 Dust3D 可执行文件：${exePath}。请安装 Dust3D v1.1.6 到该目录，或用 --exe / DUST3D_EXE 指定。`,
        );
    }

    const timeoutSeconds = Number(args.timeout);
    if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
        throw new Error(`--timeout 必须是正数，当前为：${args.timeout}`);
    }

    return { inputKey, inputPath, outPath, exePath, timeoutSeconds:numericSafe(timeoutSeconds) };
}

/** 把数字转为整数秒（至少 1 秒）。 */
function numericSafe(value) {
    return Math.max(1, Math.round(value));
}

/**
 * 调用 Dust3D 批量模式导出：在临时目录作为 cwd 运行，结束后清理临时目录与日志。
 * @param {object} options 已校验的参数
 * @returns {Promise<number>} 子进程退出码
 */
function runDust3D({ inputKey, inputPath, outPath, exePath, timeoutSeconds, color }) {
    const cliArgs = [];
    if (inputKey === "xml") cliArgs.push("-paste-xml", inputPath);
    else cliArgs.push(inputPath);
    cliArgs.push("-output", outPath);
    if (color !== undefined) cliArgs.push("-toggle-color", String(color));

    return new Promise(async (resolve, reject) => {
        await mkdir(path.dirname(outPath), { recursive: true });
        const tempCwd = await mkdtemp(path.join(os.tmpdir(), "qgs-dust3d-"));
        const child = spawn(exePath, cliArgs, { cwd: tempCwd, stdio: "inherit" });
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill();
        }, timeoutSeconds * 1000);
        const finish = async (code, error) => {
            clearTimeout(timer);
            await rm(tempCwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
            if (timedOut) reject(new Error(`Dust3D 批量导出超时（${timeoutSeconds} 秒），已终止子进程`));
            else if (error) reject(new Error(`启动 Dust3D 失败：${error.message}`));
            else resolve(code ?? 1);
        };
        child.on("error", (error) => finish(1, error));
        child.on("close", (code) => finish(code, null));
    });
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        console.log(USAGE);
        return;
    }
    const options = await validate(args);
    const code = await runDust3D({ ...options, color: args.color });
    if (code !== 0) {
        process.exitCode = code;
        return;
    }
    const outStat = await stat(options.outPath).catch(() => null);
    if (!outStat || outStat.size <= 0) {
        throw new Error(`Dust3D 退出码为 0，但未生成有效输出文件：${options.outPath}`);
    }
    console.log(`已导出：${options.outPath}（${outStat.size} bytes）`);
}

main().catch((error) => {
    console.error(`错误：${error.message}`);
    process.exitCode = 1;
});
