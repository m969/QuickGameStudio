#!/usr/bin/env node
/**
 * Tools/Cli/ComfyUI/gen_cutout.mjs —— 本地 ComfyUI Qwen-Image 2.1 抠图命令行入口。
 *
 * 定位：把一张本地源图上传到 ComfyUI/input，用 Qwen-Image 2.1 图生图工作流（TextEncodeQwenImage21）
 *       去掉背景并输出透明底 RGBA PNG 到 --out。属于生成式重绘，不是像素级精确蒙版；
 *       需要原图主体形状 / 颜色尽量保留时，可在 --prompt 里强调保持主体不变。
 *       本目录不存放游戏资产；产物通过 --out 显式写到目标游戏工程内固定目录（仓库规则 R-005）。
 *
 * 用法：
 *   node gen_cutout.mjs --input <源图.png> --out <目标工程>/assets/generated/xxx.png
 *        [--prompt "<去背景指令>"] [--negative-prompt "..."]
 *        [--resolution 1024] [--seed 42] [--steps 25] [--cfg 1.0]
 *        [--sampler euler] [--scheduler simple]
 *        [--unet <qwen unet>] [--clip <text encoder>] [--vae <vae>]
 *        [--server 127.0.0.1:8188] [--timeout 600]
 *
 * 默认工作流：UNETLoader(qwen_image_2.1_int8_convrot) + CLIPLoader(qwen3vl_8b_int8_convrot, qwen_image)
 *             + VAELoader(qwen_image_2.1_vae_bf16) + LoadImage + TextEncodeQwenImage21
 *             + QwenImage21Cache + KSampler(cfg 1.0 / euler / simple / 25 步) + VAEDecode(RGBA) + PreviewImage。
 *
 * 输入：--input 指定的源图（png / jpg 等 ComfyUI 可读格式）；可选编辑指令与采样参数。
 * 输出：--out 指定的透明底 PNG（父目录不存在时自动创建），控制台打印任务 ID 与文件路径。
 * 副作用：源图会被复制到 ComfyUI/input；提交一次 ComfyUI 任务；ComfyUI 需事先启动。
 *
 * 退出码：0 成功 / 1 参数或调用错误。
 */
import { readFile } from "node:fs/promises";
import {
    DEFAULT_SERVER,
    QWEN_CUTOUT_DEFAULTS,
    generateCutout,
} from "./comfy_client.mjs";

const USAGE = `用法：
  node gen_cutout.mjs --input <源图.png> --out <输出.png>
       [--prompt "<去背景指令>"] [--negative-prompt "..."]
       [--resolution 1024] [--seed 42] [--steps 25] [--cfg 1.0]
       [--sampler euler] [--scheduler simple]
       [--unet <qwen unet>] [--clip <text encoder>] [--vae <vae>]
       [--server 127.0.0.1:8188] [--timeout 600]

说明：
  使用 Qwen-Image 2.1 图生图去背景，输出 RGBA 透明底 PNG；
  --resolution 为参考图工作分辨率（32 的倍数，默认 1024；0 保持原尺寸取整）；
  --out 应显式指向目标游戏工程内的文件（如 GamePrograms/<工程>/assets/generated/hero-cutout.png）。`;

/** 参数字段映射：同时支持长参数与短参数。 */
const FLAGS = {
    "--server": "server",
    "--input": "input",
    "-i": "input",
    "--out": "out",
    "-o": "out",
    "--prompt": "prompt",
    "-p": "prompt",
    "--prompt-file": "promptFile",
    "--negative-prompt": "negativePrompt",
    "-n": "negativePrompt",
    "--resolution": "resolution",
    "--seed": "seed",
    "-s": "seed",
    "--steps": "steps",
    "--cfg": "cfg",
    "--sampler": "sampler",
    "--scheduler": "scheduler",
    "--unet": "unet",
    "--clip": "clip",
    "--vae": "vae",
    "--timeout": "timeout",
};

/**
 * 解析命令行参数；未知参数与缺少取值的参数直接抛错，避免拼错时静默忽略。
 * @param {string[]} argv 进程参数（不含 node 与脚本名）
 */
function parseArgs(argv) {
    const args = { server: DEFAULT_SERVER, timeout: 600 };
    for (let i = 0; i < argv.length; i += 1) {
        const flag = argv[i];
        if (flag === "--help" || flag === "-h") {
            args.help = true;
            continue;
        }
        const key = FLAGS[flag];
        if (!key) throw new Error(`未知参数：${flag}`);
        const value = argv[i + 1];
        if (value === undefined || (value.startsWith("--") && value !== "-1")) {
            throw new Error(`参数 ${flag} 缺少取值`);
        }
        args[key] = value;
        i += 1;
    }
    return args;
}

/** 把数值型字符串参数转为 Number，并在非法时给出明确的参数名。 */
function toNumber(value, name) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) throw new Error(`参数 ${name} 必须是数字，当前为：${value}`);
    return parsed;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        console.log(USAGE);
        return;
    }
    if (!args.input) throw new Error("缺少 --input（请显式指定待抠图的源图片）");
    if (!args.out) throw new Error("缺少 --out（请显式指定目标工程内的输出 PNG 路径）");

    let promptText = args.prompt;
    if (args.promptFile) promptText = (await readFile(args.promptFile, "utf8")).trim();
    if (args.promptFile && !promptText) throw new Error("--prompt-file 内容为空");

    console.error(`正在抠图（Qwen-Image 2.1，源图：${args.input}）...`);
    const result = await generateCutout({
        server: args.server,
        inputPath: args.input,
        outPath: args.out,
        prompt: promptText ?? QWEN_CUTOUT_DEFAULTS.prompt,
        negativePrompt: args.negativePrompt ?? QWEN_CUTOUT_DEFAULTS.negativePrompt,
        resolution: toNumber(args.resolution ?? QWEN_CUTOUT_DEFAULTS.resolution, "--resolution"),
        seed: toNumber(args.seed ?? QWEN_CUTOUT_DEFAULTS.seed, "--seed"),
        steps: toNumber(args.steps ?? QWEN_CUTOUT_DEFAULTS.steps, "--steps"),
        cfg: toNumber(args.cfg ?? QWEN_CUTOUT_DEFAULTS.cfg, "--cfg"),
        sampler: args.sampler ?? QWEN_CUTOUT_DEFAULTS.sampler,
        scheduler: args.scheduler ?? QWEN_CUTOUT_DEFAULTS.scheduler,
        unet: args.unet,
        clip: args.clip,
        vae: args.vae,
        timeoutMs: toNumber(args.timeout, "--timeout") * 1000,
        onProgress: (elapsedMs) => {
            if (elapsedMs > 0 && elapsedMs % 10000 < 1000) console.error(`  等待中 ${Math.round(elapsedMs / 1000)} 秒...`);
        },
    });

    console.log(`引擎: ${result.engine} | Prompt ID: ${result.promptId}`);
    console.log(`模型: ${result.model} | 参考图: ${result.imageRef} | 分辨率: ${result.resolution} | 种子: ${result.seed}`);
    console.log(`已保存: ${result.outPath}`);
}

main().catch((error) => {
    console.error(`错误：${error.message}`);
    process.exitCode = 1;
});
