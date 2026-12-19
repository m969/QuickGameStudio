/**
 * render · 地形程序化贴图
 *
 * 定位：为地面平面生成可无缝平铺的草地/苔藓/泥土/碎石纹理，替代单色地面。
 *       全部用确定性噪声 + Canvas 2D 绘制，不引入外部图片资源；只在 render 层运行。
 *
 * 输入：
 *   repeatX / repeatY  贴图在平面 X / Z 方向的重复次数（由地面世界尺寸 / 平铺块尺寸算出）
 *   anisotropy         各向异性过滤上限（取渲染器能力，避免俯视斜角下纹理糊成一片）
 * 输出：
 *   GroundTextures { map, bumpMap, dispose() }
 *   map 为 sRGB 颜色贴图，bumpMap 为灰度高度图；dispose() 释放两张纹理占用的 GPU 资源。
 * 副作用：创建临时 canvas 与 CanvasTexture；不挂载到 DOM。
 */
import * as THREE from "three";
import { PALETTE } from "./palette.ts";

const TEXTURE_SIZE = 512;
const SEED = 0x51c0ffee;

interface NoiseLayer {
    size: number;
    values: Float32Array;
}

interface Point {
    x: number;
    y: number;
}

interface Stone {
    x: number;
    y: number;
    radius: number;
    alpha: number;
    points: readonly Point[];
}

interface GrassBlade {
    dx: number;
    bend: number;
    length: number;
}

interface GrassTuft {
    x: number;
    y: number;
    blades: readonly GrassBlade[];
    light: boolean;
}

interface Crack {
    x: number;
    y: number;
    width: number;
    points: readonly Point[];
}

export interface GroundTextures {
    map: THREE.CanvasTexture;
    bumpMap: THREE.CanvasTexture;
    dispose(): void;
}

/** 固定种子随机数：每次启动纹理一致，避免地面观感随机漂移。 */
function createRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function createLayer(size: number, random: () => number): NoiseLayer {
    const values = new Float32Array(size * size);
    for (let i = 0; i < values.length; i += 1) values[i] = random();
    return { size, values };
}

function smooth(t: number): number {
    return t * t * (3 - 2 * t);
}

function mix(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
    const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
}

function clampByte(value: number): number {
    return Math.max(0, Math.min(255, Math.round(value)));
}

/** 周期性双线性采样：晶格在边界回卷，保证贴图四边可无缝衔接。 */
function sampleLayer(layer: NoiseLayer, u: number, v: number): number {
    const { size, values } = layer;
    const x = u * size;
    const y = v * size;
    const x0 = Math.floor(x) % size;
    const y0 = Math.floor(y) % size;
    const x1 = (x0 + 1) % size;
    const y1 = (y0 + 1) % size;
    const tx = smooth(x - Math.floor(x));
    const ty = smooth(y - Math.floor(y));
    const top = mix(values[y0 * size + x0], values[y0 * size + x1], tx);
    const bottom = mix(values[y1 * size + x0], values[y1 * size + x1], tx);
    return mix(top, bottom, ty);
}

function createCanvas(size: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("ground texture: 当前浏览器不支持 2D Canvas");
    return { canvas, ctx };
}

function rgba(color: readonly [number, number, number], alpha: number): string {
    return `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${alpha})`;
}

/** 把要素画到九宫格副本上：靠近边界的要素在另一侧重复，平铺时不会出现断口。 */
function drawWrapped(x: number, y: number, radius: number, draw: (px: number, py: number) => void): void {
    for (let ox = -TEXTURE_SIZE; ox <= TEXTURE_SIZE; ox += TEXTURE_SIZE) {
        for (let oy = -TEXTURE_SIZE; oy <= TEXTURE_SIZE; oy += TEXTURE_SIZE) {
            const px = x + ox;
            const py = y + oy;
            if (px + radius < 0 || px - radius > TEXTURE_SIZE) continue;
            if (py + radius < 0 || py - radius > TEXTURE_SIZE) continue;
            draw(px, py);
        }
    }
}

function polygonPath(ctx: CanvasRenderingContext2D, points: readonly Point[]): void {
    ctx.beginPath();
    for (let i = 0; i < points.length; i += 1) {
        const point = points[i];
        if (i === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
    }
    ctx.closePath();
}

/** 生成地面颜色贴图与高度贴图；两张画布共用同一套特征位置，凹凸与颜色对齐。 */
export function createGroundTextures(repeatX: number, repeatY: number, anisotropy: number): GroundTextures {
    const random = createRandom(SEED);
    const palette = PALETTE.groundTexture;

    const layers = {
        macro: createLayer(4, random),
        mid: createLayer(8, random),
        detail: createLayer(16, random),
        grain: createLayer(32, random),
        moss: createLayer(6, random),
        dirt: createLayer(10, random),
    };

    const colorTarget = createCanvas(TEXTURE_SIZE);
    const bumpTarget = createCanvas(TEXTURE_SIZE);
    const colorImage = colorTarget.ctx.createImageData(TEXTURE_SIZE, TEXTURE_SIZE);
    const bumpImage = bumpTarget.ctx.createImageData(TEXTURE_SIZE, TEXTURE_SIZE);

    for (let y = 0; y < TEXTURE_SIZE; y += 1) {
        const v = (y + 0.5) / TEXTURE_SIZE;
        for (let x = 0; x < TEXTURE_SIZE; x += 1) {
            const u = (x + 0.5) / TEXTURE_SIZE;
            const macro = sampleLayer(layers.macro, u, v);
            const mid = sampleLayer(layers.mid, u, v);
            const detail = sampleLayer(layers.detail, u, v);
            const grain = sampleLayer(layers.grain, u, v);
            const moss = sampleLayer(layers.moss, u, v);
            const dirt = sampleLayer(layers.dirt, u, v);

            const height = macro * 0.44 + mid * 0.3 + detail * 0.19 + grain * 0.07;
            const t = smoothstep(0.28, 0.72, height);

            let r = mix(palette.dark[0], palette.light[0], t);
            let g = mix(palette.dark[1], palette.light[1], t);
            let b = mix(palette.dark[2], palette.light[2], t);

            // 苔藓斑块偏青，泥土斑块偏暖，叠在明暗底噪上形成层次。
            const mossMix = smoothstep(0.52, 0.78, moss) * (0.4 + 0.25 * smoothstep(0.35, 0.7, mid));
            r = mix(r, palette.moss[0], mossMix);
            g = mix(g, palette.moss[1], mossMix);
            b = mix(b, palette.moss[2], mossMix);

            // 不规则泥土斑块：核心偏深褐，边缘压一圈暗色过渡，贴着 MOSS 参考图的裸土质感。
            const dirtCore = smoothstep(0.54, 0.7, dirt);
            const dirtRim = smoothstep(0.46, 0.56, dirt) * (1 - smoothstep(0.56, 0.64, dirt));
            const dirtMix = dirtCore * 0.72;
            r = mix(r, palette.dirt[0], dirtMix);
            g = mix(g, palette.dirt[1], dirtMix);
            b = mix(b, palette.dirt[2], dirtMix);
            const rimMix = dirtRim * 0.3;
            r = mix(r, palette.crack[0], rimMix);
            g = mix(g, palette.crack[1], rimMix);
            b = mix(b, palette.crack[2], rimMix);

            const speck = (grain - 0.5) * 16 + (detail - 0.5) * 8;
            const index = (y * TEXTURE_SIZE + x) * 4;
            colorImage.data[index] = clampByte(r + speck);
            colorImage.data[index + 1] = clampByte(g + speck);
            colorImage.data[index + 2] = clampByte(b + speck);
            colorImage.data[index + 3] = 255;

            const bump = 96 + height * 96 + (grain - 0.5) * 24;
            const bumpByte = clampByte(bump);
            bumpImage.data[index] = bumpByte;
            bumpImage.data[index + 1] = bumpByte;
            bumpImage.data[index + 2] = bumpByte;
            bumpImage.data[index + 3] = 255;
        }
    }

    const colorCtx = colorTarget.ctx;
    const bumpCtx = bumpTarget.ctx;
    colorCtx.putImageData(colorImage, 0, 0);
    bumpCtx.putImageData(bumpImage, 0, 0);

    /** 采样某个噪声层在贴图像素坐标处的值：用于把草叶/碎石/裂纹摆在对应地貌上。 */
    const sampleAt = (layer: NoiseLayer, x: number, y: number): number => {
        const wrappedX = ((x % TEXTURE_SIZE) + TEXTURE_SIZE) % TEXTURE_SIZE;
        const wrappedY = ((y % TEXTURE_SIZE) + TEXTURE_SIZE) % TEXTURE_SIZE;
        return sampleLayer(layer, (wrappedX + 0.5) / TEXTURE_SIZE, (wrappedY + 0.5) / TEXTURE_SIZE);
    };

    /** 按地貌条件挑一个落点（最多尝试 200 次，失败退回纯随机）。 */
    const pickPoint = (accept: (x: number, y: number) => boolean): { x: number; y: number } => {
        for (let attempt = 0; attempt < 200; attempt += 1) {
            const x = random() * TEXTURE_SIZE;
            const y = random() * TEXTURE_SIZE;
            if (accept(x, y)) return { x, y };
        }
        return { x: random() * TEXTURE_SIZE, y: random() * TEXTURE_SIZE };
    };

    // 大块苔藓晕染：先铺柔和色斑，再叠具体草叶与碎石。
    for (let i = 0; i < 20; i += 1) {
        const x = random() * TEXTURE_SIZE;
        const y = random() * TEXTURE_SIZE;
        const radius = 18 + random() * 34;
        drawWrapped(x, y, radius, (px, py) => {
            const gradient = colorCtx.createRadialGradient(px, py, radius * 0.15, px, py, radius);
            gradient.addColorStop(0, rgba(palette.moss, 0.2));
            gradient.addColorStop(1, rgba(palette.moss, 0));
            colorCtx.fillStyle = gradient;
            colorCtx.beginPath();
            colorCtx.arc(px, py, radius, 0, Math.PI * 2);
            colorCtx.fill();
        });
        drawWrapped(x, y, radius, (px, py) => {
            const gradient = bumpCtx.createRadialGradient(px, py, radius * 0.15, px, py, radius);
            gradient.addColorStop(0, "rgba(255, 255, 255, 0.1)");
            gradient.addColorStop(1, "rgba(255, 255, 255, 0)");
            bumpCtx.fillStyle = gradient;
            bumpCtx.beginPath();
            bumpCtx.arc(px, py, radius, 0, Math.PI * 2);
            bumpCtx.fill();
        });
    }

    // 裸土上的碎石簇 + 零散小石：对齐 MOSS 参考图里泥土斑块配浅灰石块的构图。
    const stones: Stone[] = [];
    const addStone = (sourceX: number, sourceY: number, radius: number): void => {
        const x = ((sourceX % TEXTURE_SIZE) + TEXTURE_SIZE) % TEXTURE_SIZE;
        const y = ((sourceY % TEXTURE_SIZE) + TEXTURE_SIZE) % TEXTURE_SIZE;
        const vertexCount = 6 + Math.floor(random() * 3);
        const points: Point[] = [];
        for (let k = 0; k < vertexCount; k += 1) {
            const angle = (k / vertexCount) * Math.PI * 2 + (random() - 0.5) * 0.28;
            const rr = radius * (0.7 + random() * 0.46);
            points.push({ x: Math.cos(angle) * rr, y: Math.sin(angle) * rr * 0.72 });
        }
        stones.push({ x, y, radius, alpha: 0.4 + random() * 0.24, points });
    };
    for (let cluster = 0; cluster < 13; cluster += 1) {
        const center = pickPoint((x, y) => sampleAt(layers.dirt, x, y) > 0.54);
        const count = 2 + Math.floor(random() * 3);
        for (let k = 0; k < count; k += 1) {
            const angle = random() * Math.PI * 2;
            const distance = random() * 15;
            addStone(center.x + Math.cos(angle) * distance, center.y + Math.sin(angle) * distance, 3.5 + random() * 6);
        }
    }
    for (let i = 0; i < 22; i += 1) {
        const point = pickPoint((x, y) => sampleAt(layers.dirt, x, y) > 0.4);
        addStone(point.x, point.y, 2.2 + random() * 4);
    }
    for (const stone of stones) {
        drawWrapped(stone.x, stone.y, stone.radius * 1.7, (px, py) => {
            colorCtx.save();
            colorCtx.translate(px + stone.radius * 0.14, py + stone.radius * 0.22);
            colorCtx.fillStyle = rgba(palette.crack, 0.36);
            polygonPath(colorCtx, stone.points);
            colorCtx.fill();
            colorCtx.restore();

            colorCtx.save();
            colorCtx.translate(px, py);
            colorCtx.fillStyle = rgba(palette.stone, stone.alpha);
            polygonPath(colorCtx, stone.points);
            colorCtx.fill();
            colorCtx.strokeStyle = rgba(palette.stoneLight, 0.28);
            colorCtx.lineWidth = 1;
            colorCtx.stroke();
            colorCtx.fillStyle = rgba(palette.stoneLight, 0.22);
            colorCtx.beginPath();
            colorCtx.ellipse(-stone.radius * 0.2, -stone.radius * 0.24, stone.radius * 0.4, stone.radius * 0.26, 0, 0, Math.PI * 2);
            colorCtx.fill();
            colorCtx.restore();
        });
        drawWrapped(stone.x, stone.y, stone.radius * 1.4, (px, py) => {
            bumpCtx.save();
            bumpCtx.translate(px, py);
            bumpCtx.fillStyle = "rgba(255, 255, 255, 0.46)";
            polygonPath(bumpCtx, stone.points);
            bumpCtx.fill();
            bumpCtx.fillStyle = "rgba(255, 255, 255, 0.52)";
            bumpCtx.beginPath();
            bumpCtx.ellipse(
                -stone.radius * 0.18,
                -stone.radius * 0.2,
                stone.radius * 0.42,
                stone.radius * 0.28,
                0,
                0,
                Math.PI * 2
            );
            bumpCtx.fill();
            bumpCtx.restore();
        });
    }

    // 裸土里的细碎砾石颗粒，让泥地不只是一块平色。
    for (let i = 0; i < 90; i += 1) {
        const point = pickPoint((x, y) => sampleAt(layers.dirt, x, y) > 0.55);
        const radius = 0.7 + random() * 1.6;
        const aspect = 0.55 + random() * 0.55;
        const rotation = random() * Math.PI;
        const bright = random() > 0.5;
        drawWrapped(point.x, point.y, radius + 1, (px, py) => {
            colorCtx.fillStyle = bright ? rgba(palette.stoneLight, 0.24) : rgba(palette.crack, 0.32);
            colorCtx.beginPath();
            colorCtx.ellipse(px, py, radius, radius * aspect, rotation, 0, Math.PI * 2);
            colorCtx.fill();
        });
    }

    // 草丛：偏长的尖叶草簇，根部深绿、叶尖带黄绿，还原参考图里醒目的草叶形态。
    const tufts: GrassTuft[] = [];
    for (let i = 0; i < 135; i += 1) {
        const point = pickPoint((x, y) => sampleAt(layers.dirt, x, y) < 0.62);
        const bladeCount = 4 + Math.floor(random() * 3);
        const blades: GrassBlade[] = [];
        for (let k = 0; k < bladeCount; k += 1) {
            blades.push({
                dx: (random() - 0.5) * 12,
                bend: (random() - 0.5) * 9,
                length: 7 + random() * 9,
            });
        }
        tufts.push({ x: point.x, y: point.y, blades, light: random() > 0.55 });
    }
    for (const tuft of tufts) {
        const alpha = tuft.light ? 0.42 : 0.32;
        drawWrapped(tuft.x, tuft.y, 16, (px, py) => {
            colorCtx.save();
            colorCtx.lineCap = "round";
            for (const blade of tuft.blades) {
                const startX = px + blade.dx;
                const startY = py;
                const midX = startX + blade.bend * 0.42;
                const midY = startY - blade.length * 0.55;
                const endX = startX + blade.bend;
                const endY = startY - blade.length;
                colorCtx.strokeStyle = rgba(palette.grass, alpha);
                colorCtx.lineWidth = 1.3;
                colorCtx.beginPath();
                colorCtx.moveTo(startX, startY);
                colorCtx.quadraticCurveTo(midX, midY, endX, endY);
                colorCtx.stroke();

                colorCtx.strokeStyle = rgba(palette.grassTip, alpha * 0.72);
                colorCtx.lineWidth = 1;
                colorCtx.beginPath();
                colorCtx.moveTo(midX, midY);
                colorCtx.quadraticCurveTo((midX + endX) / 2, (midY + endY) / 2, endX, endY);
                colorCtx.stroke();
            }
            colorCtx.restore();
        });
    }

    // 裂纹优先落在泥地边缘，模拟参考图里干裂裸土的轮廓。
    const cracks: Crack[] = [];
    for (let i = 0; i < 12; i += 1) {
        const start = pickPoint((x, y) => {
            const value = sampleAt(layers.dirt, x, y);
            return value > 0.44 && value < 0.62;
        });
        const segmentCount = 3 + Math.floor(random() * 3);
        const points: Point[] = [{ x: 0, y: 0 }];
        let angle = random() * Math.PI * 2;
        let cx = 0;
        let cy = 0;
        for (let k = 0; k < segmentCount; k += 1) {
            angle += (random() - 0.5) * 1.2;
            const length = 12 + random() * 14;
            cx += Math.cos(angle) * length;
            cy += Math.sin(angle) * length;
            points.push({ x: cx, y: cy });
        }
        cracks.push({
            x: start.x,
            y: start.y,
            width: 0.8 + random() * 0.7,
            points,
        });
    }
    for (const crack of cracks) {
        const strokePath = (ctx: CanvasRenderingContext2D, px: number, py: number, style: string): void => {
            ctx.save();
            ctx.translate(px, py);
            ctx.strokeStyle = style;
            ctx.lineWidth = crack.width;
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            ctx.beginPath();
            for (let i = 0; i < crack.points.length; i += 1) {
                const point = crack.points[i];
                if (i === 0) ctx.moveTo(point.x, point.y);
                else ctx.lineTo(point.x, point.y);
            }
            ctx.stroke();
            ctx.restore();
        };
        drawWrapped(crack.x, crack.y, 110, (px, py) => strokePath(colorCtx, px, py, rgba(palette.crack, 0.46)));
        drawWrapped(crack.x, crack.y, 110, (px, py) => strokePath(bumpCtx, px, py, "rgba(0, 0, 0, 0.38)"));
    }

    const map = new THREE.CanvasTexture(colorTarget.canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(repeatX, repeatY);
    map.anisotropy = Math.max(1, Math.min(8, anisotropy));

    const bumpMap = new THREE.CanvasTexture(bumpTarget.canvas);
    bumpMap.colorSpace = THREE.NoColorSpace;
    bumpMap.wrapS = THREE.RepeatWrapping;
    bumpMap.wrapT = THREE.RepeatWrapping;
    bumpMap.repeat.set(repeatX, repeatY);
    bumpMap.anisotropy = Math.max(1, Math.min(8, anisotropy));

    return {
        map,
        bumpMap,
        dispose(): void {
            map.dispose();
            bumpMap.dispose();
        },
    };
}

/** 营地石台贴图：暗色石板底 + 细碎石纹/拼缝/裂纹，圆形边界内铺满，替代纯色圆盘。 */
export function createCampTextures(anisotropy: number): GroundTextures {
    const size = 256;
    const half = size / 2;
    const random = createRandom(SEED ^ 0x9e3779b9);
    const palette = PALETTE.campTexture;
    const colorTarget = createCanvas(size);
    const bumpTarget = createCanvas(size);
    const colorCtx = colorTarget.ctx;
    const bumpCtx = bumpTarget.ctx;

    colorCtx.fillStyle = rgba(palette.base, 1);
    colorCtx.fillRect(0, 0, size, size);
    const glow = colorCtx.createRadialGradient(half, half, size * 0.08, half, half, size * 0.52);
    glow.addColorStop(0, rgba(palette.light, 0.42));
    glow.addColorStop(0.7, rgba(palette.light, 0.06));
    glow.addColorStop(1, rgba(palette.dark, 0.55));
    colorCtx.fillStyle = glow;
    colorCtx.fillRect(0, 0, size, size);

    bumpCtx.fillStyle = "rgb(128, 128, 128)";
    bumpCtx.fillRect(0, 0, size, size);

    // 石面细碎斑驳：深浅颗粒分布在圆盘内。
    for (let i = 0; i < 260; i += 1) {
        const angle = random() * Math.PI * 2;
        const distance = Math.sqrt(random()) * half * 0.98;
        const x = half + Math.cos(angle) * distance;
        const y = half + Math.sin(angle) * distance;
        const rx = 0.6 + random() * 2.4;
        const ry = rx * (0.5 + random() * 0.6);
        const bright = random() > 0.45;
        colorCtx.fillStyle = bright ? rgba(palette.speck, 0.05 + random() * 0.08) : rgba(palette.dark, 0.06 + random() * 0.1);
        colorCtx.beginPath();
        colorCtx.ellipse(x, y, rx, ry, random() * Math.PI, 0, Math.PI * 2);
        colorCtx.fill();
        bumpCtx.fillStyle = bright ? "rgba(255, 255, 255, 0.14)" : "rgba(0, 0, 0, 0.16)";
        bumpCtx.beginPath();
        bumpCtx.ellipse(x, y, rx * 1.3, ry * 1.3, 0, 0, Math.PI * 2);
        bumpCtx.fill();
    }

    // 三层石环：中心圆盘 + 扇形拼板环 + 外圈窄条石块，对应 MOSS 参考图的石台结构。
    const rings = [0.53, 0.85, 0.98] as const;
    for (const factor of rings) {
        const radius = half * factor;
        colorCtx.strokeStyle = rgba(palette.seam, factor === 0.98 ? 0.5 : 0.36);
        colorCtx.lineWidth = factor === 0.98 ? 2.4 : 1.3;
        colorCtx.beginPath();
        colorCtx.arc(half, half, radius, 0, Math.PI * 2);
        colorCtx.stroke();
        bumpCtx.strokeStyle = "rgba(0, 0, 0, 0.5)";
        bumpCtx.lineWidth = factor === 0.98 ? 3.4 : 2.2;
        bumpCtx.beginPath();
        bumpCtx.arc(half, half, radius, 0, Math.PI * 2);
        bumpCtx.stroke();
    }
    const drawRadialSeam = (angle: number, inner: number, outer: number, width: number): void => {
        const x0 = half + Math.cos(angle) * half * inner;
        const y0 = half + Math.sin(angle) * half * inner;
        const x1 = half + Math.cos(angle) * half * outer;
        const y1 = half + Math.sin(angle) * half * outer;
        for (const ctx of [colorCtx, bumpCtx]) {
            ctx.strokeStyle = ctx === colorCtx ? rgba(palette.seam, 0.34) : "rgba(0, 0, 0, 0.44)";
            ctx.lineWidth = ctx === colorCtx ? width : width + 0.9;
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            ctx.stroke();
        }
    };
    for (let i = 0; i < 11; i += 1) {
        const angle = (i / 11) * Math.PI * 2 + (random() - 0.5) * 0.1;
        drawRadialSeam(angle, rings[0], rings[1], 1.1);
    }
    for (let i = 0; i < 22; i += 1) {
        const angle = (i / 22) * Math.PI * 2 + (random() - 0.5) * 0.06;
        drawRadialSeam(angle, rings[1], rings[2], 1);
    }

    // 石缝苔藓：贴着圆环与拼缝零星生长，呼应参考图边缘的苔痕。
    const mossRings = [0.53, 0.85, 0.98] as const;
    for (let i = 0; i < 34; i += 1) {
        const ring = mossRings[Math.floor(random() * mossRings.length)];
        const start = random() * Math.PI * 2;
        const span = 0.04 + random() * 0.14;
        colorCtx.strokeStyle = rgba(palette.moss, 0.24 + random() * 0.2);
        colorCtx.lineWidth = 1.4 + random() * 1.8;
        colorCtx.lineCap = "round";
        colorCtx.beginPath();
        colorCtx.arc(half, half, half * ring, start, start + span);
        colorCtx.stroke();
    }
    for (let i = 0; i < 10; i += 1) {
        const angle = random() * Math.PI * 2;
        const inner = i % 2 === 0 ? rings[1] : rings[0];
        const outer = i % 2 === 0 ? rings[2] : rings[1];
        const t = random();
        const radiusFactor = inner + (outer - inner) * t;
        const x = half + Math.cos(angle) * half * radiusFactor;
        const y = half + Math.sin(angle) * half * radiusFactor;
        colorCtx.fillStyle = rgba(palette.moss, 0.3);
        colorCtx.beginPath();
        colorCtx.ellipse(x, y, 2 + random() * 2.5, 1 + random() * 1.5, angle, 0, Math.PI * 2);
        colorCtx.fill();
    }

    // 外圈收边，让石台与草地边界更自然。
    colorCtx.strokeStyle = rgba(palette.seam, 0.55);
    colorCtx.lineWidth = 3;
    colorCtx.beginPath();
    colorCtx.arc(half, half, half * 0.985, 0, Math.PI * 2);
    colorCtx.stroke();
    bumpCtx.strokeStyle = "rgba(0, 0, 0, 0.55)";
    bumpCtx.lineWidth = 4;
    bumpCtx.beginPath();
    bumpCtx.arc(half, half, half * 0.985, 0, Math.PI * 2);
    bumpCtx.stroke();

    // 少量表面细裂纹：主圆盘上几道，外环零星几道。
    for (let i = 0; i < 8; i += 1) {
        const angle = random() * Math.PI * 2;
        const maxRadius = i < 6 ? 0.48 : 0.96;
        const minRadius = i < 6 ? 0 : 0.56;
        const distance = minRadius + random() * (maxRadius - minRadius);
        let cx = half + Math.cos(angle) * half * distance;
        let cy = half + Math.sin(angle) * half * distance;
        let heading = random() * Math.PI * 2;
        const points: Point[] = [{ x: cx, y: cy }];
        const segments = 2 + Math.floor(random() * 3);
        for (let k = 0; k < segments; k += 1) {
            heading += (random() - 0.5) * 1.1;
            cx += Math.cos(heading) * (5 + random() * 9);
            cy += Math.sin(heading) * (5 + random() * 9);
            points.push({ x: cx, y: cy });
        }
        for (const ctx of [colorCtx, bumpCtx]) {
            ctx.strokeStyle = ctx === colorCtx ? rgba(palette.seam, 0.3) : "rgba(0, 0, 0, 0.38)";
            ctx.lineWidth = ctx === colorCtx ? 0.9 : 1.6;
            ctx.lineCap = "round";
            ctx.beginPath();
            for (let j = 0; j < points.length; j += 1) {
                if (j === 0) ctx.moveTo(points[j].x, points[j].y);
                else ctx.lineTo(points[j].x, points[j].y);
            }
            ctx.stroke();
        }
    }

    const map = new THREE.CanvasTexture(colorTarget.canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = Math.max(1, Math.min(8, anisotropy));

    const bumpMap = new THREE.CanvasTexture(bumpTarget.canvas);
    bumpMap.colorSpace = THREE.NoColorSpace;
    bumpMap.anisotropy = Math.max(1, Math.min(8, anisotropy));

    return {
        map,
        bumpMap,
        dispose(): void {
            map.dispose();
            bumpMap.dispose();
        },
    };
}
