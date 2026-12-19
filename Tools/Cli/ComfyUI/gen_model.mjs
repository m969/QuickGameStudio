#!/usr/bin/env node
/**
 * Tools/Cli/ComfyUI/gen_model.mjs —— 本地 ComfyUI 混元 3D 2.1 图生 3D 命令行入口。
 *
 * 定位：上传一张参考图到 ComfyUI/input，先用 ComfyUI 原生 Hunyuan3Dv2 节点生成白模 GLB，
 *       再用自定义节点 ComfyUI-Hunyuan3d-2-1（Hy3D21LoadMesh / Hy3DMultiViewsGenerator /
 *       Hy3DBakeMultiViews / Hy3DInPaint）做多视图 PBR 贴图（albedo + metallic-roughness），
 *       最终把带贴图 GLB 写到 --out。`--no-paint` 只出白模。
 *       本目录不存放游戏资产；产物通过 --out 显式写到目标游戏工程内固定目录（仓库规则 R-005）。
 *
 * 用法：
 *   node gen_model.mjs --input <参考图.png> --out <目标工程>/public/models/xxx.glb
 *        [--model <checkpoint>] [--resolution 4096] [--octree-resolution 256] [--steps 30] [--cfg 5.0]
 *        [--sampler euler] [--scheduler normal] [--seed 42]
 *        [--no-paint] [--paint-steps 10] [--paint-guidance 3.0]
 *        [--view-size 768] [--texture-size 1024] [--unwrap-mesh]
 *        [--comfy-dir <ComfyUI 目录>]
 *        [--server 127.0.0.1:8188] [--timeout 1800]
 *
 * 输入：--input 指定的参考图（单主体正面全身图；建议 MOSS `--preset front-view` 生成的纯色底正面图，不要用并排三视图）。
 * 输出：--out 指定的 GLB 文件（父目录不存在时自动创建），控制台打印阶段任务 ID 与文件路径。
 * 副作用：参考图复制到 ComfyUI/input；向 localhost ComfyUI 提交白模与贴图任务（会调用 /free 释放显存），
 *         白模 GLB 与贴图临时 GLB / 贴图写在本机 ComfyUI/output 下；ComfyUI 需事先启动。
 *
 * 退出码：0 成功 / 1 参数或调用错误。
 */
import {
    DEFAULT_SERVER,
    HUNYUAN3D_DEFAULTS,
    generateModel3D,
} from "./comfy_client.mjs";

const USAGE = `用法：
  node gen_model.mjs --input <参考图.png> --out <输出.glb>
       [--model hunyuan_3d_v2.1.safetensors] [--resolution 4096] [--octree-resolution 256] [--steps 30] [--cfg 5.0]
       [--sampler euler] [--scheduler normal] [--seed 42]
       [--no-paint] [--paint-steps 10] [--paint-guidance 3.0]
       [--view-size 768] [--texture-size 1024] [--unwrap-mesh]
       [--comfy-dir <ComfyUI 目录>]
       [--server 127.0.0.1:8188] [--timeout 1800]

说明：
  两步工作流：① 原生 Hunyuan3Dv2 节点把参考图生成白模 GLB；
             ② 自定义节点 ComfyUI-Hunyuan3d-2-1 做多视图 PBR 贴图并导出带贴图 GLB。
  --no-paint 只生成白模并直接保存（不做 PBR 贴图）；--seed -1 表示随机种子；
  --octree-resolution 为白模体素网格分辨率（默认 256）：降到 160~192 可显著减少三角面与 PBR 的 UV 展开耗时（约 1~3 分钟）；
  --comfy-dir 缺省读环境变量 COMFYUI_DIR，再缺省 ${HUNYUAN3D_DEFAULTS.comfyDir}；
  --out 应显式指向目标游戏工程内的文件（如 GamePrograms/<工程>/public/models/hero.glb）。`;

/** 布尔开关：出现即生效（可带取值 false/true，如 `--no-paint`）。 */
const BOOLEAN_FLAGS = {
    "--no-paint": ["paint", false],
    "--unwrap-mesh": ["unwrapMesh", true],
};

/** 取值参数映射：同时支持长参数与短参数。 */
const FLAGS = {
    "--server": "server",
    "--input": "input",
    "-i": "input",
    "--out": "out",
    "-o": "out",
    "--model": "model",
    "-m": "model",
    "--resolution": "resolution",
    "--octree-resolution": "octreeResolution",
    "--steps": "steps",
    "--cfg": "cfg",
    "--sampler": "sampler",
    "--scheduler": "scheduler",
    "--seed": "seed",
    "-s": "seed",
    "--paint-steps": "paintSteps",
    "--paint-guidance": "paintGuidanceScale",
    "--view-size": "viewSize",
    "--texture-size": "textureSize",
    "--comfy-dir": "comfyDir",
    "--timeout": "timeout",
};

/**
 * 解析命令行参数；未知参数与缺少取值的参数直接抛错，避免拼错时静默忽略。
 * @param {string[]} argv 进程参数（不含 node 与脚本名）
 */
function parseArgs(argv) {
    const args = { server: DEFAULT_SERVER, timeout: 1800 };
    for (let i = 0; i < argv.length; i += 1) {
        const flag = argv[i];
        if (flag === "--help" || flag === "-h") {
            args.help = true;
            continue;
        }
        const bool = BOOLEAN_FLAGS[flag];
        if (bool) {
            args[bool[0]] = bool[1];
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
    if (!args.input) throw new Error("缺少 --input（请显式指定参考图）");
    if (!args.out) throw new Error("缺少 --out（请显式指定目标工程内的输出 GLB 路径）");

    const paint = args.paint ?? true;
    console.error(
        paint
            ? `正在生成 3D 模型（混元 3D 2.1：白模 → PBR 贴图，参考图：${args.input}）...`
            : `正在生成 3D 白模（混元 3D 2.1，--no-paint，参考图：${args.input}）...`,
    );
    const result = await generateModel3D({
        server: args.server,
        inputPath: args.input,
        outPath: args.out,
        model: args.model ?? HUNYUAN3D_DEFAULTS.model,
        resolution: toNumber(args.resolution ?? HUNYUAN3D_DEFAULTS.resolution, "--resolution"),
        octreeResolution: toNumber(
            args.octreeResolution ?? HUNYUAN3D_DEFAULTS.octreeResolution,
            "--octree-resolution",
        ),
        steps: toNumber(args.steps ?? HUNYUAN3D_DEFAULTS.steps, "--steps"),
        cfg: toNumber(args.cfg ?? HUNYUAN3D_DEFAULTS.cfg, "--cfg"),
        sampler: args.sampler ?? HUNYUAN3D_DEFAULTS.sampler,
        scheduler: args.scheduler ?? HUNYUAN3D_DEFAULTS.scheduler,
        seed: toNumber(args.seed ?? HUNYUAN3D_DEFAULTS.seed, "--seed"),
        paint,
        paintSteps: toNumber(args.paintSteps ?? HUNYUAN3D_DEFAULTS.paintSteps, "--paint-steps"),
        paintGuidanceScale: toNumber(
            args.paintGuidanceScale ?? HUNYUAN3D_DEFAULTS.paintGuidanceScale,
            "--paint-guidance",
        ),
        viewSize: toNumber(args.viewSize ?? HUNYUAN3D_DEFAULTS.viewSize, "--view-size"),
        textureSize: toNumber(args.textureSize ?? HUNYUAN3D_DEFAULTS.textureSize, "--texture-size"),
        unwrapMesh: args.unwrapMesh ?? HUNYUAN3D_DEFAULTS.unwrapMesh,
        comfyDir: args.comfyDir ?? HUNYUAN3D_DEFAULTS.comfyDir,
        timeoutMs: toNumber(args.timeout, "--timeout") * 1000,
        onProgress: (elapsedMs) => {
            if (elapsedMs > 0 && elapsedMs % 10000 < 2000) {
                console.error(`  等待中 ${Math.round(elapsedMs / 1000)} 秒...`);
            }
        },
    });

    console.log(`引擎: ${result.engine} | 白模 Prompt ID: ${result.geometryPromptId}`);
    console.log(
        `模型: ${result.model} | 分辨率: ${result.resolution} | 体素: ${result.octreeResolution} | 步数: ${result.steps} | CFG: ${result.cfg} | 种子: ${result.seed}`,
    );
    if (result.paint) {
        console.log(
            `贴图: PBR 多视图 | Prompt ID: ${result.paintPromptId} | steps=${result.paintSteps} guidance=${result.paintGuidanceScale} view=${result.viewSize} texture=${result.textureSize}`,
        );
    } else {
        console.log("贴图: 跳过（--no-paint，仅输出白模）");
    }
    console.log(`已保存: ${result.outPath}（${result.bytes} 字节）`);
}

main().catch((error) => {
    console.error(`错误：${error.message}`);
    process.exitCode = 1;
});
