#!/usr/bin/env node
/**
 * Tools/Cli/PixelSearch/pixel_check.mjs —— 像素素材与 Aseprite 图集静态体检脚本（零依赖，仅 Node ≥ 22）。
 *
 * 定位：把 ComfyUI 底图经 Aseprite 重绘、导出 16×16 小件或 32/48 角色 PNG / spritesheet 之后、
 *       接入游戏工程之前跑一遍，检查像素网格尺寸、可见颜色数、透明通道与半透明脏边、
 *       以及 Aseprite 导出 JSON 图集的帧边界 / 尺寸 / tag。命名遵循仓库规则 R-009 的校验类脚本约定
 *       （`<校验项>_check.*`）；只读文件，不写任何产物。
 *
 * 用法：
 *   node pixel_check.mjs --input <素材.png> [--size 16|32|48|WxH] [--max-colors 32]
 *        [--require-transparent] [--sheet <图集.json>] [--frame-size WxH] [--json]
 *
 * 输入：--input 指定的 8-bit 非隔行 PNG（RGBA / RGB / 索引色 / 灰度）；可选 --sheet 指定的 Aseprite JSON。
 * 输出：控制台中文体检报告；--json 时输出机器可读 JSON。不写文件。
 * 退出码：0 通过（允许仅有警告）；1 参数 / 解析错误或存在校验失败项
 *         （尺寸不符 / 超出颜色上限 / 缺少透明底 / 图集帧越界等）。
 *
 * 说明：
 *   - 颜色数按「可见像素（alpha > 0）的 RGB」去重统计，完全透明像素的 RGB 不计入。
 *   - 半透明像素（0 < alpha < 255）默认只给警告：像素画通常应保持硬边透明，避免抗锯齿脏边。
 *   - Aseprite 图集 JSON 同时支持 hash 格式（frames 为对象）与 array 格式（frames 为数组）。
 *   - 像素素材不要用 Qwen 抠图去背景（生成式重绘会破坏像素网格），应在 Aseprite 里用色键 / 重绘处理。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";

/** PNG 文件签名（8 字节）。 */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** PNG colorType → 通道数与中文名。 */
const COLOR_TYPES = {
    0: { channels: 1, name: "灰度" },
    2: { channels: 3, name: "RGB" },
    3: { channels: 1, name: "索引色" },
    4: { channels: 2, name: "灰度+透明" },
    6: { channels: 4, name: "RGBA" },
};

/** 命令行用法说明。 */
const USAGE = `用法：
  node pixel_check.mjs --input <素材.png> [--size 16|32|48|WxH] [--max-colors 32]
       [--require-transparent] [--sheet <图集.json>] [--frame-size WxH] [--json]

参数：
  --input / -i <file.png>   必填，待体检的 PNG 像素素材
  --size <N|WxH>            可选，期望尺寸（如 16、48、32x48），不符则失败
  --max-colors <n>          可选，可见颜色上限（像素画建议 16~32），超出则失败
  --require-transparent     可选，要求存在透明像素（alpha = 0），否则失败
  --sheet <file.json>       可选，Aseprite 导出的 spritesheet JSON（hash / array 格式）
  --frame-size <N|WxH>      可选，配合 --sheet 校验每一帧的尺寸（按 spriteSourceSize 或 frame）
  --json                    输出 JSON 格式报告
  --help / -h               显示本帮助

说明：
  只读文件，不写产物；检查尺寸、颜色数、透明度 / 半透明脏边，以及图集帧越界与 meta 尺寸一致性。
  --input 应指向目标游戏工程内的素材（如 GamePrograms/<工程>/public/assets/pixel/xxx.png）。`;

/** 解析命令行参数；未知参数、缺取值与二选一冲突时报错。 */
function parseArgs(argv) {
    const args = { json: false, requireTransparent: false };
    const valueFlags = new Map([
        ["--input", "input"],
        ["-i", "input"],
        ["--size", "size"],
        ["--max-colors", "maxColors"],
        ["--sheet", "sheet"],
        ["--frame-size", "frameSize"],
    ]);
    for (let i = 0; i < argv.length; i += 1) {
        const flag = argv[i];
        if (flag === "--help" || flag === "-h") {
            args.help = true;
            continue;
        }
        if (flag === "--json") {
            args.json = true;
            continue;
        }
        if (flag === "--require-transparent") {
            args.requireTransparent = true;
            continue;
        }
        const key = valueFlags.get(flag);
        if (!key) throw new Error(`未知参数：${flag}`);
        const value = argv[i + 1];
        if (value === undefined || value.startsWith("--")) throw new Error(`参数 ${flag} 缺少取值`);
        args[key] = value;
        i += 1;
    }
    return args;
}

/** 把尺寸字符串解析成 { width, height }：`N` 表示正方形，`WxH` 表示宽×高。 */
function parseSize(text, name) {
    const match = /^(\d+)(?:x(\d+))?$/.exec(String(text).trim());
    if (!match) throw new Error(`参数 ${name} 需为 N 或 WxH（如 16、32x48），当前为：${text}`);
    const width = Number(match[1]);
    const height = match[2] !== undefined ? Number(match[2]) : width;
    if (width <= 0 || height <= 0) throw new Error(`参数 ${name} 的宽高必须为正整数：${text}`);
    return { width, height };
}

/** 把整数参数解析成正整数。 */
function parsePositiveInt(text, name) {
    const value = Number(text);
    if (!Number.isInteger(value) || value <= 0) {
        throw new Error(`参数 ${name} 必须是正整数，当前为：${text}`);
    }
    return value;
}

/**
 * 解码 PNG：解析 IHDR / PLTE / tRNS / IDAT，解压并反滤波成 RGBA 像素。
 * 仅支持 8-bit、非隔行的 PNG（Aseprite / 常规导出工具默认输出都属于这一范围）。
 *
 * @param {Buffer} buffer 完整 PNG 字节
 * @returns {{width:number,height:number,bitDepth:number,colorType:number,colorName:string,stats:object}}
 */
function decodePng(buffer) {
    if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
        throw new Error("文件头不是 PNG 签名，可能不是 PNG 文件");
    }

    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = -1;
    let interlace = 0;
    let palette = null;
    let transparency = null;
    const idatChunks = [];

    let offset = 8;
    while (offset + 8 <= buffer.length) {
        const chunkLength = buffer.readUInt32BE(offset);
        const chunkType = buffer.toString("ascii", offset + 4, offset + 8);
        const dataStart = offset + 8;
        const dataEnd = dataStart + chunkLength;
        if (dataEnd + 4 > buffer.length) throw new Error(`PNG chunk ${chunkType} 越界`);
        const data = buffer.subarray(dataStart, dataEnd);
        if (chunkType === "IHDR") {
            width = data.readUInt32BE(0);
            height = data.readUInt32BE(4);
            bitDepth = data[8];
            colorType = data[9];
            interlace = data[12];
        } else if (chunkType === "PLTE") {
            palette = data;
        } else if (chunkType === "tRNS") {
            transparency = data;
        } else if (chunkType === "IDAT") {
            idatChunks.push(data);
        } else if (chunkType === "IEND") {
            break;
        }
        offset = dataEnd + 4;
    }

    if (!width || !height) throw new Error("PNG 缺少 IHDR 或尺寸非法");
    if (bitDepth !== 8) throw new Error(`仅支持 8-bit PNG，当前位深：${bitDepth}`);
    if (interlace !== 0) throw new Error("不支持隔行扫描（interlace）PNG，请导出非隔行 PNG");
    const colorInfo = COLOR_TYPES[colorType];
    if (!colorInfo) throw new Error(`不支持的 PNG colorType：${colorType}`);

    const channels = colorInfo.channels;
    const stride = width * channels;
    const raw = zlib.inflateSync(Buffer.concat(idatChunks));
    if (raw.length < height * (stride + 1)) {
        throw new Error("PNG 解压后的像素数据长度不足（文件可能损坏）");
    }

    // 逐扫描线反滤波（filter 0 None / 1 Sub / 2 Up / 3 Average / 4 Paeth）
    const pixels = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y += 1) {
        const rowStart = y * (stride + 1);
        const filter = raw[rowStart];
        const outStart = y * stride;
        for (let x = 0; x < stride; x += 1) {
            const rawByte = raw[rowStart + 1 + x];
            const left = x >= channels ? pixels[outStart + x - channels] : 0;
            const up = y > 0 ? pixels[outStart - stride + x] : 0;
            const upLeft = y > 0 && x >= channels ? pixels[outStart - stride + x - channels] : 0;
            let value;
            if (filter === 0) value = rawByte;
            else if (filter === 1) value = rawByte + left;
            else if (filter === 2) value = rawByte + up;
            else if (filter === 3) value = rawByte + Math.floor((left + up) / 2);
            else if (filter === 4) {
                // Paeth 预测器
                const p = left + up - upLeft;
                const pa = Math.abs(p - left);
                const pb = Math.abs(p - up);
                const pc = Math.abs(p - upLeft);
                const predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
                value = rawByte + predictor;
            } else {
                throw new Error(`未知 PNG 扫描线滤波类型：${filter}`);
            }
            pixels[outStart + x] = value & 0xff;
        }
    }

    // 统计可见颜色、透明 / 不透明 / 半透明像素
    const colors = new Map();
    let transparentPixels = 0;
    let opaquePixels = 0;
    let semiTransparentPixels = 0;
    const readPixel = (x, y) => {
        const base = y * stride + x * channels;
        if (colorType === 6) return [pixels[base], pixels[base + 1], pixels[base + 2], pixels[base + 3]];
        if (colorType === 2) return [pixels[base], pixels[base + 1], pixels[base + 2], 255];
        if (colorType === 0) return [pixels[base], pixels[base], pixels[base], 255];
        if (colorType === 4) return [pixels[base], pixels[base], pixels[base], pixels[base + 1]];
        // 索引色：从 PLTE 取 RGB，从 tRNS 取透明度
        const index = pixels[base];
        if (!palette || index * 3 + 2 >= palette.length) {
            throw new Error(`索引色 PNG 的像素索引 ${index} 超出 PLTE 调色板范围`);
        }
        const alpha = transparency && index < transparency.length ? transparency[index] : 255;
        return [palette[index * 3], palette[index * 3 + 1], palette[index * 3 + 2], alpha];
    };

    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const [r, g, b, a] = readPixel(x, y);
            if (a === 0) {
                transparentPixels += 1;
                continue;
            }
            if (a === 255) opaquePixels += 1;
            else semiTransparentPixels += 1;
            const key = `${r},${g},${b}`;
            colors.set(key, (colors.get(key) ?? 0) + 1);
        }
    }

    return {
        width,
        height,
        bitDepth,
        colorType,
        colorName: colorInfo.name,
        stats: {
            uniqueColors: colors.size,
            transparentPixels,
            opaquePixels,
            semiTransparentPixels,
        },
    };
}

/**
 * 解析并校验 Aseprite 导出的 spritesheet JSON（支持 hash / array 两种 frames 格式）。
 * @param {any} json 解析后的 JSON 对象
 * @param {{width:number,height:number}|null} expectedFrameSize --frame-size 选项
 * @returns {{metaSize:{w:number,h:number}|null, frameCount:number, tags:Array<{name:string,from:number,to:number}>, rotatedFrames:number, trimmedFrames:number, outOfBounds:string[], frameSizeMismatches:string[]}}
 */
function inspectSheet(json, expectedFrameSize) {
    const framesRaw = json.frames;
    if (!framesRaw || (Array.isArray(framesRaw) && framesRaw.length === 0)) {
        throw new Error("图集 JSON 缺少 frames 或 frames 为空");
    }
    const entries = Array.isArray(framesRaw)
        ? framesRaw.map((value, index) => ({ name: value.filename ?? `frame-${index}`, frameData: value }))
        : Object.entries(framesRaw).map(([name, frameData]) => ({ name, frameData }));

    const metaSize = json.meta?.size ? { w: json.meta.size.w, h: json.meta.size.h } : null;
    const tags = (json.meta?.frameTags ?? []).map((tag) => ({ name: tag.name, from: tag.from, to: tag.to }));
    const outOfBounds = [];
    const frameSizeMismatches = [];
    let rotatedFrames = 0;
    let trimmedFrames = 0;

    for (const { name, frameData } of entries) {
        const rect = frameData.frame;
        if (!rect) {
            outOfBounds.push(`${name}：缺少 frame 矩形`);
            continue;
        }
        if (frameData.rotated) rotatedFrames += 1;
        if (frameData.trimmed) trimmedFrames += 1;
        // Aseprite rotated 帧在图上占用的宽高互换
        const occupiedWidth = frameData.rotated ? rect.h : rect.w;
        const occupiedHeight = frameData.rotated ? rect.w : rect.h;
        if (rect.x < 0 || rect.y < 0 || rect.w <= 0 || rect.h <= 0) {
            outOfBounds.push(`${name}：frame 矩形非法（x=${rect.x}, y=${rect.y}, w=${rect.w}, h=${rect.h}）`);
        } else if (metaSize && (rect.x + occupiedWidth > metaSize.w || rect.y + occupiedHeight > metaSize.h)) {
            outOfBounds.push(
                `${name}：frame 超出图集 ${metaSize.w}x${metaSize.h}（x=${rect.x}, y=${rect.y}, ${occupiedWidth}x${occupiedHeight}）`,
            );
        }
        if (expectedFrameSize) {
            const source = frameData.spriteSourceSize ?? rect;
            if (source.w !== expectedFrameSize.width || source.h !== expectedFrameSize.height) {
                frameSizeMismatches.push(
                    `${name}：帧尺寸 ${source.w}x${source.h} 与期望 ${expectedFrameSize.width}x${expectedFrameSize.height} 不符`,
                );
            }
        }
    }

    return {
        metaSize,
        frameCount: entries.length,
        tags,
        rotatedFrames,
        trimmedFrames,
        outOfBounds,
        frameSizeMismatches,
    };
}

/** 输出中文可读报告。 */
function printReport(inputPath, png, sheetPath, sheet, failures, warnings) {
    console.log(`像素素材体检：${inputPath}`);
    console.log(
        `尺寸: ${png.width}x${png.height} | 位深: ${png.bitDepth} | 颜色类型: ${png.colorName}(${png.colorType}) | 非隔行`,
    );
    console.log(
        `颜色: ${png.stats.uniqueColors} 种（可见像素） | 透明: ${png.stats.transparentPixels} | 不透明: ${png.stats.opaquePixels} | 半透明: ${png.stats.semiTransparentPixels}`,
    );
    if (sheet) {
        console.log(
            `图集: ${sheetPath} | meta 尺寸: ${sheet.metaSize ? `${sheet.metaSize.w}x${sheet.metaSize.h}` : "未知"} | 帧数: ${sheet.frameCount}` +
                ` | 旋转帧: ${sheet.rotatedFrames} | 裁剪帧: ${sheet.trimmedFrames}`,
        );
        if (sheet.tags.length > 0) {
            console.log(`  tags: ${sheet.tags.map((tag) => `${tag.name}(${tag.from}~${tag.to})`).join("、")}`);
        }
    }
    if (failures.length > 0) {
        console.log("检查结果: ❌ 失败");
        for (const item of failures) console.log(`  - ${item}`);
    } else {
        console.log("检查结果: ✅ 通过");
    }
    if (warnings.length > 0) {
        console.log("提示:");
        for (const item of warnings) console.log(`  - ${item}`);
    }
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        console.log(USAGE);
        return;
    }
    if (!args.input) throw new Error("缺少 --input（待体检的像素素材 PNG 路径）");
    const expectedSize = args.size !== undefined ? parseSize(args.size, "--size") : null;
    const maxColors = args.maxColors !== undefined ? parsePositiveInt(args.maxColors, "--max-colors") : null;
    const frameSize = args.frameSize !== undefined ? parseSize(args.frameSize, "--frame-size") : null;
    if (frameSize && !args.sheet) throw new Error("--frame-size 需要配合 --sheet 使用");

    const inputPath = path.resolve(args.input);
    const buffer = await readFile(inputPath);
    const png = decodePng(buffer);

    const failures = [];
    const warnings = [];
    if (expectedSize && (png.width !== expectedSize.width || png.height !== expectedSize.height)) {
        failures.push(`尺寸 ${png.width}x${png.height} 与期望 ${expectedSize.width}x${expectedSize.height} 不符`);
    }
    if (maxColors !== null && png.stats.uniqueColors > maxColors) {
        failures.push(`可见颜色数 ${png.stats.uniqueColors} 超过上限 ${maxColors}`);
    }
    if (args.requireTransparent && png.stats.transparentPixels === 0) {
        failures.push("要求透明底（存在 alpha = 0 的像素），但当前没有透明像素");
    }
    if (png.stats.semiTransparentPixels > 0) {
        warnings.push(`存在 ${png.stats.semiTransparentPixels} 个半透明像素（像素画通常应保持硬边，确认不是抗锯齿脏边）`);
    }

    let sheet = null;
    let sheetPath = null;
    if (args.sheet) {
        sheetPath = path.resolve(args.sheet);
        const sheetJson = JSON.parse(await readFile(sheetPath, "utf8"));
        sheet = inspectSheet(sheetJson, frameSize);
        if (sheet.outOfBounds.length > 0) failures.push(...sheet.outOfBounds.map((item) => `图集越界：${item}`));
        if (sheet.frameSizeMismatches.length > 0) {
            failures.push(...sheet.frameSizeMismatches.map((item) => `图集帧尺寸：${item}`));
        }
        if (sheet.metaSize && (sheet.metaSize.w !== png.width || sheet.metaSize.h !== png.height)) {
            failures.push(
                `图集 JSON 的 meta.size（${sheet.metaSize.w}x${sheet.metaSize.h}）与 PNG 尺寸（${png.width}x${png.height}）不一致`,
            );
        }
    }

    if (args.json) {
        console.log(
            JSON.stringify(
                {
                    file: inputPath,
                    sizeBytes: buffer.length,
                    width: png.width,
                    height: png.height,
                    bitDepth: png.bitDepth,
                    colorType: png.colorType,
                    ...png.stats,
                    sheet: sheet ? { file: sheetPath, ...sheet } : null,
                    failures,
                    warnings,
                    ok: failures.length === 0,
                },
                null,
                2,
            ),
        );
    } else {
        printReport(inputPath, png, sheetPath, sheet, failures, warnings);
    }

    if (failures.length > 0) process.exitCode = 1;
}

main().catch((error) => {
    console.error(`错误：${error.message}`);
    process.exitCode = 1;
});
