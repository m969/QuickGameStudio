/**
 * Tools/Cli/ComfyUI/comfy_client.mjs —— 本地 ComfyUI HTTP API 封装。
 *
 * 定位：给 gen_image.mjs（文生图 CLI）、gen_cutout.mjs（抠图 CLI）与 comfyui_mcp.mjs（stdio MCP 服务器）
 *       共用的纯 Node 客户端，只依赖 Node 22 内置的 fetch / fs / crypto，不需要 npm 依赖，也不启动 ComfyUI 进程。
 *       目标服务器由参数或环境变量 COMFYUI_SERVER 显式传入，默认 http://127.0.0.1:8188。
 *
 * 支持五条本地工作流（均通过 ComfyUI HTTP API 提交，输出写到显式指定的 outPath）：
 *   1. moss 生图（默认）：MOSS-Image diffusion model + qwen3.5 文本编码器 + flux2-vae_small，
 *      节点 UNETLoader / CLIPLoader(moss_image) / VAELoader / EmptyFlux2LatentImage / KSampler(er_sde, cfg 2.5)。
 *   2. sd 生图：传统 checkpoint 文生图（CheckpointLoaderSimple + EmptyLatentImage + KSampler）。
 *   3. qwen 文生图：Qwen-Image 2.1 纯文生图（TextEncodeQwenImage21 不接参考图，仅方图 resolution，cfg 2.5 / euler / simple）。
 *   4. qwen 抠图：Qwen-Image 2.1 图生图 / 透明底抠图（LoadImage 上传源图 + TextEncodeQwenImage21 + QwenImage21Cache），
 *      输出 RGBA PNG，背景透明（模型为生成式重绘，不是像素级精确抠像）。
 *   5. hunyuan3d 图生 3D：本地 Hunyuan 3D 2.1 白模（原生 ImageOnlyCheckpointLoader / CLIPVisionEncode /
 *      Hunyuan3Dv2Conditioning / EmptyLatentHunyuan3Dv2 / KSampler / VAEDecodeHunyuan3D / VoxelToMesh / SaveGLB）
 *      + 可选 PBR 贴图（ComfyUI-Hunyuan3d-2-1 的 Hy3D21LoadMesh / Hy3DMultiViewsGenerator / Hy3DBakeMultiViews / Hy3DInPaint），
 *      输出带贴图的 GLB。
 *
 * 输入输出：
 *   输入：服务器地址（`host:port` 或完整 `http(s)://...`）、文生图参数、待抠图源文件或 3D 参考图；
 *   输出：API 返回的 JSON，或写入 outPath 指定路径的 PNG / GLB 文件。
 *
 * 副作用：
 *   所有函数都会发起本机 HTTP 请求；生成 / 抠图 / 3D 生成会向 ComfyUI 提交任务并轮询结果；
 *   源图 / 参考图会通过 `/upload/image` 复制到 ComfyUI/input；3D 白模与 PBR 临时 GLB 写入 ComfyUI/output；
 *   最终文件只写到你显式指定的 outPath，工具目录内不落游戏资产（遵循仓库规则 R-005）。
 *
 * 说明：
 *   ComfyUI 的 `/prompt` 是异步接口：先返回 prompt_id，再通过 `/history/{prompt_id}` 轮询取结果，
 *   图片 / GLB 二进制通过 `/view?filename=...&subfolder=...&type=...` 下载。
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/** 默认本地 ComfyUI 地址（ComfyUI 默认监听 127.0.0.1:8188）。 */
export const DEFAULT_SERVER = "127.0.0.1:8188";

/** 文生图支持的引擎名：moss（默认，高质量）/ sd（传统 checkpoint）/ qwen（Qwen-Image 2.1 纯文生图）。 */
export const ENGINES = ["moss", "sd", "qwen"];

/** 默认文生图引擎：本地 MOSS-Image。 */
export const DEFAULT_ENGINE = "moss";

/** sd 引擎（checkpoint 文生图）默认参数，沿用本机 generate_image.py 的默认值。 */
export const SD_DEFAULTS = {
    model: "revAnimated_v2Rebirth.safetensors",
    negativePrompt:
        "low quality, blurry, ugly, distorted, bad anatomy, bad proportions, watermark, text, signature, extra limbs, deformed",
    width: 512,
    height: 768,
    seed: 42,
    steps: 25,
    cfg: 7.0,
    sampler: "euler",
    scheduler: "normal",
};

/** moss 引擎（MOSS-Image）默认参数：本机已验证的工作流与采样配置。 */
export const MOSS_DEFAULTS = {
    unet: "moss_image_sft_int8_convrot.safetensors",
    clip: "qwen3.5_9b_w4a8_gptq.safetensors",
    vae: "flux2-vae_small.safetensors",
    negativePrompt:
        "nsfw, worst quality, low quality, bad anatomy, deformed, blurry, text, letters, watermark, signature, logo, jpeg artifact, multiple panels, collage, cropped",
    width: 1024,
    height: 1024,
    seed: 42,
    steps: 25,
    cfg: 2.5,
    sampler: "er_sde",
    scheduler: "simple",
};

/** qwen 引擎（Qwen-Image 2.1 抠图）默认参数：本机已验证的工作流与采样配置。 */
export const QWEN_CUTOUT_DEFAULTS = {
    unet: "qwen_image_2.1_int8_convrot.safetensors",
    clip: "qwen3vl_8b_int8_convrot.safetensors",
    vae: "qwen_image_2.1_vae_bf16.safetensors",
    prompt:
        "Remove the background from this image completely. Keep only the main subject with its original shape, colors and details unchanged. Place the subject on a fully transparent background with clean crisp edges. Output a transparent PNG with alpha channel.",
    negativePrompt: "",
    resolution: 1024,
    seed: 42,
    steps: 25,
    cfg: 1.0,
    sampler: "euler",
    scheduler: "simple",
};

/** qwen 引擎（Qwen-Image 2.1 纯文生图）默认参数：无参考图时走 `TextEncodeQwenImage21` 空 images，仅支持方图（resolution = 宽 = 高）。 */
export const QWEN_T2I_DEFAULTS = {
    unet: "qwen_image_2.1_int8_convrot.safetensors",
    clip: "qwen3vl_8b_int8_convrot.safetensors",
    vae: "qwen_image_2.1_vae_bf16.safetensors",
    negativePrompt:
        "nsfw, worst quality, low quality, bad anatomy, deformed, blurry, text, letters, watermark, signature, logo, jpeg artifact, multiple panels, collage, cropped",
    width: 1024,
    height: 1024,
    seed: 42,
    steps: 25,
    cfg: 2.5,
    sampler: "euler",
    scheduler: "simple",
};

/**
 * 本地 Hunyuan 3D 2.1 图生 3D 默认参数（本机已验证的组合）：
 *   白模走 ComfyUI 原生节点 + `checkpoints/hunyuan_3d_v2.1.safetensors`；
 *   PBR 贴图走 custom_nodes/ComfyUI-Hunyuan3d-2-1 + `models/Hunyuan3D-2.1/hunyuan3d-paintpbr-v2-1/`。
 * `comfyDir` 用于给 `Hy3D21LoadMesh` 传白模 GLB 的绝对路径，可用环境变量 COMFYUI_DIR 覆盖。
 */
export const HUNYUAN3D_DEFAULTS = {
    model: "hunyuan_3d_v2.1.safetensors",
    resolution: 4096,
    steps: 30,
    cfg: 5.0,
    sampler: "euler",
    scheduler: "normal",
    seed: 42,
    shift: 1.0,
    numChunks: 8000,
    octreeResolution: 256,
    meshAlgorithm: "surface net",
    meshThreshold: 0.6,
    paint: true,
    paintSteps: 10,
    paintGuidanceScale: 3.0,
    viewSize: 768,
    textureSize: 1024,
    unwrapMesh: false,
    cameraAzimuths: "0, 90, 180, 270, 0, 180",
    cameraElevations: "0, 0, 0, 0, 90, -90",
    viewWeights: "1, 0.5, 1, 0.5, 1, 1",
    orthoScale: 1.1,
    comfyDir: process.env.COMFYUI_DIR || "D:/Program/ComfyUI_windows_portable/ComfyUI",
    timeoutMs: 1800000,
};

/**
 * 把用户传入的服务器地址规范成不带结尾斜杠的完整 URL。
 * 接受 `127.0.0.1:8188`、`http://127.0.0.1:8188/` 等写法；协议缺省时补 `http://`。
 *
 * @param {string} [server] 服务器地址，缺省用 DEFAULT_SERVER
 * @returns {string} 规范化的基础 URL（如 http://127.0.0.1:8188）
 */
export function resolveServer(server = DEFAULT_SERVER) {
    const trimmed = String(server ?? DEFAULT_SERVER).trim().replace(/\/+$/, "");
    if (!trimmed) throw new Error("ComfyUI 服务器地址不能为空");
    return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

/** 等待指定毫秒（用于轮询 /history）。 */
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 合并默认参数：忽略值为 undefined 的字段，避免调用方显式传 undefined 时覆盖默认值。 */
function mergeOptions(defaults, params = {}) {
    const merged = { ...defaults };
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) merged[key] = value;
    }
    return merged;
}

/**
 * 发起一次 ComfyUI HTTP 请求；非 2xx 或网络不可达时抛出带中文说明的错误。
 *
 * @param {string} base 规范化后的基础 URL
 * @param {string} pathname 以 `/` 开头的 API 路径（可带查询串）
 * @param {{method?: string, body?: any, headers?: Record<string,string>, timeoutMs?: number}} [options]
 * @returns {Promise<Response>} fetch 的 Response 对象
 */
async function request(base, pathname, options = {}) {
    const { method = "GET", body, headers = {}, timeoutMs = 60000 } = options;
    let response;
    try {
        response = await fetch(`${base}${pathname}`, {
            method,
            headers,
            body,
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch (error) {
        const reason = error?.name === "TimeoutError" ? `请求超时（${timeoutMs} ms）` : error?.message ?? String(error);
        throw new Error(
            `无法访问 ComfyUI（${base}${pathname}）：${reason}。请确认本地 ComfyUI 已启动（D:\\Program\\ComfyUI_windows_portable\\run_nvidia_gpu.bat）且端口正确。`,
        );
    }
    if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`ComfyUI API ${method} ${pathname} 返回 HTTP ${response.status}：${text.slice(0, 500)}`);
    }
    return response;
}

/** 发起请求并解析为 JSON。 */
async function requestJson(base, pathname, options) {
    const response = await request(base, pathname, options);
    return response.json();
}

/** 读取 ComfyUI 系统状态（版本、显存、设备等）。 */
export async function getSystemStats(server = DEFAULT_SERVER) {
    return requestJson(resolveServer(server), "/system_stats");
}

/**
 * 列出某一类模型文件名（对应 ComfyUI 的 `/models/{folder}`）。
 * @param {string} [server] ComfyUI 地址
 * @param {string} [folder="checkpoints"] 模型目录名，如 checkpoints / loras / vae / diffusion_models / text_encoders
 * @returns {Promise<string[]>} 模型文件名数组
 */
export async function listModels(server = DEFAULT_SERVER, folder = "checkpoints") {
    const encoded = encodeURIComponent(folder);
    return requestJson(resolveServer(server), `/models/${encoded}`);
}

/**
 * 读取当前队列状态（正在运行与等待中的任务）。
 * @returns {Promise<{queue_running: unknown[], queue_pending: unknown[]}>}
 */
export async function getQueue(server = DEFAULT_SERVER) {
    return requestJson(resolveServer(server), "/queue");
}

/**
 * 读取节点定义（用于拼装自定义工作流）。不传 nodeName 会返回全部节点，体积很大，建议指定节点名。
 * @param {string} [server] ComfyUI 地址
 * @param {string} [nodeName] 节点类名，如 "KSampler"、"CheckpointLoaderSimple"
 */
export async function getObjectInfo(server = DEFAULT_SERVER, nodeName) {
    const pathname = nodeName ? `/object_info/${encodeURIComponent(nodeName)}` : "/object_info";
    return requestJson(resolveServer(server), pathname);
}

/** 中断当前正在执行的任务（POST /interrupt）。 */
export async function interrupt(server = DEFAULT_SERVER) {
    const response = await request(resolveServer(server), "/interrupt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
    });
    const text = await response.text();
    return text ? text : "interrupted";
}

/**
 * 构造 sd 引擎的「checkpoint 文生图」工作流图（API 格式，节点 3~9）。
 * 节点关系：CheckpointLoaderSimple(4) → CLIPTextEncode(6/7) + KSampler(3) → VAEDecode(8) → PreviewImage(9)。
 * 使用 PreviewImage 而不是 SaveImage，避免在 ComfyUI/output 留下重复图片；最终产物由调用方写到 outPath。
 *
 * @param {object} params 文生图参数（缺省项由 SD_DEFAULTS 补齐）
 * @returns {object} ComfyUI API 格式的 prompt 对象
 */
export function buildCheckpointPrompt(params = {}) {
    const options = mergeOptions(SD_DEFAULTS, params);
    return {
        3: {
            class_type: "KSampler",
            inputs: {
                cfg: options.cfg,
                denoise: 1,
                latent_image: ["5", 0],
                model: ["4", 0],
                negative: ["7", 0],
                positive: ["6", 0],
                sampler_name: options.sampler,
                scheduler: options.scheduler,
                seed: options.seed,
                steps: options.steps,
            },
        },
        4: {
            class_type: "CheckpointLoaderSimple",
            inputs: { ckpt_name: options.model },
        },
        5: {
            class_type: "EmptyLatentImage",
            inputs: { batch_size: 1, height: options.height, width: options.width },
        },
        6: {
            class_type: "CLIPTextEncode",
            inputs: { clip: ["4", 1], text: options.prompt },
        },
        7: {
            class_type: "CLIPTextEncode",
            inputs: { clip: ["4", 1], text: options.negativePrompt },
        },
        8: {
            class_type: "VAEDecode",
            inputs: { samples: ["3", 0], vae: ["4", 2] },
        },
        9: {
            class_type: "PreviewImage",
            inputs: { images: ["8", 0] },
        },
    };
}

/**
 * 构造 moss 引擎的「MOSS-Image 文生图」工作流图（API 格式，节点 1~9）。
 * 节点关系：UNETLoader(1) + CLIPLoader(moss_image, 2) + VAELoader(3) → 双 CLIPTextEncode(4/5)
 *           + EmptyFlux2LatentImage(6) → KSampler(7) → VAEDecode(8) → PreviewImage(9)。
 *
 * @param {object} params 文生图参数（缺省项由 MOSS_DEFAULTS 补齐）
 * @returns {object} ComfyUI API 格式的 prompt 对象
 */
export function buildMossPrompt(params = {}) {
    const options = mergeOptions(MOSS_DEFAULTS, params);
    return {
        1: {
            class_type: "UNETLoader",
            inputs: { unet_name: options.unet, weight_dtype: "default" },
        },
        2: {
            class_type: "CLIPLoader",
            inputs: { clip_name: options.clip, type: "moss_image", device: "default" },
        },
        3: {
            class_type: "VAELoader",
            inputs: { vae_name: options.vae },
        },
        4: {
            class_type: "CLIPTextEncode",
            inputs: { clip: ["2", 0], text: options.prompt },
        },
        5: {
            class_type: "CLIPTextEncode",
            inputs: { clip: ["2", 0], text: options.negativePrompt },
        },
        6: {
            class_type: "EmptyFlux2LatentImage",
            inputs: { batch_size: 1, height: options.height, width: options.width },
        },
        7: {
            class_type: "KSampler",
            inputs: {
                cfg: options.cfg,
                denoise: 1.0,
                latent_image: ["6", 0],
                model: ["1", 0],
                negative: ["5", 0],
                positive: ["4", 0],
                sampler_name: options.sampler,
                scheduler: options.scheduler,
                seed: options.seed,
                steps: options.steps,
            },
        },
        8: {
            class_type: "VAEDecode",
            inputs: { samples: ["7", 0], vae: ["3", 0] },
        },
        9: {
            class_type: "PreviewImage",
            inputs: { images: ["8", 0] },
        },
    };
}

/**
 * 构造 qwen 引擎的「Qwen-Image 2.1 抠图 / 图生图」工作流图（API 格式，节点 1~9）。
 * 节点关系：UNETLoader(1) + CLIPLoader(qwen_image, 2) + VAELoader(3) → LoadImage(4) →
 *           TextEncodeQwenImage21(5，参考图 image_1，同时输出 positive / negative / latent) →
 *           QwenImage21Cache(6) → KSampler(7) → VAEDecode(8，输出 RGBA) → PreviewImage(9)。
 *
 * @param {object} params 抠图参数（缺省项由 QWEN_CUTOUT_DEFAULTS 补齐）
 * @param {string} params.imageRef 已在 ComfyUI/input 中的源图引用（uploadImage 返回值）
 * @returns {object} ComfyUI API 格式的 prompt 对象
 */
export function buildQwenCutoutPrompt(params, imageRef) {
    const options = mergeOptions(QWEN_CUTOUT_DEFAULTS, params);
    return {
        1: {
            class_type: "UNETLoader",
            inputs: { unet_name: options.unet, weight_dtype: "default" },
        },
        2: {
            class_type: "CLIPLoader",
            inputs: { clip_name: options.clip, type: "qwen_image", device: "default" },
        },
        3: {
            class_type: "VAELoader",
            inputs: { vae_name: options.vae },
        },
        4: {
            class_type: "LoadImage",
            inputs: { image: imageRef },
        },
        5: {
            class_type: "TextEncodeQwenImage21",
            inputs: {
                clip: ["2", 0],
                prompt: options.prompt,
                negative_prompt: options.negativePrompt,
                resolution: options.resolution,
                vae: ["3", 0],
                // 注意：images 是 ComfyUI 的 autogrow 动态输入（COMFY_AUTOGROW_V3），API 格式必须用
                // 点号扁平键 `images.image_1`；写成嵌套对象 { image_1: [...] } 会被忽略并退化成无参考纯生成。
                "images.image_1": ["4", 0],
            },
        },
        6: {
            class_type: "QwenImage21Cache",
            inputs: { model: ["1", 0], device: "auto", dtype: "default" },
        },
        7: {
            class_type: "KSampler",
            inputs: {
                cfg: options.cfg,
                denoise: 1.0,
                latent_image: ["5", 2],
                model: ["6", 0],
                negative: ["5", 1],
                positive: ["5", 0],
                sampler_name: options.sampler,
                scheduler: options.scheduler,
                seed: options.seed,
                steps: options.steps,
            },
        },
        8: {
            class_type: "VAEDecode",
            inputs: { samples: ["7", 0], vae: ["3", 0] },
        },
        9: {
            class_type: "PreviewImage",
            inputs: { images: ["8", 0] },
        },
    };
}

/**
 * 构造 hunyuan3d 引擎的「Hunyuan 3D 2.1 图生白模」工作流图（API 格式，节点 1~10）。
 * 节点关系：ImageOnlyCheckpointLoader(1) + LoadImage(2) → CLIPVisionEncode(3) → Hunyuan3Dv2Conditioning(4)
 *           + EmptyLatentHunyuan3Dv2(5) + ModelSamplingAuraFlow(6) → KSampler(7)
 *           → VAEDecodeHunyuan3D(8) → VoxelToMesh(9) → SaveGLB(10，写到 ComfyUI/output/3d/)。
 *
 * @param {object} params 生成参数（缺省项由 HUNYUAN3D_DEFAULTS 补齐）
 * @param {string} imageRef 已在 ComfyUI/input 中的参考图引用（uploadImage 返回值）
 * @returns {object} ComfyUI API 格式的 prompt 对象
 */
export function buildHunyuan3DGeometryPrompt(params, imageRef) {
    const options = mergeOptions(HUNYUAN3D_DEFAULTS, params);
    return {
        1: {
            class_type: "ImageOnlyCheckpointLoader",
            inputs: { ckpt_name: options.model },
        },
        2: {
            class_type: "LoadImage",
            inputs: { image: imageRef },
        },
        3: {
            class_type: "CLIPVisionEncode",
            inputs: { clip_vision: ["1", 1], image: ["2", 0], crop: "center" },
        },
        4: {
            class_type: "Hunyuan3Dv2Conditioning",
            inputs: { clip_vision_output: ["3", 0] },
        },
        5: {
            class_type: "EmptyLatentHunyuan3Dv2",
            inputs: { resolution: options.resolution, batch_size: 1 },
        },
        6: {
            class_type: "ModelSamplingAuraFlow",
            inputs: { model: ["1", 0], shift: options.shift, sampling: "flow" },
        },
        7: {
            class_type: "KSampler",
            inputs: {
                model: ["6", 0],
                positive: ["4", 0],
                negative: ["4", 1],
                latent_image: ["5", 0],
                seed: options.seed,
                steps: options.steps,
                cfg: options.cfg,
                sampler_name: options.sampler,
                scheduler: options.scheduler,
                denoise: 1.0,
            },
        },
        8: {
            class_type: "VAEDecodeHunyuan3D",
            inputs: {
                samples: ["7", 0],
                vae: ["1", 2],
                num_chunks: options.numChunks,
                octree_resolution: options.octreeResolution,
            },
        },
        9: {
            class_type: "VoxelToMesh",
            inputs: {
                voxel: ["8", 0],
                algorithm: options.meshAlgorithm,
                threshold: options.meshThreshold,
            },
        },
        10: {
            class_type: "SaveGLB",
            inputs: { mesh: ["9", 0], filename_prefix: "3d/ComfyUI" },
        },
    };
}

/**
 * 构造 hunyuan3d 引擎的「PBR 多视图贴图」工作流图（API 格式，节点 1~7，依赖自定义节点 ComfyUI-Hunyuan3d-2-1）。
 * 节点关系：Hy3D21LoadMesh(1) → Hy3D21MeshUVWrap(2) + Hy3D21CameraConfig(3) + Hy3D21LoadImageWithTransparency(4)
 *           → Hy3DMultiViewsGenerator(5) → Hy3DBakeMultiViews(6) → Hy3DInPaint(7)。
 * 输出 GLB 固定写为 `ComfyUI/output/<outputMeshName>.glb`（albedo + metallic-roughness PBR 贴图，非 UI 输出）。
 *
 * @param {object} params 贴图参数（缺省项由 HUNYUAN3D_DEFAULTS 补齐）
 * @param {string} imageRef 参考图引用（与几何阶段共用 uploadImage 返回值）
 * @param {string} meshPath 白模 GLB 的本机绝对路径（`<comfyDir>/output/...`）
 * @param {string} outputMeshName 贴图阶段输出网格名（不含扩展名）
 * @returns {object} ComfyUI API 格式的 prompt 对象
 */
export function buildHunyuan3DPaintPrompt(params, imageRef, meshPath, outputMeshName) {
    const options = mergeOptions(HUNYUAN3D_DEFAULTS, params);
    return {
        1: {
            class_type: "Hy3D21LoadMesh",
            inputs: { glb_path: meshPath },
        },
        2: {
            class_type: "Hy3D21MeshUVWrap",
            inputs: { trimesh: ["1", 0] },
        },
        3: {
            class_type: "Hy3D21CameraConfig",
            inputs: {
                camera_azimuths: options.cameraAzimuths,
                camera_elevations: options.cameraElevations,
                view_weights: options.viewWeights,
                ortho_scale: options.orthoScale,
            },
        },
        4: {
            class_type: "Hy3D21LoadImageWithTransparency",
            inputs: { image: imageRef },
        },
        5: {
            class_type: "Hy3DMultiViewsGenerator",
            inputs: {
                trimesh: ["2", 0],
                camera_config: ["3", 0],
                view_size: options.viewSize,
                image: ["4", 2],
                steps: options.paintSteps,
                guidance_scale: options.paintGuidanceScale,
                texture_size: options.textureSize,
                unwrap_mesh: options.unwrapMesh,
                seed: options.seed,
            },
        },
        6: {
            class_type: "Hy3DBakeMultiViews",
            inputs: {
                pipeline: ["5", 0],
                camera_config: ["3", 0],
                albedo: ["5", 1],
                mr: ["5", 2],
            },
        },
        7: {
            class_type: "Hy3DInPaint",
            inputs: {
                pipeline: ["6", 0],
                albedo: ["6", 1],
                albedo_mask: ["6", 2],
                mr: ["6", 3],
                mr_mask: ["6", 4],
                output_mesh_name: outputMeshName,
            },
        },
    };
}

/**
 * 构造 qwen 引擎的「Qwen-Image 2.1 纯文生图」工作流图（API 格式，节点 1~9，不含 LoadImage）。
 * 节点关系：UNETLoader(1) + CLIPLoader(qwen_image, 2) + VAELoader(3) →
 *           TextEncodeQwenImage21(5，无参考图，输出 positive / negative / latent) →
 *           QwenImage21Cache(6) → KSampler(7) → VAEDecode(8) → PreviewImage(9)。
 * 注意：`TextEncodeQwenImage21` 的 `images` 是 autogrow 输入（min=0），无参考图时不传任何 `images.*` 键；
 *       latent 尺寸由节点的 `resolution` 决定且为方图（宽=高）。
 *
 * @param {object} params 文生图参数（缺省项由 QWEN_T2I_DEFAULTS 补齐；需传 resolution = 目标边长）
 * @returns {object} ComfyUI API 格式的 prompt 对象
 */
export function buildQwenT2IPrompt(params = {}) {
    const options = mergeOptions(QWEN_T2I_DEFAULTS, params);
    return {
        1: {
            class_type: "UNETLoader",
            inputs: { unet_name: options.unet, weight_dtype: "default" },
        },
        2: {
            class_type: "CLIPLoader",
            inputs: { clip_name: options.clip, type: "qwen_image", device: "default" },
        },
        3: {
            class_type: "VAELoader",
            inputs: { vae_name: options.vae },
        },
        5: {
            class_type: "TextEncodeQwenImage21",
            inputs: {
                clip: ["2", 0],
                prompt: options.prompt,
                negative_prompt: options.negativePrompt,
                resolution: options.resolution ?? options.width,
                vae: ["3", 0],
            },
        },
        6: {
            class_type: "QwenImage21Cache",
            inputs: { model: ["1", 0], device: "auto", dtype: "default" },
        },
        7: {
            class_type: "KSampler",
            inputs: {
                cfg: options.cfg,
                denoise: 1.0,
                latent_image: ["5", 2],
                model: ["6", 0],
                negative: ["5", 1],
                positive: ["5", 0],
                sampler_name: options.sampler,
                scheduler: options.scheduler,
                seed: options.seed,
                steps: options.steps,
            },
        },
        8: {
            class_type: "VAEDecode",
            inputs: { samples: ["7", 0], vae: ["3", 0] },
        },
        9: {
            class_type: "PreviewImage",
            inputs: { images: ["8", 0] },
        },
    };
}

/**
 * 提交工作流图到 ComfyUI（POST /prompt），返回 prompt_id 与节点错误信息。
 * 若响应包含 node_errors，说明工作流参数不合法（如模型名不存在），直接抛错并附上详情。
 *
 * @param {string} server ComfyUI 地址
 * @param {object} prompt ComfyUI API 格式的工作流图
 * @returns {Promise<{prompt_id: string, number: number, node_errors: object}>}
 */
export async function queuePrompt(server, prompt) {
    const base = resolveServer(server);
    const body = JSON.stringify({ prompt, client_id: randomUUID() });
    const result = await requestJson(base, "/prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
    });
    if (result.node_errors && Object.keys(result.node_errors).length > 0) {
        throw new Error(`ComfyUI 工作流校验失败：${JSON.stringify(result.node_errors)}`);
    }
    return result;
}

/**
 * 把本地图片上传到 ComfyUI/input（POST /upload/image，multipart），供 LoadImage 节点引用。
 * 不覆盖同名文件（overwrite=false）：重名时 ComfyUI 会返回重命名后的实际文件名。
 *
 * @param {string} server ComfyUI 地址
 * @param {string} inputPath 本地源图路径
 * @returns {Promise<{imageRef: string, upload: {name: string, subfolder: string, type: string}}>}
 */
export async function uploadImage(server, inputPath) {
    const base = resolveServer(server);
    const buffer = await readFile(inputPath);
    const filename = path.basename(inputPath);
    const form = new FormData();
    form.append("image", new Blob([buffer], { type: "image/png" }), filename);
    form.append("overwrite", "false");
    form.append("type", "input");
    const upload = await requestJson(base, "/upload/image", {
        method: "POST",
        body: form,
        timeoutMs: 120000,
    });
    if (!upload?.name) throw new Error(`ComfyUI 上传源图失败：${JSON.stringify(upload)}`);
    const imageRef = upload.subfolder ? `${upload.subfolder}/${upload.name}` : upload.name;
    return { imageRef, upload };
}

/**
 * 从 history 条目中提取所有输出图片描述（filename / subfolder / type）。
 * 外部 API 返回结构属于输入边界，这里对字段做必要校验。
 *
 * @param {object} entry `/history/{prompt_id}` 中对应任务的对象
 * @returns {Array<{filename: string, subfolder: string, type: string}>}
 */
function extractImages(entry) {
    const images = [];
    const outputs = entry?.outputs ?? {};
    for (const nodeOutput of Object.values(outputs)) {
        if (!Array.isArray(nodeOutput?.images)) continue;
        for (const image of nodeOutput.images) images.push(image);
    }
    return images;
}

/** 轮询 `/history` 时连续「连接失败」的容忍次数（进程退出 / 端口不可达时尽快失败）。 */
const POLL_CONNECT_FAILURE_LIMIT = 3;

/**
 * 轮询一次 `/history/{prompt_id}`。长任务（尤其混元 3D 的 PBR 阶段）里自定义节点会在后台做多核 CPU 计算
 * （如 xatlas UV 展开，713k 面白模实测约 1010 秒），期间 ComfyUI 事件循环被占住、HTTP 无响应：
 * - 「请求超时」视为服务正忙，直接返回 undefined 让它按外层 deadline / `--timeout` 继续等到总超时；
 * - 连接被拒绝 / fetch failed（进程已退出）只容忍 3 次，避免白等到总超时。
 *
 * @param {string} base 基础 URL
 * @param {string} promptId 任务 ID
 * @param {{connectFailures: number}} state 连续连接失败计数（跨轮询复用）
 * @returns {Promise<object|undefined>} history 条目；可重试的失败时返回 undefined
 */
async function pollHistoryEntry(base, promptId, state) {
    try {
        const history = await requestJson(base, `/history/${encodeURIComponent(promptId)}`);
        state.connectFailures = 0;
        return history?.[promptId];
    } catch (error) {
        const message = String(error?.message ?? "");
        if (message.includes("请求超时")) return undefined;
        state.connectFailures += 1;
        if (state.connectFailures >= POLL_CONNECT_FAILURE_LIMIT) throw error;
        return undefined;
    }
}

/**
 * 轮询 `/history/{prompt_id}` 直到任务完成并产出图片，或超时 / 执行出错。
 *
 * @param {string} server ComfyUI 地址
 * @param {string} promptId 由 queuePrompt 返回的任务 ID
 * @param {{timeoutMs?: number, pollIntervalMs?: number, onProgress?: (elapsedMs: number) => void}} [options]
 * @returns {Promise<{entry: object, images: Array<{filename: string, subfolder: string, type: string}>}>}
 */
export async function waitForHistory(
    server,
    promptId,
    { timeoutMs = 600000, pollIntervalMs = 1000, onProgress } = {},
) {
    const base = resolveServer(server);
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    const poll = { connectFailures: 0 };
    while (Date.now() < deadline) {
        const entry = await pollHistoryEntry(base, promptId, poll);
        if (entry) {
            if (entry.status?.status_str === "error") {
                throw new Error(`ComfyUI 执行失败：${JSON.stringify(entry.status?.messages ?? entry.status)}`);
            }
            const images = extractImages(entry);
            if (images.length > 0) return { entry, images };
            if (entry.status?.completed) {
                throw new Error("ComfyUI 任务已完成但没有产出图片（检查工作流是否包含输出节点）");
            }
        }
        onProgress?.(Date.now() - startedAt);
        await sleep(pollIntervalMs);
    }
    throw new Error(`等待 ComfyUI 任务 ${promptId} 超时（${Math.round(timeoutMs / 1000)} 秒）`);
}

/**
 * 通过 `/view` 下载 ComfyUI 生成的图片二进制。
 *
 * @param {string} server ComfyUI 地址
 * @param {{filename: string, subfolder?: string, type?: string}} image 图片描述
 * @returns {Promise<Buffer>} PNG 等图片文件的原始字节
 */
export async function fetchImage(server, image) {
    const base = resolveServer(server);
    const query = new URLSearchParams({
        filename: image.filename,
        subfolder: image.subfolder ?? "",
        type: image.type ?? "output",
    });
    const response = await request(base, `/view?${query.toString()}`, { timeoutMs: 120000 });
    return Buffer.from(await response.arrayBuffer());
}

/** `/view` 的通用别名：图片 / GLB 等输出文件都走同一接口下载。 */
export const fetchFile = fetchImage;

/** 从 history 条目中提取 3D 文件描述（SaveGLB 等节点的 `3d` 输出数组）。 */
function extractModelFiles(entry) {
    const files = [];
    const outputs = entry?.outputs ?? {};
    for (const nodeOutput of Object.values(outputs)) {
        if (!Array.isArray(nodeOutput?.["3d"])) continue;
        for (const file of nodeOutput["3d"]) files.push(file);
    }
    return files;
}

/**
 * 轮询 `/history/{prompt_id}` 直到 3D 模型任务产出 GLB 文件描述，或超时 / 执行出错。
 *
 * @param {string} server ComfyUI 地址
 * @param {string} promptId 由 queuePrompt 返回的任务 ID
 * @param {{timeoutMs?: number, pollIntervalMs?: number, onProgress?: (elapsedMs: number) => void}} [options]
 * @returns {Promise<{entry: object, files: Array<{filename: string, subfolder: string, type: string}>}>}
 */
export async function waitForModel(
    server,
    promptId,
    { timeoutMs = 1800000, pollIntervalMs = 2000, onProgress } = {},
) {
    const base = resolveServer(server);
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    const poll = { connectFailures: 0 };
    while (Date.now() < deadline) {
        const entry = await pollHistoryEntry(base, promptId, poll);
        if (entry) {
            if (entry.status?.status_str === "error") {
                throw new Error(`ComfyUI 执行失败：${JSON.stringify(entry.status?.messages ?? entry.status)}`);
            }
            const files = extractModelFiles(entry);
            if (files.length > 0) return { entry, files };
            if (entry.status?.completed) {
                throw new Error("ComfyUI 任务已完成但没有产出 3D 模型（检查 SaveGLB 节点是否执行）");
            }
        }
        onProgress?.(Date.now() - startedAt);
        await sleep(pollIntervalMs);
    }
    throw new Error(`等待 ComfyUI 任务 ${promptId} 超时（${Math.round(timeoutMs / 1000)} 秒）`);
}

/**
 * 轮询 `/history/{prompt_id}` 直到任务完成（不依赖 UI 输出，用于 Hy3DInPaint 这类只写盘返回张量的输出节点）。
 *
 * @param {string} server ComfyUI 地址
 * @param {string} promptId 由 queuePrompt 返回的任务 ID
 * @param {{timeoutMs?: number, pollIntervalMs?: number, onProgress?: (elapsedMs: number) => void}} [options]
 * @returns {Promise<object>} history 条目
 */
export async function waitForCompletion(
    server,
    promptId,
    { timeoutMs = 1800000, pollIntervalMs = 2000, onProgress } = {},
) {
    const base = resolveServer(server);
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    const poll = { connectFailures: 0 };
    while (Date.now() < deadline) {
        const entry = await pollHistoryEntry(base, promptId, poll);
        if (entry) {
            if (entry.status?.status_str === "error") {
                throw new Error(`ComfyUI 执行失败：${JSON.stringify(entry.status?.messages ?? entry.status)}`);
            }
            if (entry.status?.completed) return entry;
        }
        onProgress?.(Date.now() - startedAt);
        await sleep(pollIntervalMs);
    }
    throw new Error(`等待 ComfyUI 任务 ${promptId} 超时（${Math.round(timeoutMs / 1000)} 秒）`);
}

/**
 * 通知 ComfyUI 释放已缓存模型与显存（POST /free）；失败时静默忽略，不影响后续任务。
 * 混元 3D 的白模（约 7GB checkpoint）与 PBR 贴图（约 6.5GB）在 16GB 显存机器上需切换前释放。
 *
 * @param {string} [server] ComfyUI 地址
 */
export async function freeMemory(server = DEFAULT_SERVER) {
    try {
        await request(resolveServer(server), "/free", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ unload_models: true, free_memory: true }),
            timeoutMs: 30000,
        });
    } catch {
        // best-effort：旧版本或正忙时忽略
    }
}

/** 把图片字节写到 outPath，父目录不存在时自动创建。 */
async function saveOutput(outPath, buffer) {
    const resolved = path.resolve(outPath);
    await mkdir(path.dirname(resolved), { recursive: true });
    await writeFile(resolved, buffer);
    return resolved;
}

/**
 * 端到端文生图（moss / sd）：构造工作流 → 提交 → 轮询 → 下载 → 写入 outPath。
 *
 * @param {object} params
 * @param {"moss"|"sd"|"qwen"} [params.engine="moss"] 生图引擎（sd 为 checkpoint；qwen 为 Qwen-Image 2.1 纯文生图）
 * @param {string} [params.server] ComfyUI 地址
 * @param {string} params.prompt 正向提示词（必填）
 * @param {string} params.outPath 输出文件路径（显式指定，通常位于目标游戏工程的 assets/ 下）
 * @param {string} [params.model] sd 引擎的 checkpoint 文件名
 * @param {string} [params.unet] moss 引擎的 diffusion model 文件名
 * @param {string} [params.clip] moss 引擎的文本编码器文件名
 * @param {string} [params.vae] moss 引擎的 VAE 文件名
 * @param {string} [params.negativePrompt] 负向提示词
 * @param {number} [params.width] 宽（moss 默认 1024，需 16 的倍数；sd 默认 512，需 8 的倍数；qwen 默认 1024，需与高相等且为 32 的倍数）
 * @param {number} [params.height] 高（moss 默认 1024，需 16 的倍数；sd 默认 768，需 8 的倍数；qwen 必须等于宽）
 * @param {number} [params.seed] 种子；传 -1 表示随机种子，默认 42
 * @param {number} [params.steps] 采样步数，默认 25
 * @param {number} [params.cfg] CFG（moss 默认 2.5 / sd 默认 7）
 * @param {string} [params.sampler] 采样器（moss 默认 er_sde / sd 默认 euler）
 * @param {string} [params.scheduler] 调度器（moss 默认 simple / sd 默认 normal）
 * @param {number} [params.timeoutMs] 等待上限，默认 600000 ms
 * @param {number} [params.pollIntervalMs] 轮询间隔，默认 1000 ms
 * @param {(elapsedMs: number) => void} [params.onProgress] 进度回调
 * @returns {Promise<{engine: string, promptId: string, outPath: string, model: string, seed: number, width: number, height: number, steps: number, cfg: number, sampler: string, scheduler: string, image: object}>}
 */
export async function generateText2Img(params) {
    if (!params.prompt || !String(params.prompt).trim()) throw new Error("prompt 不能为空");
    if (!params.outPath) throw new Error("缺少输出路径 outPath（请用 --out 显式指定目标工程内的文件）");

    const engine = params.engine ?? DEFAULT_ENGINE;
    if (!ENGINES.includes(engine)) throw new Error(`未知生图引擎：${engine}（可选：${ENGINES.join(" / ")}）`);
    const defaults = engine === "moss" ? MOSS_DEFAULTS : engine === "sd" ? SD_DEFAULTS : QWEN_T2I_DEFAULTS;
    const options = mergeOptions(defaults, params);

    const seed = Number(options.seed) === -1 ? Math.floor(Math.random() * 0xffffffff) : Number(options.seed);
    let width = Number(options.width);
    let height = Number(options.height);
    let resolution;
    if (engine === "qwen") {
        // Qwen-Image 2.1 无参考图文生图仅支持方图：宽高须相等、为 32 的正整数倍且不超过 4096，并作为节点 resolution 传入
        if (!Number.isInteger(width) || width <= 0 || width % 32 !== 0) {
            throw new Error("qwen 引擎 width 必须是 32 的正整数倍（方图 resolution）");
        }
        if (height !== width) throw new Error("qwen 引擎仅支持方图：width 与 height 必须相等");
        if (width > 4096) throw new Error("qwen 引擎尺寸不能超过 4096");
        height = width;
        resolution = width;
    } else {
        const step = engine === "moss" ? 16 : 8;
        if (!Number.isInteger(width) || width <= 0 || width % step !== 0) {
            throw new Error(`width 必须是 ${step} 的正整数倍（${engine} 引擎）`);
        }
        if (!Number.isInteger(height) || height <= 0 || height % step !== 0) {
            throw new Error(`height 必须是 ${step} 的正整数倍（${engine} 引擎）`);
        }
    }
    if (!Number.isInteger(seed) || seed < 0) throw new Error("seed 必须是 >= 0 的整数，或 -1 表示随机");

    const graph =
        engine === "moss"
            ? buildMossPrompt({ ...options, seed, width, height })
            : engine === "sd"
              ? buildCheckpointPrompt({ ...options, seed, width, height })
              : buildQwenT2IPrompt({ ...options, seed, resolution });
    const queued = await queuePrompt(options.server, graph);
    const promptId = queued.prompt_id;
    const { images } = await waitForHistory(options.server, promptId, {
        timeoutMs: options.timeoutMs,
        pollIntervalMs: options.pollIntervalMs,
        onProgress: options.onProgress,
    });
    const image = images[0];
    const buffer = await fetchImage(options.server, image);
    const outPath = await saveOutput(options.outPath, buffer);
    return {
        engine,
        promptId,
        outPath,
        model: engine === "sd" ? options.model : options.unet,
        seed,
        width,
        height,
        steps: Number(options.steps),
        cfg: Number(options.cfg),
        sampler: options.sampler,
        scheduler: options.scheduler,
        image,
    };
}

/**
 * 端到端 Qwen-Image 2.1 抠图：上传源图 → 构造图生图工作流 → 提交 → 轮询 → 下载 RGBA PNG → 写入 outPath。
 *
 * @param {object} params
 * @param {string} [params.server] ComfyUI 地址
 * @param {string} params.inputPath 待抠图的源图片路径（必填）
 * @param {string} params.outPath 输出透明底 PNG 路径（必填）
 * @param {string} [params.prompt] 编辑指令，默认为去背景 / 透明底提示词
 * @param {string} [params.negativePrompt] 负向提示词，默认空
 * @param {number} [params.resolution] 参考图工作分辨率（32 的倍数，默认 1024；0 表示保持原尺寸取整）
 * @param {number} [params.seed] 种子；-1 表示随机，默认 42
 * @param {number} [params.steps] 采样步数，默认 25
 * @param {number} [params.cfg] CFG，默认 1.0
 * @param {string} [params.sampler] 采样器，默认 euler
 * @param {string} [params.scheduler] 调度器，默认 simple
 * @param {string} [params.unet] Qwen-Image 2.1 diffusion model 文件名
 * @param {string} [params.clip] 文本编码器文件名
 * @param {string} [params.vae] VAE 文件名
 * @param {number} [params.timeoutMs] 等待上限，默认 600000 ms
 * @param {number} [params.pollIntervalMs] 轮询间隔，默认 1000 ms
 * @param {(elapsedMs: number) => void} [params.onProgress] 进度回调
 * @returns {Promise<{engine: "qwen", promptId: string, outPath: string, inputPath: string, imageRef: string, model: string, resolution: number, seed: number, steps: number, cfg: number, sampler: string, scheduler: string, image: object}>}
 */
export async function generateCutout(params) {
    if (!params.inputPath) throw new Error("缺少输入图片 inputPath（请用 --input 显式指定待抠图源文件）");
    if (!params.outPath) throw new Error("缺少输出路径 outPath（请用 --out 显式指定目标工程内的 PNG 文件）");
    const options = mergeOptions(QWEN_CUTOUT_DEFAULTS, params);

    const seed = Number(options.seed) === -1 ? Math.floor(Math.random() * 0xffffffff) : Number(options.seed);
    if (!Number.isInteger(seed) || seed < 0) throw new Error("seed 必须是 >= 0 的整数，或 -1 表示随机");
    const resolution = Number(options.resolution);
    if (!Number.isInteger(resolution) || resolution < 0 || (resolution > 0 && resolution % 32 !== 0)) {
        throw new Error("resolution 必须是 32 的非负整数倍（0 表示保持原尺寸取整）");
    }

    const { imageRef } = await uploadImage(options.server, options.inputPath);
    const graph = buildQwenCutoutPrompt({ ...options, seed }, imageRef);
    const queued = await queuePrompt(options.server, graph);
    const promptId = queued.prompt_id;
    const { images } = await waitForHistory(options.server, promptId, {
        timeoutMs: options.timeoutMs,
        pollIntervalMs: options.pollIntervalMs,
        onProgress: options.onProgress,
    });
    const image = images[0];
    const buffer = await fetchImage(options.server, image);
    const outPath = await saveOutput(options.outPath, buffer);
    return {
        engine: "qwen",
        promptId,
        outPath,
        inputPath: path.resolve(options.inputPath),
        imageRef,
        model: options.unet,
        resolution,
        seed,
        steps: Number(options.steps),
        cfg: Number(options.cfg),
        sampler: options.sampler,
        scheduler: options.scheduler,
        image,
    };
}

/**
 * 端到端本地混元 3D 2.1 图生 3D：上传参考图 → 原生节点生成白模 GLB → 可选自定义节点多视图 PBR 贴图 → 写入 outPath。
 *
 * @param {object} params
 * @param {string} [params.server] ComfyUI 地址
 * @param {string} params.inputPath 参考图路径（必填；单主体正面全身图，建议 gen_image.mjs --preset front-view；不要用并排三视图）
 * @param {string} params.outPath 输出 GLB 路径（必填；写到目标游戏工程内，如 public/models/hero.glb）
 * @param {string} [params.model] 白模 checkpoint 文件名，默认 hunyuan_3d_v2.1.safetensors
 * @param {number} [params.resolution] 隐空间分辨率，默认 4096
 * @param {number} [params.steps] 白模采样步数，默认 30
 * @param {number} [params.cfg] CFG，默认 5.0
 * @param {string} [params.sampler] 采样器，默认 euler
 * @param {string} [params.scheduler] 调度器，默认 normal
 * @param {number} [params.seed] 种子；-1 表示随机，默认 42
 * @param {boolean} [params.paint] 是否继续跑 PBR 多视图贴图（默认 true；false 只出白模）
 * @param {number} [params.paintSteps] 多视图生成步数，默认 10
 * @param {number} [params.paintGuidanceScale] 多视图 guidance scale，默认 3.0
 * @param {number} [params.viewSize] 多视图渲染边长，默认 768
 * @param {number} [params.textureSize] PBR 贴图边长，默认 1024
 * @param {boolean} [params.unwrapMesh] 是否自动展开 UV，默认 false
 * @param {string} [params.comfyDir] 本机 ComfyUI 目录，默认 HUNYUAN3D_DEFAULTS.comfyDir
 * @param {number} [params.timeoutMs] 单阶段等待上限，默认 1800000 ms
 * @param {number} [params.pollIntervalMs] 轮询间隔，默认 2000 ms
 * @param {(elapsedMs: number) => void} [params.onProgress] 进度回调
 * @returns {Promise<object>} 任务 ID、阶段信息、参数与保存路径摘要
 */
export async function generateModel3D(params) {
    if (!params.inputPath) throw new Error("缺少输入参考图 inputPath（请用 --input 显式指定参考图）");
    if (!params.outPath) throw new Error("缺少输出路径 outPath（请用 --out 显式指定目标工程内的 GLB 文件）");
    const options = mergeOptions(HUNYUAN3D_DEFAULTS, params);
    const seed = Number(options.seed) === -1 ? Math.floor(Math.random() * 0xffffffff) : Number(options.seed);
    if (!Number.isInteger(seed) || seed < 0) throw new Error("seed 必须是 >= 0 的整数，或 -1 表示随机");
    for (const [key, label] of [
        ["resolution", "resolution"],
        ["steps", "steps"],
        ["numChunks", "num_chunks"],
        ["octreeResolution", "octree_resolution"],
        ["paintSteps", "paint_steps"],
        ["viewSize", "view_size"],
        ["textureSize", "texture_size"],
    ]) {
        const value = Number(options[key]);
        if (!Number.isInteger(value) || value <= 0) throw new Error(`${label} 必须是正整数`);
    }
    for (const [key, label] of [
        ["cfg", "cfg"],
        ["shift", "shift"],
        ["meshThreshold", "mesh_threshold"],
        ["paintGuidanceScale", "paint_guidance_scale"],
        ["orthoScale", "ortho_scale"],
    ]) {
        if (!Number.isFinite(Number(options[key]))) throw new Error(`${label} 必须是数字`);
    }

    const { imageRef } = await uploadImage(options.server, options.inputPath);

    await freeMemory(options.server);
    const geometryQueued = await queuePrompt(
        options.server,
        buildHunyuan3DGeometryPrompt({ ...options, seed }, imageRef),
    );
    const geometryPromptId = geometryQueued.prompt_id;
    const { files } = await waitForModel(options.server, geometryPromptId, {
        timeoutMs: options.timeoutMs,
        pollIntervalMs: options.pollIntervalMs,
        onProgress: options.onProgress,
    });
    const geometryFile = files[0];
    if (!geometryFile) throw new Error("ComfyUI 白模任务未产出 GLB（检查 SaveGLB 节点输出）");
    // 白模实际写到本机 ComfyUI/output/<subfolder>/<filename>；PBR 阶段的 Hy3D21LoadMesh 需要绝对路径
    const comfyDir = path.resolve(String(options.comfyDir));
    const geometryPath = path.join(comfyDir, "output", geometryFile.subfolder ?? "", geometryFile.filename);

    let paintPromptId = null;
    let paintMeshName = null;
    let buffer;
    if (options.paint) {
        if (!existsSync(geometryPath)) {
            throw new Error(
                `找不到混元 3D 白模 GLB：${geometryPath}（--comfy-dir / COMFYUI_DIR 需指向本机 ComfyUI 目录）`,
            );
        }
        paintMeshName = `hy3d21_${Date.now()}_${randomUUID().slice(0, 8)}`;
        await freeMemory(options.server);
        const paintQueued = await queuePrompt(
            options.server,
            buildHunyuan3DPaintPrompt({ ...options, seed }, imageRef, geometryPath, paintMeshName),
        );
        paintPromptId = paintQueued.prompt_id;
        await waitForCompletion(options.server, paintPromptId, {
            timeoutMs: options.timeoutMs,
            pollIntervalMs: options.pollIntervalMs,
            onProgress: options.onProgress,
        });
        // Hy3DInPaint 是只写盘、无 UI outputs 的输出节点，固定写 ComfyUI/output/<output_mesh_name>.glb
        buffer = await fetchFile(options.server, {
            filename: `${paintMeshName}.glb`,
            subfolder: "",
            type: "output",
        });
    } else {
        buffer = await fetchFile(options.server, geometryFile);
    }

    const outPath = await saveOutput(options.outPath, buffer);
    return {
        engine: "hunyuan3d",
        promptId: paintPromptId ?? geometryPromptId,
        geometryPromptId,
        paintPromptId,
        outPath,
        inputPath: path.resolve(options.inputPath),
        imageRef,
        model: options.model,
        seed,
        resolution: Number(options.resolution),
        octreeResolution: Number(options.octreeResolution),
        steps: Number(options.steps),
        cfg: Number(options.cfg),
        sampler: options.sampler,
        scheduler: options.scheduler,
        paint: Boolean(options.paint),
        paintSteps: options.paint ? Number(options.paintSteps) : null,
        paintGuidanceScale: options.paint ? Number(options.paintGuidanceScale) : null,
        viewSize: options.paint ? Number(options.viewSize) : null,
        textureSize: options.paint ? Number(options.textureSize) : null,
        unwrapMesh: Boolean(options.unwrapMesh),
        geometryFile,
        geometryPath,
        paintMeshName,
        bytes: buffer.length,
    };
}
