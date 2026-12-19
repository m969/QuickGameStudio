#!/usr/bin/env node
/**
 * Tools/Cli/ComfyUI/comfyui_mcp.mjs —— 本地 ComfyUI 的 stdio MCP 服务器。
 *
 * 定位：把本机 ComfyUI HTTP API 暴露成 MCP 工具，供 AI 协作者（pi / Claude / Codex 等）通过 stdio 调用。
 *       零第三方依赖：MCP 协议用换行分隔的 JSON-RPC 2.0 在 stdin/stdout 上实现，日志只写 stderr。
 *
 * 注册方式（在支持 stdio MCP 的客户端里）：
 *   command: node
 *   args: ["D:\\QuickGameStudio\\Tools\\Cli\\ComfyUI\\comfyui_mcp.mjs"]
 *   env: { "COMFYUI_SERVER": "127.0.0.1:8188" }（可选，缺省即该地址）
 *
 * 提供的工具：
 *   - comfyui_status         读取 ComfyUI 版本 / 显存 / 队列概况
 *   - comfyui_list_models    列出指定模型目录下的文件（默认 checkpoints）
 *   - comfyui_generate_image 文生图并保存到指定 out 路径（engine=moss 默认 / sd / qwen 可选；调用方需显式指向目标工程内文件）
 *   - comfyui_cutout_image   Qwen-Image 2.1 抠图：去背景输出透明底 RGBA PNG 到指定 out 路径
 *   - comfyui_generate_model 混元 3D 2.1 图生 3D：参考图 → 白模 GLB → PBR 多视图贴图 GLB（可关闭贴图只出白模）
 *   - comfyui_queue_status   查看正在运行与等待中的任务
 *   - comfyui_node_info      读取单个节点的输入定义（拼自定义工作流时用）
 *   - comfyui_interrupt      中断当前正在执行的任务
 *
 * 输入输出：stdin 读 JSON-RPC 请求，stdout 写 JSON-RPC 响应；副作用与 comfy_client.mjs 一致
 *           （向 COMFYUI_SERVER 发 HTTP 请求；生成图片写到调用方传入的 out 路径）。
 */
import { createInterface } from "node:readline";
import {
    DEFAULT_ENGINE,
    DEFAULT_SERVER,
    ENGINES,
    HUNYUAN3D_DEFAULTS,
    MOSS_DEFAULTS,
    QWEN_T2I_DEFAULTS,
    SD_DEFAULTS,
    generateCutout,
    generateModel3D,
    generateText2Img,
    getObjectInfo,
    getQueue,
    getSystemStats,
    interrupt,
    listModels,
} from "./comfy_client.mjs";

/** MCP 服务器使用的 ComfyUI 地址，可用环境变量 COMFYUI_SERVER 覆盖。 */
const SERVER = process.env.COMFYUI_SERVER || DEFAULT_SERVER;

/** 本服务器名与版本（写入 initialize 响应的 serverInfo）。 */
const SERVER_INFO = { name: "comfyui-local", version: "0.1.0" };

/** 暴露给客户端的工具清单（名称、说明、JSON Schema）。 */
const TOOLS = [
    {
        name: "comfyui_status",
        description: "读取本地 ComfyUI 的系统状态（版本 / 显存 / 设备）与队列概况。",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
        name: "comfyui_list_models",
        description: "列出本地 ComfyUI 某个模型目录下的文件名，默认 checkpoints（可用模型名）。",
        inputSchema: {
            type: "object",
            properties: {
                folder: {
                    type: "string",
                    description: "模型目录名，如 checkpoints / loras / vae / diffusion_models；默认 checkpoints",
                },
            },
            additionalProperties: false,
        },
    },
    {
        name: "comfyui_generate_image",
        description:
            `用本地 ComfyUI 做文生图，并把生成的 PNG 保存到 out 指定的路径（必须显式指向目标游戏工程内的文件，工具目录不放资产）。engine=moss（默认，MOSS-Image ${MOSS_DEFAULTS.width}x${MOSS_DEFAULTS.height} / cfg ${MOSS_DEFAULTS.cfg} / ${MOSS_DEFAULTS.sampler}）、engine=sd（传统 checkpoint，可用 model 指定，默认 ${SD_DEFAULTS.model}）或 engine=qwen（Qwen-Image 2.1 纯文生图，方图 ${QWEN_T2I_DEFAULTS.width}x${QWEN_T2I_DEFAULTS.height} / cfg ${QWEN_T2I_DEFAULTS.cfg} / ${QWEN_T2I_DEFAULTS.sampler}，宽高须相等且为 32 的倍数）。首次加载模型可能需要数十秒。`, 
        inputSchema: {
            type: "object",
            properties: {
                prompt: { type: "string", description: "正向提示词" },
                out: { type: "string", description: "输出 PNG 文件路径（如 GamePrograms/<工程>/assets/generated/hero.png）" },
                engine: { type: "string", enum: ENGINES, description: `生图引擎，默认 ${DEFAULT_ENGINE}` },
                model: { type: "string", description: `仅 sd 引擎使用：checkpoint 文件名，默认 ${SD_DEFAULTS.model}` },
                negative_prompt: { type: "string", description: "负向提示词，缺省按引擎使用默认值" },
                width: { type: "number", description: `图片宽度：moss 默认 ${MOSS_DEFAULTS.width}（需 16 的倍数）/ sd 默认 ${SD_DEFAULTS.width}（需 8 的倍数）/ qwen 默认 ${QWEN_T2I_DEFAULTS.width}（方图，需 32 的倍数）` },
                height: { type: "number", description: `图片高度：moss 默认 ${MOSS_DEFAULTS.height}（需 16 的倍数）/ sd 默认 ${SD_DEFAULTS.height}（需 8 的倍数）/ qwen 必须等于宽度` }, 
                seed: { type: "number", description: "随机种子，-1 表示随机，默认 42" },
                steps: { type: "number", description: "采样步数，默认 25" },
                cfg: { type: "number", description: `CFG scale：moss 默认 ${MOSS_DEFAULTS.cfg} / sd 默认 ${SD_DEFAULTS.cfg} / qwen 默认 ${QWEN_T2I_DEFAULTS.cfg}` },
                sampler: { type: "string", description: `采样器：moss 默认 ${MOSS_DEFAULTS.sampler} / sd 默认 ${SD_DEFAULTS.sampler} / qwen 默认 ${QWEN_T2I_DEFAULTS.sampler}` },
                scheduler: { type: "string", description: `调度器：moss 默认 ${MOSS_DEFAULTS.scheduler} / sd 默认 ${SD_DEFAULTS.scheduler} / qwen 默认 ${QWEN_T2I_DEFAULTS.scheduler}` },
                timeout_seconds: { type: "number", description: "等待上限（秒），默认 600" },
            },
            required: ["prompt", "out"],
            additionalProperties: false,
        },
    },
    {
        name: "comfyui_cutout_image",
        description:
            "用本地 ComfyUI 的 Qwen-Image 2.1 图生图做抠图：读取 input 指定的源图，去掉背景并输出透明底 RGBA PNG 到 out。源图会被上传复制到 ComfyUI/input；属于生成式重绘而非像素级精确抠像；首次加载模型可能需要两分钟。",
        inputSchema: {
            type: "object",
            properties: {
                input: { type: "string", description: "待抠图的源图片路径（png / jpg 等）" },
                out: { type: "string", description: "输出透明底 PNG 路径（如 GamePrograms/<工程>/assets/generated/hero-cutout.png）" },
                prompt: { type: "string", description: "编辑指令；缺省为去背景 + 透明底 + 保持主体不变的默认提示词" },
                negative_prompt: { type: "string", description: "负向提示词，默认空" },
                resolution: { type: "number", description: "参考图工作分辨率（32 的倍数，默认 1024；0 表示保持原尺寸取整）" },
                seed: { type: "number", description: "随机种子，-1 表示随机，默认 42" },
                steps: { type: "number", description: "采样步数，默认 25" },
                cfg: { type: "number", description: "CFG scale，默认 1.0" },
                sampler: { type: "string", description: "采样器，默认 euler" },
                scheduler: { type: "string", description: "调度器，默认 simple" },
                timeout_seconds: { type: "number", description: "等待上限（秒），默认 600" },
            },
            required: ["input", "out"],
            additionalProperties: false,
        },
    },
    {
        name: "comfyui_generate_model",
        description:
            `用本地 ComfyUI 的混元 3D 2.1 把参考图生成 3D 模型并保存 GLB 到 out：先用原生 Hunyuan3Dv2 节点生成白模（${HUNYUAN3D_DEFAULTS.model}，${HUNYUAN3D_DEFAULTS.steps} 步 / cfg ${HUNYUAN3D_DEFAULTS.cfg} / ${HUNYUAN3D_DEFAULTS.sampler}），默认再做多视图 PBR 贴图（albedo + metallic-roughness，${HUNYUAN3D_DEFAULTS.textureSize}px）后输出带贴图 GLB；paint=false 只出白模。参考图建议用纯色底单主体正面全身图（--preset front-view），不要用并排三视图；需先启动 ComfyUI，首次加载模型与生成可能需要数分钟。out 必须显式指向目标游戏工程内的文件。`,
        inputSchema: {
            type: "object",
            properties: {
                input: { type: "string", description: "参考图路径（png / jpg 等）" },
                out: { type: "string", description: "输出 GLB 路径（如 GamePrograms/<工程>/public/models/hero.glb）" },
                model: { type: "string", description: `白模 checkpoint 文件名，默认 ${HUNYUAN3D_DEFAULTS.model}` },
                resolution: { type: "number", description: `白模隐空间分辨率，默认 ${HUNYUAN3D_DEFAULTS.resolution}` },
                steps: { type: "number", description: `白模采样步数，默认 ${HUNYUAN3D_DEFAULTS.steps}` },
                cfg: { type: "number", description: `白模 CFG，默认 ${HUNYUAN3D_DEFAULTS.cfg}` },
                sampler: { type: "string", description: `白模采样器，默认 ${HUNYUAN3D_DEFAULTS.sampler}` },
                scheduler: { type: "string", description: `白模调度器，默认 ${HUNYUAN3D_DEFAULTS.scheduler}` },
                seed: { type: "number", description: "随机种子，-1 表示随机，默认 42" },
                paint: { type: "boolean", description: "是否做多视图 PBR 贴图，默认 true；false 只出白模" },
                paint_steps: { type: "number", description: `多视图生成步数，默认 ${HUNYUAN3D_DEFAULTS.paintSteps}` },
                paint_guidance_scale: { type: "number", description: `多视图 guidance scale，默认 ${HUNYUAN3D_DEFAULTS.paintGuidanceScale}` },
                view_size: { type: "number", description: `多视图渲染边长，默认 ${HUNYUAN3D_DEFAULTS.viewSize}` },
                texture_size: { type: "number", description: `PBR 贴图边长，默认 ${HUNYUAN3D_DEFAULTS.textureSize}` },
                unwrap_mesh: { type: "boolean", description: `是否自动展开 UV，默认 ${HUNYUAN3D_DEFAULTS.unwrapMesh}` },
                comfy_dir: { type: "string", description: "本机 ComfyUI 目录（PBR 阶段定位白模 GLB），缺省 COMFYUI_DIR 或默认目录" },
                timeout_seconds: { type: "number", description: "单阶段等待上限（秒），默认 1800" },
            },
            required: ["input", "out"],
            additionalProperties: false,
        },
    },
    {
        name: "comfyui_queue_status",
        description: "查看本地 ComfyUI 队列中正在运行与等待中的任务数量及内容。",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
        name: "comfyui_node_info",
        description: "读取本地 ComfyUI 单个节点的输入 / 输出定义（拼自定义工作流时查询节点参数）。",
        inputSchema: {
            type: "object",
            properties: {
                node: { type: "string", description: "节点类名，如 KSampler / CheckpointLoaderSimple" },
            },
            required: ["node"],
            additionalProperties: false,
        },
    },
    {
        name: "comfyui_interrupt",
        description: "中断本地 ComfyUI 当前正在执行的任务。",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
];

/**
 * 执行工具调用并返回可序列化结果；参数非法或 API 出错时抛错，由调用方转成 isError 响应。
 * @param {string} name 工具名
 * @param {object} args 工具参数对象（MCP tools/call 的 arguments）
 */
async function callTool(name, args = {}) {
    switch (name) {
        case "comfyui_status": {
            const stats = await getSystemStats(SERVER);
            const queue = await getQueue(SERVER);
            return {
                server: SERVER,
                system: stats.system,
                devices: stats.devices,
                queue_running: queue.queue_running?.length ?? 0,
                queue_pending: queue.queue_pending?.length ?? 0,
            };
        }
        case "comfyui_list_models": {
            const folder = args.folder ?? "checkpoints";
            const models = await listModels(SERVER, folder);
            return { folder, models };
        }
        case "comfyui_generate_image": {
            if (!args.prompt) throw new Error("缺少必填参数 prompt");
            if (!args.out) throw new Error("缺少必填参数 out（输出文件路径）");
            return generateText2Img({
                server: SERVER,
                engine: args.engine,
                prompt: args.prompt,
                outPath: args.out,
                model: args.model,
                negativePrompt: args.negative_prompt,
                width: args.width,
                height: args.height,
                seed: args.seed,
                steps: args.steps,
                cfg: args.cfg,
                sampler: args.sampler,
                scheduler: args.scheduler,
                timeoutMs: (args.timeout_seconds ?? 600) * 1000,
            });
        }
        case "comfyui_cutout_image": {
            if (!args.input) throw new Error("缺少必填参数 input（源图片路径）");
            if (!args.out) throw new Error("缺少必填参数 out（输出 PNG 路径）");
            return generateCutout({
                server: SERVER,
                inputPath: args.input,
                outPath: args.out,
                prompt: args.prompt,
                negativePrompt: args.negative_prompt,
                resolution: args.resolution,
                seed: args.seed,
                steps: args.steps,
                cfg: args.cfg,
                sampler: args.sampler,
                scheduler: args.scheduler,
                timeoutMs: (args.timeout_seconds ?? 600) * 1000,
            });
        }
        case "comfyui_generate_model": {
            if (!args.input) throw new Error("缺少必填参数 input（参考图路径）");
            if (!args.out) throw new Error("缺少必填参数 out（输出 GLB 路径）");
            return generateModel3D({
                server: SERVER,
                inputPath: args.input,
                outPath: args.out,
                model: args.model,
                resolution: args.resolution,
                steps: args.steps,
                cfg: args.cfg,
                sampler: args.sampler,
                scheduler: args.scheduler,
                seed: args.seed,
                paint: args.paint,
                paintSteps: args.paint_steps,
                paintGuidanceScale: args.paint_guidance_scale,
                viewSize: args.view_size,
                textureSize: args.texture_size,
                unwrapMesh: args.unwrap_mesh,
                comfyDir: args.comfy_dir,
                timeoutMs: (args.timeout_seconds ?? 1800) * 1000,
            });
        }
        case "comfyui_queue_status": {
            return getQueue(SERVER);
        }
        case "comfyui_node_info": {
            if (!args.node) throw new Error("缺少必填参数 node");
            return getObjectInfo(SERVER, args.node);
        }
        case "comfyui_interrupt": {
            return { result: await interrupt(SERVER) };
        }
        default:
            throw new Error(`未知工具：${name}`);
    }
}

/** 向 stdout 写入一条 JSON-RPC 消息（MCP stdio 使用换行分隔，不能输出多余日志）。 */
function writeMessage(message) {
    process.stdout.write(`${JSON.stringify(message)}\n`);
}

/** 写成功响应；通知（无 id）不响应。 */
function writeResult(id, result) {
    if (id === undefined) return;
    writeMessage({ jsonrpc: "2.0", id, result });
}

/** 写协议级错误响应（JSON-RPC error）。 */
function writeError(id, code, message) {
    if (id === undefined) return;
    writeMessage({ jsonrpc: "2.0", id, error: { code, message } });
}

/**
 * 处理单条 JSON-RPC 请求。
 * 支持 MCP 必需的方法：initialize / notifications/initialized / ping / tools/list / tools/call。
 * @param {object} message 解析后的 JSON-RPC 请求
 */
async function handleMessage(message) {
    const { id, method, params = {} } = message;
    try {
        switch (method) {
            case "initialize":
                writeResult(id, {
                    protocolVersion: params.protocolVersion ?? "2024-11-05",
                    capabilities: { tools: {} },
                    serverInfo: SERVER_INFO,
                });
                return;
            case "notifications/initialized":
                return;
            case "ping":
                writeResult(id, {});
                return;
            case "tools/list":
                writeResult(id, { tools: TOOLS });
                return;
            case "tools/call": {
                const name = params.name;
                try {
                    const result = await callTool(name, params.arguments ?? {});
                    writeResult(id, {
                        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                    });
                } catch (error) {
                    writeResult(id, {
                        content: [{ type: "text", text: `错误：${error.message}` }],
                        isError: true,
                    });
                }
                return;
            }
            default:
                writeError(id, -32601, `未实现的方法：${method}`);
        }
    } catch (error) {
        writeError(id, -32603, `MCP 服务器内部错误：${error.message}`);
    }
}

/** 启动 stdio 监听：逐行解析 JSON-RPC，解析失败返回 -32700。 */
function start() {
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on("line", (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let message;
        try {
            message = JSON.parse(trimmed);
        } catch (error) {
            writeError(null, -32700, `JSON 解析失败：${error.message}`);
            return;
        }
        void handleMessage(message);
    });
    console.error(`[comfyui-mcp] 已启动，目标 ComfyUI：${SERVER}`);
}

start();
