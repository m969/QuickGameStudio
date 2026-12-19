#!/usr/bin/env node
/**
 * Tools/Cli/ComfyUI/gen_image.mjs —— 本地 ComfyUI 文生图命令行入口（MOSS / SD 双引擎）。
 *
 * 定位：不依赖桌面界面，直接调用本机已启动的 ComfyUI HTTP API 生成一张图片并保存到 --out。
 *       默认走本地 MOSS-Image 工作流（质量高），可用 --engine sd 切到传统 checkpoint 文生图。
 *       本目录不存放游戏资产；按仓库规则 R-005，产物应写到目标游戏工程内的固定子目录
 *       （例如 GamePrograms/<工程>/assets/generated/xxx.png），路径通过 --out 显式传入。
 *
 * 用法：
 *   node gen_image.mjs --prompt "<正向提示词>" --out <目标工程>/assets/generated/xxx.png
 *        [--preset turnaround|front-view|tile-texture|prop-texture|pixel-item|pixel-character] [--engine moss|sd|qwen]
 *        [--negative-prompt "..."] [--width 1024] [--height 1024] [--seed 42]
 *        [--steps 25] [--cfg 2.5] [--sampler er_sde] [--scheduler simple]
 *        [--unet <moss unet>] [--clip <text encoder>] [--vae <vae>]
 *        [--server 127.0.0.1:8188] [--timeout 600]
 *
 * 引擎默认值：
 *   moss（默认）：1024x1024 / cfg 2.5 / er_sde / simple，模型 moss_image_sft_int8_convrot + qwen3.5_9b_w4a8_gptq + flux2-vae_small
 *   sd          ：512x768  / cfg 7   / euler   / normal，模型 --model 指定的 checkpoint（默认 revAnimated_v2Rebirth.safetensors）
 *   qwen        ：1024x1024 / cfg 2.5 / euler   / simple，Qwen-Image 2.1 纯文生图（方图，宽高须相等且为 32 的倍数）
 *
 * 输入：--prompt 或 --prompt-file（二选一），以及可选的引擎 / 模型 / 尺寸 / 采样参数。
 * 输出：--out 指定的 PNG 文件（父目录不存在时自动创建），控制台打印任务 ID 与文件路径。
 *       任--preset 时额外把提示词 / 负向词 / 种子 / 模型 / 尺寸记录到同目录的 `<输出名>.prompt.txt`，
 *       便于把参考图 / 像素底图的生成参数写进工程文档复现。
 * 副作用：向 localhost ComfyUI 提交一次生成任务（PreviewImage 会在 ComfyUI 临时目录产生临时图）；
 *         preset 模式多写一个 `.prompt.txt` 旁注文件；ComfyUI 需事先启动，否则报错退出。
 *
 * 退出码：0 成功 / 1 参数或调用错误。
 */
import { readFile, writeFile } from "node:fs/promises";
import {
    DEFAULT_ENGINE,
    DEFAULT_SERVER,
    ENGINES,
    MOSS_DEFAULTS,
    SD_DEFAULTS,
    generateText2Img,
} from "./comfy_client.mjs";

const USAGE = `用法：
  node gen_image.mjs --prompt "<正向提示词>" --out <file.png>
       [--preset turnaround|front-view|tile-texture|prop-texture|pixel-item|pixel-character] [--engine moss|sd] [--prompt-file <file.txt>] [--model <ckpt.safetensors>]
       [--negative-prompt "..."] [--width 1024] [--height 1024] [--seed 42]
       [--steps 25] [--cfg 2.5] [--sampler er_sde] [--scheduler simple]
       [--unet <moss unet>] [--clip <text encoder>] [--vae <vae>]
       [--server 127.0.0.1:8188] [--timeout 600]

说明：
  默认引擎为 moss（MOSS-Image，1024x1024 / cfg 2.5 / er_sde / simple）；
  --engine sd 使用传统 checkpoint（--model 指定，默认 revAnimated_v2Rebirth.safetensors）；
  --engine qwen 使用 Qwen-Image 2.1 纯文生图（1024x1024 / cfg 2.5 / euler / simple，仅支持方图，宽高须相等且为 32 的倍数）。
  --prompt-file 优先级高于 --prompt；--seed -1 表示随机种子；
  --preset 可选提示词预设（--prompt 只写对象描述，并自动写 <输出名>.prompt.txt 记录参数）：
    turnaround      ：低模三视图参考图（MOSS，1024x576，正交三视角 / 同比例 / 对齐 / 浅灰底），给 Dust3D 与人工参考；
    front-view      ：单主体正面全身参考图（MOSS，1024x1024，单视角 / 居中 / 浅灰底 / 无多视图排版），给混元 3D 2.1 图生 3D 用；
    tile-texture    ：无缝地表 / 材质贴图参考（MOSS，1024x1024，俯视正交 / 均匀光 / 无阴影 / 无物件 / 无网格）；
    prop-texture    ：俯视场景物件 / 表面贴图参考（MOSS，1024x1024，单个居中 / 均匀光 / 无透视，如圆形石台）；
    pixel-item      ：16x16 像素小件底图（Qwen 2.1 文生图，1024x1024；--engine moss 可覆盖；--engine sd 覆盖时默认 512x512）；
    pixel-character ：32/48 像素角色底图（Qwen 2.1 文生图，1024x1024；--engine moss 可覆盖；--engine sd 覆盖时默认 512x512；
                      48x48 角色可在 --prompt 里补 "48x48 sprite"）。
  --out 应显式指向目标游戏工程内的文件（如 GamePrograms/<工程>/assets/generated/hero.png）。
  抠透明底素材请改用 gen_cutout.mjs（Qwen-Image 2.1）。`;

/**
 * 提示词预设：把常用素材场景的模板写进工具，避免每次手写长提示词出错。
 * prefix 为固定造型约束，用户 --prompt 作为对象描述拼在后面。
 */
const PRESETS = {
    turnaround: {
        engine: "moss",
        width: 1024,
        height: 576,
        prefix:
            "low poly game asset turnaround reference sheet, orthographic three-view: front view facing forward, side view facing right, back view arranged side by side, same height and proportions, aligned head and feet height, no perspective, full body, neutral pose, plain light gray background, flat even lighting, clean silhouette, no text, no labels, no grid",
    },
    "front-view": {
        engine: "moss",
        width: 1024,
        height: 1024,
        prefix:
            "single character full-body front view reference, character facing directly forward, centered in frame, whole body visible from head to toe with margin, neutral standing pose, arms relaxed at sides, plain solid light gray background, flat even lighting, clean silhouette, game character concept art, no perspective distortion, no text, no labels, no watermark, no grid, no border, one character only, not a turnaround, no side view, no back view",
        negativeExtra:
            "multiple characters, three views, turnaround sheet, side view, back view, cropped head, cropped feet, cut off, close-up, portrait only, dynamic perspective, text, letters, labels, watermark, signature, frame, border, grid lines, split panels, collage, background scenery",
    },
    "tile-texture": {
        engine: "moss",
        width: 1024,
        height: 1024,
        prefix:
            "seamless tileable game terrain or surface texture, top-down orthographic view, full-frame flat material, stylized hand-painted game art, even diffuse lighting, no directional shadows, no lighting gradients at edges, no objects, no text, no labels, no watermark, no border, no frame, no grid",
        negativeExtra:
            "perspective, horizon, sky, directional shadows, vignette, spotlight, depth of field, objects, characters, text, letters, labels, watermark, signature, frame, border, grid lines, multiple panels, collage",
    },
    "prop-texture": {
        engine: "moss",
        width: 1024,
        height: 1024,
        prefix:
            "top-down orthographic game surface or prop texture reference, single centered design filling the frame, stylized hand-painted game art, even diffuse lighting, no directional shadows, no perspective, no text, no labels, no watermark, no border, no frame",
        negativeExtra:
            "perspective, angled view, horizon, sky, directional shadows, text, letters, labels, watermark, signature, frame, border, grid lines, multiple panels, collage",
    },
    "pixel-item": {
        engine: "qwen",
        // 仅当显式 --engine sd 覆盖时生效的 SD 像素 sprite 模型与尺寸
        model: "pixelArtDiffusionXL_spriteShaper.safetensors",
        width: 1024,
        height: 1024,
        sdWidth: 512,
        sdHeight: 512,
        prefix:
            "pixel art game item icon sprite, single object centered, intended for 16x16 pixel grid, crisp hard-edged pixels, limited palette of 12-16 colors, bold dark outline, flat plain white background, clean silhouette, front view, no anti-aliasing, no text, no watermark, no frame, no border",
        negativeExtra:
            "anti-aliasing, smooth gradients, blurry edges, 3d render, realistic, photo, multiple objects, multiple views, text, watermark, frame, border",
    },
    "pixel-character": {
        engine: "qwen",
        model: "pixelArtDiffusionXL_spriteShaper.safetensors",
        width: 1024,
        height: 1024,
        sdWidth: 512,
        sdHeight: 512,
        prefix:
            "pixel art game character sprite, single character centered, full body, intended for 32x32 pixel grid, chunky visible pixel blocks, crisp hard-edged pixels, limited palette of 16 colors, bold dark outline, flat plain white background, clean silhouette, front view, no anti-aliasing, no text, no watermark, no frame, no border",
        negativeExtra:
            "anti-aliasing, smooth gradients, blurry edges, 3d render, realistic, photo, multiple characters, multiple views, cropped body, text, watermark, frame, border",
    },
};

/** 同时接受长参数与原有 Python 脚本的短参数，统一映射到内部字段名。 */
const FLAGS = {
    "--server": "server",
    "--engine": "engine",
    "--model": "model",
    "-m": "model",
    "--unet": "unet",
    "--clip": "clip",
    "--vae": "vae",
    "--prompt": "prompt",
    "-p": "prompt",
    "--prompt-file": "promptFile",
    "--preset": "preset",
    "--negative-prompt": "negativePrompt",
    "-n": "negativePrompt",
    "--width": "width",
    "-W": "width",
    "--height": "height",
    "-H": "height",
    "--seed": "seed",
    "-s": "seed",
    "--steps": "steps",
    "--cfg": "cfg",
    "--sampler": "sampler",
    "--scheduler": "scheduler",
    "--out": "out",
    "--timeout": "timeout",
};

/**
 * 解析命令行参数；未知参数与缺少取值的参数直接抛错，避免拼错时静默忽略。
 * 数值型参数保留原始字符串，未显式传入的项保持 undefined，便于按引擎选默认值。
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
    if (!args.out) throw new Error("缺少 --out（请显式指定目标工程内的输出文件路径）");

    const preset = args.preset ? PRESETS[args.preset] : undefined;
    if (args.preset && !preset) {
        throw new Error(`未知 preset：${args.preset}（可选：${Object.keys(PRESETS).join(" / ")}）`);
    }

    const engine = args.engine ?? preset?.engine ?? DEFAULT_ENGINE;
    if (!ENGINES.includes(engine)) throw new Error(`未知引擎：${engine}（可选：${ENGINES.join(" / ")}）`);
    const defaults = engine === "moss" ? MOSS_DEFAULTS : SD_DEFAULTS;

    let prompt = args.prompt;
    if (args.promptFile) prompt = (await readFile(args.promptFile, "utf8")).trim();
    if (!prompt) throw new Error("缺少提示词：请提供 --prompt 或 --prompt-file");
    if (preset) prompt = `${preset.prefix}, ${prompt}`;

    const negativePrompt =
        args.negativePrompt ?? [defaults.negativePrompt, preset?.negativeExtra].filter(Boolean).join(", ");
    // 预设的 SD 覆盖尺寸：显式 --engine sd 时像素预设用 512x512 基准（可用 --width/--height 再覆盖）
    const presetWidth = preset ? (engine === "sd" ? preset.sdWidth ?? preset.width : preset.width) : undefined;
    const presetHeight = preset ? (engine === "sd" ? preset.sdHeight ?? preset.height : preset.height) : undefined;
    const width = toNumber(args.width ?? presetWidth ?? defaults.width, "--width");
    const height = toNumber(args.height ?? presetHeight ?? defaults.height, "--height");
    const seed = toNumber(args.seed ?? defaults.seed, "--seed");
    const steps = toNumber(args.steps ?? defaults.steps, "--steps");
    const cfg = toNumber(args.cfg ?? defaults.cfg, "--cfg");
    const sampler = args.sampler ?? defaults.sampler;
    const scheduler = args.scheduler ?? defaults.scheduler;

    console.error(`正在生成图片（引擎：${engine}，首次加载模型可能需要数十秒）...`);
    const result = await generateText2Img({
        engine,
        server: args.server,
        model: args.model ?? (engine === "sd" ? preset?.model : undefined),
        unet: args.unet,
        clip: args.clip,
        vae: args.vae,
        prompt,
        negativePrompt,
        width,
        height,
        seed,
        steps,
        cfg,
        sampler,
        scheduler,
        outPath: args.out,
        timeoutMs: toNumber(args.timeout, "--timeout") * 1000,
        onProgress: (elapsedMs) => {
            if (elapsedMs > 0 && elapsedMs % 10000 < 1000) console.error(`  等待中 ${Math.round(elapsedMs / 1000)} 秒...`);
        },
    });

    console.log(`引擎: ${result.engine} | Prompt ID: ${result.promptId}`);
    console.log(`模型: ${result.model} | 尺寸: ${result.width}x${result.height} | 种子: ${result.seed}`);
    console.log(`已保存: ${result.outPath}`);

    if (preset) {
        const recordPath = result.outPath.replace(/\.[^.\\/]+$/, "") + ".prompt.txt";
        const record = [
            `时间: ${new Date().toISOString()}`,
            `预设: ${args.preset}`,
            `引擎: ${result.engine}`,
            `模型: ${result.model}`,
            `尺寸: ${result.width}x${result.height}`,
            `种子: ${result.seed}`,
            `采样: steps=${steps} cfg=${cfg} sampler=${sampler} scheduler=${scheduler}`,
            `负向提示词:`,
            negativePrompt,
            `提示词:`,
            prompt,
            "",
        ].join("\n");
        await writeFile(recordPath, record, "utf8");
        console.log(`提示词记录: ${recordPath}`);
    }
}

main().catch((error) => {
    console.error(`错误：${error.message}`);
    process.exitCode = 1;
});
