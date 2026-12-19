#!/usr/bin/env node
/**
 * Tools/Cli/Dust3D/glb_check.mjs —— GLB 导出物静态体检脚本（零依赖，仅 Node ≥ 22）。
 *
 * 定位：在 Dust3D 按三视图建完模并导出 `.glb` 之后、接入游戏工程之前跑一遍，
 *       报告三角面数、材质与贴图（内嵌 / 外部依赖）、骨骼与动画片段、世界空间包围盒，
 *       并用 `--max-tris` 校验三角面预算。命名遵循仓库规则 R-009 的校验类脚本约定
 *       （`<校验项>_check.*`）；它只读 GLB，不修改文件、不生成任何产物。
 *
 * 用法：
 *   node glb_check.mjs --input <模型.glb> [--max-tris 3000] [--json]
 *
 * 输入：--input / -i 指定的 `.glb` 文件（二进制 glTF 2.0）。
 * 输出：控制台中文体检报告；`--json` 时输出机器可读 JSON。不写文件。
 * 退出码：0 体检通过（含仅警告）；1 参数 / 解析错误或三角面数超过 `--max-tris` 预算。
 *
 * 说明：
 *   包围盒按 glTF 节点的 TRS / matrix 组合到世界空间后聚合各 mesh 的 POSITION accessor min/max 得到，
 *   是静态姿势的近似边界（不包含蒙皮动画形变）；朝向约定参考 Dust3D：+Y up、+Z forward、+X 为角色左侧。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

/** 命令行用法说明。 */
const USAGE = `用法：
  node glb_check.mjs --input <模型.glb> [--max-tris 3000] [--json]

参数：
  --input / -i <file.glb>   必填，待体检的 GLB 文件路径
  --max-tris <n>            可选，三角面预算上限；超出时报告失败并返回退出码 1
  --json                    输出 JSON 格式报告（默认输出中文可读报告）
  --help / -h               显示本帮助

说明：
  只读 GLB，不写文件；检查三角面数、材质 / 贴图内嵌情况、骨骼与动画数量、世界空间包围盒。
  --input 应指向目标游戏工程内的导出物（如 GamePrograms/<工程>/public/models/xxx.glb）。`;

/** GLB 文件头魔数（小端 "glTF"）。 */
const GLB_MAGIC = 0x46546c67;

/** GLB chunk 类型：JSON（"JSON"）与二进制（"BIN\\0"）。 */
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

/** 解析命令行参数；未知参数或缺取值时报错。 */
function parseArgs(argv) {
    const args = { json: false };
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
        const key = flag === "--input" || flag === "-i" ? "input" : flag === "--max-tris" ? "maxTris" : undefined;
        if (!key) throw new Error(`未知参数：${flag}`);
        const value = argv[i + 1];
        if (value === undefined || value.startsWith("--")) throw new Error(`参数 ${flag} 缺少取值`);
        args[key] = value;
        i += 1;
    }
    return args;
}

/** 把数字字符串转为数字，非法时抛出带参数名的错误。 */
function toNumber(value, name) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) throw new Error(`参数 ${name} 必须是数字，当前为：${value}`);
    return parsed;
}

/**
 * 解析 GLB 文件为 glTF JSON 与二进制 chunk。
 * @param {Buffer} buffer 完整的 GLB 字节
 * @returns {{gltf: any, bin: Buffer|null, version: number, declaredLength: number}}
 */
function parseGlb(buffer) {
    if (buffer.length < 12) throw new Error("文件过短，不是合法的 GLB");
    const magic = buffer.readUInt32LE(0);
    if (magic !== GLB_MAGIC) throw new Error("文件头不是 glTF 魔数，可能不是 GLB 文件");
    const version = buffer.readUInt32LE(4);
    const declaredLength = buffer.readUInt32LE(8);
    if (version !== 2) throw new Error(`仅支持 glTF 2.0 的 GLB，当前版本号：${version}`);
    if (declaredLength > buffer.length) {
        throw new Error(`GLB 文件被截断：头部声明 ${declaredLength} 字节，实际只有 ${buffer.length} 字节`);
    }

    let offset = 12;
    let gltf = null;
    let bin = null;
    while (offset + 8 <= declaredLength) {
        const chunkLength = buffer.readUInt32LE(offset);
        const chunkType = buffer.readUInt32LE(offset + 4);
        const start = offset + 8;
        const end = start + chunkLength;
        if (end > declaredLength) throw new Error(`GLB chunk 越界（类型 0x${chunkType.toString(16)}）`);
        const data = buffer.subarray(start, end);
        if (chunkType === CHUNK_JSON) gltf = JSON.parse(data.toString("utf8"));
        else if (chunkType === CHUNK_BIN) bin = data;
        offset = end;
    }
    if (!gltf) throw new Error("GLB 缺少 JSON chunk");
    return { gltf, bin, version, declaredLength };
}

/** 构造列主序单位矩阵（glTF 矩阵为列主序 16 元素）。 */
function identityMatrix() {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

/** 列主序 4×4 矩阵相乘（返回 a * b）。 */
function multiplyMatrices(a, b) {
    const out = new Array(16).fill(0);
    for (let col = 0; col < 4; col += 1) {
        for (let row = 0; row < 4; row += 1) {
            let sum = 0;
            for (let k = 0; k < 4; k += 1) sum += a[k * 4 + row] * b[col * 4 + k];
            out[col * 4 + row] = sum;
        }
    }
    return out;
}

/**
 * 把 glTF 节点的 matrix 或 TRS（平移 / 旋转四元数 / 缩放）合成为列主序 4×4 本地矩阵。
 * @param {any} node glTF 节点对象
 */
function nodeLocalMatrix(node) {
    if (Array.isArray(node.matrix) && node.matrix.length === 16) return node.matrix.slice();
    const [tx, ty, tz] = node.translation ?? [0, 0, 0];
    const [qx, qy, qz, qw] = node.rotation ?? [0, 0, 0, 1];
    const [sx, sy, sz] = node.scale ?? [1, 1, 1];
    const m = identityMatrix();
    // 旋转（四元数）+ 缩放（列主序列 0/1/2）
    m[0] = (1 - 2 * (qy * qy + qz * qz)) * sx;
    m[1] = 2 * (qx * qy + qz * qw) * sx;
    m[2] = 2 * (qx * qz - qy * qw) * sx;
    m[4] = 2 * (qx * qy - qz * qw) * sy;
    m[5] = (1 - 2 * (qx * qx + qz * qz)) * sy;
    m[6] = 2 * (qy * qz + qx * qw) * sy;
    m[8] = 2 * (qx * qz + qy * qw) * sz;
    m[9] = 2 * (qy * qz - qx * qw) * sz;
    m[10] = (1 - 2 * (qx * qx + qy * qy)) * sz;
    // 平移（列 3）
    m[12] = tx;
    m[13] = ty;
    m[14] = tz;
    return m;
}

/** 用列主序 4×4 矩阵变换一个三维点（忽略透视分量）。 */
function transformPoint(m, [x, y, z]) {
    return [
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
    ];
}

/**
 * 统计单个 primitive 的三角面数（按 glTF primitive.mode：4=TRIANGLES 默认 / 5=STRIP / 6=FAN）。
 * @param {any} primitive glTF primitive 对象
 * @param {any[]} accessors GLB 的 accessors 数组
 */
function countPrimitiveTriangles(primitive, accessors) {
    const mode = primitive.mode ?? 4;
    const indices = primitive.indices !== undefined ? accessors[primitive.indices] : undefined;
    const position = primitive.attributes?.POSITION !== undefined ? accessors[primitive.attributes.POSITION] : undefined;
    const vertexCount = indices?.count ?? position?.count ?? 0;
    if (mode === 4) return Math.floor(vertexCount / 3);
    if (mode === 5 || mode === 6) return Math.max(0, vertexCount - 2);
    return 0;
}

/**
 * 汇总 GLB 的体检数据（不抛异常的部分都在这里，解析错误由调用方处理）。
 * @param {any} gltf glTF JSON
 * @param {Buffer|null} bin 二进制 chunk（当前仅用于确认存在）
 */
function inspectGltf(gltf, bin) {
    const accessors = gltf.accessors ?? [];
    const meshes = gltf.meshes ?? [];
    const nodes = gltf.nodes ?? [];

    let primitiveCount = 0;
    let triangleCount = 0;
    let meshesWithBounds = 0;

    // 逐 mesh / primitive 统计三角面与原始包围盒（accessor 局部坐标）
    for (const mesh of meshes) {
        for (const primitive of mesh.primitives ?? []) {
            primitiveCount += 1;
            triangleCount += countPrimitiveTriangles(primitive, accessors);
        }
    }

    // 遍历场景节点树，把 POSITION accessor 的 8 个包围盒角点变换到世界空间
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    let visitedNodeCount = 0;

    const visit = (nodeIndex, parentMatrix) => {
        const node = nodes[nodeIndex];
        if (!node) return;
        visitedNodeCount += 1;
        const world = multiplyMatrices(parentMatrix, nodeLocalMatrix(node));
        if (node.mesh !== undefined) {
            const mesh = meshes[node.mesh];
            for (const primitive of mesh?.primitives ?? []) {
                const accessorIndex = primitive.attributes?.POSITION;
                if (accessorIndex === undefined) continue;
                const accessor = accessors[accessorIndex];
                if (!Array.isArray(accessor?.min) || !Array.isArray(accessor?.max)) continue;
                meshesWithBounds += 1;
                const [ax, ay, az] = accessor.min;
                const [bx, by, bz] = accessor.max;
                for (let corner = 0; corner < 8; corner += 1) {
                    const point = [
                        corner & 1 ? bx : ax,
                        corner & 2 ? by : ay,
                        corner & 4 ? bz : az,
                    ];
                    const worldPoint = transformPoint(world, point);
                    for (let axis = 0; axis < 3; axis += 1) {
                        if (worldPoint[axis] < min[axis]) min[axis] = worldPoint[axis];
                        if (worldPoint[axis] > max[axis]) max[axis] = worldPoint[axis];
                    }
                }
            }
        }
        for (const childIndex of node.children ?? []) visit(childIndex, world);
    };

    const scenes = gltf.scenes ?? [];
    if (scenes.length > 0) {
        const scene = scenes[gltf.scene ?? 0] ?? scenes[0];
        for (const rootIndex of scene.nodes ?? []) visit(rootIndex, identityMatrix());
    } else {
        for (let i = 0; i < nodes.length; i += 1) visit(i, identityMatrix());
    }

    // 贴图与图片：区分内嵌（bufferView 或 data URI）与外部文件依赖
    const images = gltf.images ?? [];
    const embeddedImages = [];
    const externalImages = [];
    for (const [index, image] of images.entries()) {
        const name = image.name ?? image.uri ?? `image-${index}`;
        if (typeof image.uri === "string" && image.uri.startsWith("data:")) embeddedImages.push(name);
        else if (typeof image.uri === "string" && image.uri.length > 0) externalImages.push(image.uri);
        else if (image.bufferView !== undefined) embeddedImages.push(name);
        else embeddedImages.push(name);
    }

    const animations = (gltf.animations ?? []).map((animation, index) => animation.name ?? `animation-${index}`);
    const joints = (gltf.skins ?? []).reduce(
        (sum, skin) => sum + (skin.joints?.length ?? 0),
        0,
    );

    const hasBounds = meshesWithBounds > 0;
    return {
        version: gltf.asset?.version ?? null,
        generator: gltf.asset?.generator ?? null,
        nodes: nodes.length,
        visitedNodes: visitedNodeCount,
        meshes: meshes.length,
        primitives: primitiveCount,
        triangles: triangleCount,
        materials: (gltf.materials ?? []).length,
        textures: (gltf.textures ?? []).length,
        images: images.length,
        embeddedImages,
        externalImages,
        skins: (gltf.skins ?? []).length,
        joints,
        animations,
        bounds: hasBounds
            ? {
                  min,
                  max,
                  size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
                  center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
              }
            : null,
        hasBinChunk: bin !== null,
    };
}

/** 把数值格式化为固定小数位，便于阅读包围盒尺寸。 */
function formatNumber(value) {
    return Number(value.toFixed(3)).toString();
}

/** 根据体检结果生成警告列表（空数组表示没有可提示问题）。 */
function collectWarnings(report) {
    const warnings = [];
    if (report.externalImages.length > 0) {
        warnings.push(`存在外部贴图引用，移动 GLB 时会丢贴图：${report.externalImages.join(", ")}`);
    }
    if (report.images === 0 && report.materials > 0) {
        warnings.push("存在材质但没有图片贴图（可能只用了基础色，确认是否符合预期）");
    }
    if (report.skins > 0 && report.animations.length === 0) {
        warnings.push("模型带骨骼但没有动画片段（确认是否需要绑骨动画）");
    }
    if (report.triangles === 0) {
        warnings.push("三角面数为 0（模型可能为空或只包含点 / 线图元）");
    }
    if (!report.bounds) {
        warnings.push("缺少 POSITION 包围盒信息，无法报告模型尺寸");
    }
    return warnings;
}

/** 输出中文可读报告。 */
function printReport(inputPath, fileSize, report, warnings) {
    console.log(`GLB 体检：${inputPath}`);
    console.log(`文件大小: ${fileSize} bytes | glTF 版本: ${report.version ?? "未知"} | 生成器: ${report.generator ?? "未知"}`);
    console.log(
        `网格: ${report.meshes} 个 mesh / ${report.primitives} 个 primitive | 三角面: ${report.triangles}` +
            (report.maxTris !== undefined ? `（预算上限 ${report.maxTris}）` : ""),
    );
    console.log(
        `材质: ${report.materials} | 贴图纹理: ${report.textures} | 图片: ${report.images}` +
            `（内嵌 ${report.embeddedImages.length}，外部 ${report.externalImages.length}）`,
    );
    console.log(
        `骨骼: ${report.skins} 个 skin / ${report.joints} 根骨骼 | 动画: ${report.animations.length}` +
            (report.animations.length > 0 ? `（${report.animations.join("、")}）` : ""),
    );
    if (report.bounds) {
        const { min, max, size, center } = report.bounds;
        console.log(
            `包围盒（世界空间，未含动画形变）: 宽(X) ${formatNumber(size[0])} × 高(Y) ${formatNumber(size[1])} × 深(Z) ${formatNumber(size[2])}`,
        );
        console.log(
            `  Y 范围: [${formatNumber(min[1])}, ${formatNumber(max[1])}] | 中心: (${formatNumber(center[0])}, ${formatNumber(center[1])}, ${formatNumber(center[2])})`,
        );
    } else {
        console.log("包围盒: 无 POSITION accessor min/max 信息");
    }
    if (warnings.length === 0) {
        console.log("检查结果: ✅ 未发现警告");
    } else {
        console.log("检查结果: ⚠️ 有提示项");
        for (const warning of warnings) console.log(`  - ${warning}`);
    }
    if (report.maxTris !== undefined) {
        const over = report.triangles > report.maxTris;
        console.log(`三角面预算: ${over ? "❌ 超出" : "✅ 通过"}（${report.triangles} / ${report.maxTris}）`);
    }
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        console.log(USAGE);
        return;
    }
    if (!args.input) throw new Error("缺少 --input（待体检的 GLB 文件路径）");
    const maxTris = args.maxTris !== undefined ? toNumber(args.maxTris, "--max-tris") : undefined;
    if (maxTris !== undefined && (!Number.isInteger(maxTris) || maxTris <= 0)) {
        throw new Error(`--max-tris 必须是正整数，当前为：${args.maxTris}`);
    }

    const inputPath = path.resolve(args.input);
    const buffer = await readFile(inputPath);
    const { gltf, bin } = parseGlb(buffer);
    const report = inspectGltf(gltf, bin);
    report.maxTris = maxTris;

    const warnings = collectWarnings(report);
    if (maxTris !== undefined && report.triangles > maxTris) {
        warnings.push(`三角面数 ${report.triangles} 超过预算上限 ${maxTris}`);
    }

    if (args.json) {
        console.log(JSON.stringify({ file: inputPath, size: buffer.length, ...report, warnings }, null, 2));
    } else {
        printReport(inputPath, buffer.length, report, warnings);
    }

    if (maxTris !== undefined && report.triangles > maxTris) process.exitCode = 1;
}

main().catch((error) => {
    console.error(`错误：${error.message}`);
    process.exitCode = 1;
});
