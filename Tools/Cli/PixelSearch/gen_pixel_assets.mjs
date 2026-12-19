#!/usr/bin/env node
/**
 * Tools/Cli/PixelSearch/gen_pixel_assets.mjs —— Pixel Search（pixel-search-zh）本地像素图检索包装器。
 *
 * 定位：本机已安装的 pixel-search-zh skill（默认 `~/.agents/skills/pixel-search-zh`）提供本地
 *       140 万张 CC0 16×16 像素图（Pixel Art Atlas 1.4M）的中文 / 英文语义搜索与 PNG 导出；
 *       本脚本把它的 `scripts/pixel.ts` 包装成仓库内的命令行入口，按仓库规则强制要求
 *       `--out` 显式指定输出目录（通常指向目标游戏工程内），避免把游戏资产默认写进工具目录。
 *       上游 skill 与图库数据（约 188MB）安装在本机用户技能目录，不复制进本仓库。
 *
 * 用法：
 *   node gen_pixel_assets.mjs search "<查询>" [--n 24] [--scale 8] [--bg "#ffffff"] --out <目录> [--data <图库目录>]
 *   node gen_pixel_assets.mjs kit "<道具1,道具2,...>" [--each 4] [--scale 8] [--bg "#ffffff"] --out <目录>
 *   node gen_pixel_assets.mjs pick "<编号1,编号2,...>" [--cols 8] [--scale 8] [--bg "#ffffff"] --out <目录>
 *   node gen_pixel_assets.mjs show <编号> [--scale 8] [--bg "#ffffff"] --out <目录>
 *
 * 输入：上游 pixel.ts 的四个子命令与参数（search / kit / pick / show），以及必须显式给出的 `--out`；
 *       可通过环境变量 PIXEL_SEARCH_SKILL_DIR 覆盖 skill 目录，通过 --data 或 PIXEL_SEARCH_DATA 指定图库数据目录。
 * 输出：`--out` 目录下的放大 PNG（单张 / sheet.png / kit.png / pick.png）与 result.json；
 *       控制台原样透传上游脚本的日志。
 * 副作用：启动一个 Node 子进程执行上游 TypeScript 脚本（Node ≥ 22.6 原生类型擦除，无需 npm install）；
 *         仅写 `--out` 指定目录；无网络请求（图库数据已在本地）。
 *
 * 退出码：0 成功 / 1 参数、环境或 skill 缺失错误 / 其它透传上游 pixel.ts 的退出码。
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** 默认安装位置：本机用户技能目录下的 pixel-search-zh（pi / Claude 等技能目录约定）。 */
const DEFAULT_SKILL_DIR = path.join(os.homedir(), ".agents", "skills", "pixel-search-zh");

/** 命令行用法说明（透传上游参数；强调 --out 必填）。 */
const USAGE = `用法：
  node gen_pixel_assets.mjs search "<查询>" [--n 24] [--scale 8] [--bg "#ffffff"] --out <目录> [--data <图库目录>]
  node gen_pixel_assets.mjs kit "<道具1,道具2,...>" [--each 4] [--scale 8] [--bg "#ffffff"] --out <目录>
  node gen_pixel_assets.mjs pick "<编号1,编号2,...>" [--cols 8] [--scale 8] [--bg "#ffffff"] --out <目录>
  node gen_pixel_assets.mjs show <编号> [--scale 8] [--bg "#ffffff"] --out <目录>

说明：
  --out 必填，应显式指向目标游戏工程内的输出目录（如 GamePrograms/<工程>/assets/pixel-out）。
  skill 默认目录：${DEFAULT_SKILL_DIR}，可用环境变量 PIXEL_SEARCH_SKILL_DIR 覆盖。
  首次使用前需安装上游 skill：git clone --depth 1 https://github.com/nativejie/pixel-search-zh.git "<skill 目录>"`;

/**
 * 校验上游参数：必须包含至少一个子命令，并且显式提供带取值的 `--out`。
 * 上游脚本也接受额外参数，这里只做仓库规则要求的最小校验，其余原样透传。
 *
 * @param {string[]} argv 传给包装器的参数数组（不含 node 与脚本名）
 * @returns {{help: boolean}} 校验结果；help 为 true 表示只打印用法
 */
function validateArgs(argv) {
    if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) return { help: true };
    const outIndex = argv.indexOf("--out");
    if (outIndex < 0) {
        throw new Error("缺少 --out（请显式指定目标工程内的输出目录，如 GamePrograms/<工程>/assets/pixel-out）");
    }
    const outValue = argv[outIndex + 1];
    if (!outValue || outValue.startsWith("--")) {
        throw new Error("参数 --out 缺少输出目录取值");
    }
    return { help: false };
}

/** 定位已安装的 skill 目录与上游脚本；缺失时给出明确的安装命令。 */
function resolveSkill() {
    const skillDir = path.resolve(process.env.PIXEL_SEARCH_SKILL_DIR || DEFAULT_SKILL_DIR);
    const scriptPath = path.join(skillDir, "scripts", "pixel.ts");
    if (!existsSync(scriptPath)) {
        throw new Error(
            `未找到 pixel-search-zh skill：${scriptPath}。请先安装上游 skill：` +
                `git clone --depth 1 https://github.com/nativejie/pixel-search-zh.git "${skillDir}"`,
        );
    }
    return { skillDir, scriptPath };
}

/**
 * 启动上游 pixel.ts 并把退出码透传回当前进程。
 * @param {string} scriptPath 上游 pixel.ts 绝对路径
 * @param {string[]} args 透传给 pixel.ts 的参数
 * @returns {Promise<number>} 子进程退出码
 */
function runUpstream(scriptPath, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [scriptPath, ...args], { stdio: "inherit" });
        child.on("error", (error) => reject(new Error(`启动 pixel.ts 失败：${error.message}`)));
        child.on("exit", (code) => resolve(code ?? 1));
    });
}

async function main() {
    const args = process.argv.slice(2);
    const { help } = validateArgs(args);
    if (help) {
        console.log(USAGE);
        return;
    }
    const { scriptPath } = resolveSkill();
    const code = await runUpstream(scriptPath, args);
    if (code !== 0) process.exitCode = code;
}

main().catch((error) => {
    console.error(`错误：${error.message}`);
    process.exitCode = 1;
});
