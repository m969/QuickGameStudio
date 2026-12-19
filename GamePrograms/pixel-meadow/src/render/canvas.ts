/**
 * render · Canvas2D 像素场景
 *
 * 定位：五层架构里唯一碰 Canvas2D 的地方（TEMPLATE-SPEC §3）。
 *       所有内容先画到一块低分辨率离屏画布（短边 180 像素），再以最近邻整数倍放大到主画布：
 *       得到清晰的像素格、无抗锯齿，且逻辑坐标始终是整数像素。
 *
 * 美术：
 *   - 16×16 CC0 像素素材（`public/assets/pixel/`，来源见 `docs/ASSETS.md`）按 1:1 像素绘制：
 *     四灵根修士、灵草、火球、区域中心图标、瞬时爆发、石墩、花草灌木装饰；
 *   - 素材未就绪或加载失败时，角色 / 灵草 / 石墩回退到 `sprites.ts` 的 ASCII 占位或程序化几何；
 *   - 静态背景（草地 / 圆形土地 / 石边 / 场地内草地过渡）由确定性哈希块缓存，只在虚拟分辨率变化时重画。
 *
 * 输入：
 *   createScene(canvas)                 拿到上下文与像素缓冲区并开始预加载素材
 *   scene.render(vm)                    每帧按视图数据作画
 *   scene.pickGround(clientX, clientY)  屏幕坐标 → 地面世界点（反投影，复用 present 的 screenToWorld）
 *   scene.resize(width, height)
 *
 * 副作用：持有 2D 上下文、改写主画布位图尺寸与低分辨率缓冲；静态背景缓存按虚拟尺寸复用。
 */
import {
    pixelVirtualSize,
    projectionFor,
    screenToWorld,
    type EffectKind,
    type ViewModel,
} from "../present/presenter.ts";
import {
    ROOT_MAGE_KEYS,
    drawPixelAsset,
    loadPixelAssets,
    type PixelAssetKey,
} from "./assets.ts";
import { PALETTE } from "./palette.ts";
import { GRASS_SPRITE, drawSprite, playerSprite } from "./sprites.ts";

export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel): void;
    pickGround(clientX: number, clientY: number): { x: number; z: number } | null;
    dispose(): void;
}

/** 三处石墩按顺序使用三种造型。 */
const BOULDER_KEYS: readonly PixelAssetKey[] = ["boulder-a", "boulder-b", "boulder-c"];

/** 地面区域中心图标：冰晶 / 藤叶 / 雷击。 */
const ZONE_ICON_KEYS: Record<"ice" | "wood" | "thunder", PixelAssetKey> = {
    ice: "frost-crystal",
    wood: "vine-leaf",
    thunder: "lightning",
};

/** 爆发特效语义 → 16×16 素材键。 */
const EFFECT_ASSET_KEYS: Record<EffectKind, PixelAssetKey> = {
    fire: "burst-fire",
    ultimate: "burst-ultimate",
    blue: "burst-blue",
    green: "burst-green",
};

/** 一株装饰：屏幕虚拟像素坐标 + 素材键 + 是否水平翻转。 */
interface Decoration {
    key: PixelAssetKey;
    x: number;
    y: number;
    flip: boolean;
}

/** 场地内部的小花草 / 苔藓 / 草丛（只铺在地面层，不参与碰撞）。 */
const INSIDE_DECOR_KEYS: readonly PixelAssetKey[] = [
    "decor-clover",
    "decor-flower",
    "decor-daisy",
    "decor-grass",
    "decor-tallgrass",
    "decor-moss-a",
    "decor-tuft",
    "decor-spikygrass",
];

/** 场地外草地的灌木 / 花丛 / 苔藓与高草，让原野边缘更繁茂。 */
const OUTSIDE_DECOR_KEYS: readonly PixelAssetKey[] = [
    "decor-bush",
    "decor-rose",
    "decor-daisy",
    "decor-tallgrass",
    "decor-moss-b",
    "decor-spikygrass",
    "decor-tuft",
];

/** 背景像素用的 RGB 三元组。 */
type Rgb = readonly [number, number, number];

/** 把调色板十六进制颜色转成 0..255 的 RGB。 */
function hexToRgb(hex: string): Rgb {
    return [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)];
}

/** 背景逐像素绘制使用的颜色表（全部来自 palette.ts，改配色不用动绘制逻辑）。 */
const BACKGROUND_COLORS = {
    grassA: hexToRgb(PALETTE.grassA),
    grassB: hexToRgb(PALETTE.grassB),
    grassC: hexToRgb(PALETTE.grassC),
    grassBlade: hexToRgb(PALETTE.grassC),
    grassLight: hexToRgb(PALETTE.grassB),
    flower: hexToRgb(PALETTE.flower),
    stoneDark: hexToRgb(PALETTE.stoneDark),
    stoneLight: hexToRgb(PALETTE.stoneLight),
    pathA: hexToRgb(PALETTE.pathA),
    pathB: hexToRgb(PALETTE.pathB),
    pathC: hexToRgb(PALETTE.pathC),
    pebble: hexToRgb(PALETTE.pebble),
} as const;

/** 创建 2D 像素场景句柄。 */
export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    loadPixelAssets();

    const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;

    /** 低分辨率离屏画布：所有游戏元素先画到这里。 */
    const low = document.createElement("canvas");
    const lowCtx = low.getContext("2d") as CanvasRenderingContext2D;

    /** 静态背景缓存：只在虚拟分辨率变化时重画一次。 */
    const bgCanvas = document.createElement("canvas");
    const bgCtx = bgCanvas.getContext("2d") as CanvasRenderingContext2D;
    let bgKey = "";

    /** 地面装饰缓存：与虚拟尺寸 / 投影绑定，按尺寸只算一次，避免每帧重新哈希。 */
    let decorKey = "";
    let decorations: Decoration[] = [];

    /** 当前虚拟像素尺寸。 */
    let virtualWidth = 180;
    let virtualHeight = 180;

    function resize(nextWidth: number, nextHeight: number): void {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(nextWidth * dpr);
        canvas.height = Math.round(nextHeight * dpr);

        const virtual = pixelVirtualSize(nextWidth, nextHeight);
        virtualWidth = virtual.width;
        virtualHeight = virtual.height;
        bgKey = "";
        decorKey = "";
    }

    function render(vm: ViewModel): void {
        if (low.width !== vm.width || low.height !== vm.height) {
            low.width = vm.width;
            low.height = vm.height;
            bgKey = "";
            decorKey = "";
        }

        const key = `${vm.width}x${vm.height}`;
        if (bgKey !== key) {
            bgKey = key;
            bgCanvas.width = vm.width;
            bgCanvas.height = vm.height;
            drawBackground(bgCtx, vm);
        }

        const nextDecorKey = `${key}:${Math.round(vm.arenaRadius * 10)}`;
        if (decorKey !== nextDecorKey) {
            decorKey = nextDecorKey;
            decorations = buildDecorations(vm);
        }

        lowCtx.imageSmoothingEnabled = false;
        lowCtx.clearRect(0, 0, vm.width, vm.height);
        lowCtx.drawImage(bgCanvas, 0, 0);
        drawDecorations(lowCtx, decorations);
        drawZones(lowCtx, vm);
        drawObstacles(lowCtx, vm);
        drawAimLine(lowCtx, vm);
        drawPickups(lowCtx, vm);
        drawProjectiles(lowCtx, vm);
        drawPlayers(lowCtx, vm);
        drawEffects(lowCtx, vm);
        drawSparks(lowCtx, vm);

        present(ctx, canvas, low, vm);
    }

    function pickGround(clientX: number, clientY: number): { x: number; z: number } | null {
        const rect = canvas.getBoundingClientRect();
        const scale = presentScale(canvas, virtualWidth, virtualHeight);
        const offsetX = Math.floor((canvas.width - virtualWidth * scale) / 2);
        const offsetY = Math.floor((canvas.height - virtualHeight * scale) / 2);
        const deviceX = (clientX - rect.left) * (canvas.width / rect.width);
        const deviceY = (clientY - rect.top) * (canvas.height / rect.height);
        const virtualX = (deviceX - offsetX) / scale;
        const virtualY = (deviceY - offsetY) / scale;
        return screenToWorld(projectionFor(virtualWidth, virtualHeight), virtualX, virtualY);
    }

    function dispose(): void {
        // Canvas2D 没有需要显式释放的 GPU 资源；接口保留是为了与 3D 模板对齐。
    }

    return { resize, render, pickGround, dispose };
}

/** 把低分辨率画布以整数倍最近邻放大并居中到主画布，四周留黑。 */
function presentScale(canvas: HTMLCanvasElement, width: number, height: number): number {
    const scale = Math.floor(Math.min(canvas.width / width, canvas.height / height));
    return Math.max(1, scale);
}

function present(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    low: HTMLCanvasElement,
    vm: ViewModel
): void {
    const scale = presentScale(canvas, vm.width, vm.height);
    const drawWidth = vm.width * scale;
    const drawHeight = vm.height * scale;
    const offsetX = Math.floor((canvas.width - drawWidth) / 2);
    const offsetY = Math.floor((canvas.height - drawHeight) / 2);

    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = PALETTE.letterbox;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(low, offsetX, offsetY, drawWidth, drawHeight);
}

/** 确定性 2D 哈希：给每个 4×4 区块分配稳定纹理，不使用随机源。 */
function blockHash(x: number, y: number): number {
    let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 逐像素确定性哈希（seed 用来区分不同用途的噪点层）。 */
function hashPixel(x: number, y: number, seed: number): number {
    let h = Math.imul(x + seed * 17, 374761393) ^ Math.imul(y + seed * 31, 668265263) ^ Math.imul(seed, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 平滑 2D 值噪声：用哈希格点插值出低频斑块，让草地 / 土地颜色自然过渡（无随机源）。 */
function valueNoise(x: number, y: number, seed: number): number {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const a = hashPixel(ix, iy, seed);
    const b = hashPixel(ix + 1, iy, seed);
    const c = hashPixel(ix, iy + 1, seed);
    const d = hashPixel(ix + 1, iy + 1, seed);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/**
 * 计算当前虚拟画布尺寸下的地面装饰位置：
 *   - 场地内：稀疏小花草（四叶草 / 雏菊 / 花 / 草丛），避开石墩；
 *   - 场地外：草地边缘的灌木、玫瑰与高草。
 * 位置全部由确定性哈希给出，同尺寸同结果，不使用随机源；每帧只绘制缓存的装饰数组。
 */
function buildDecorations(vm: ViewModel): Decoration[] {
    const list: Decoration[] = [];
    const centerX = vm.width / 2;
    const centerY = vm.height / 2;
    const radius = vm.arenaRadius;
    const cell = 22;

    for (let gy = 0; gy < vm.height; gy += cell) {
        for (let gx = 0; gx < vm.width; gx += cell) {
            const h1 = blockHash(gx + 17, gy + 41);
            const h2 = blockHash(gx + 83, gy + 13);
            const h3 = blockHash(gx + 149, gy + 67);
            const px = gx + 3 + Math.floor(h2 * (cell - 8));
            const py = gy + 3 + Math.floor(h3 * (cell - 8));
            const dist = Math.hypot(px - centerX, py - centerY);

            if (dist <= radius - 10) {
                if (h1 > 0.34) continue;
                let blocked = false;
                for (const obstacle of vm.obstacles) {
                    if (Math.hypot(px - obstacle.x, py - obstacle.y) < obstacle.radius + 9) {
                        blocked = true;
                        break;
                    }
                }
                if (blocked) continue;
                const key = INSIDE_DECOR_KEYS[Math.floor(h2 * INSIDE_DECOR_KEYS.length) % INSIDE_DECOR_KEYS.length];
                list.push({ key, x: px, y: py, flip: h3 > 0.5 });
            } else if (dist > radius + 10) {
                if (px < 10 || px > vm.width - 10 || py < 10 || py > vm.height - 10) continue;
                if (h1 > 0.28) continue;
                const key = OUTSIDE_DECOR_KEYS[Math.floor(h2 * OUTSIDE_DECOR_KEYS.length) % OUTSIDE_DECOR_KEYS.length];
                list.push({ key, x: px, y: py, flip: h3 > 0.5 });
            }
        }
    }

    return list;
}

/**
 * 静态背景（逐像素绘制一次到缓存画布）：
 *   - 外围草地：平滑值噪声混合三档绿 + 1 像素草叶与极少量小野花；
 *   - 分段石环：沿圆周切成小段石块，带内外 / 径向接缝、高光与内侧苔痕；
 *   - 场地内部：中部为踩实土地（土色分层 + 细颗粒 + 单像素碎石 + 稀疏裂纹），
 *     向内缘由有机噪声自然过渡为草地 / 苔藓，整体形成原野里的圆形土场空地。
 * 颜色全来自 palette.ts；逐像素结果确定，同种子同尺寸完全一致。
 */
function drawBackground(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    const width = vm.width;
    const height = vm.height;
    const centerX = width / 2;
    const centerY = height / 2;
    const arenaR = vm.arenaRadius;
    const rimInner = arenaR - 2;
    const rimOuter = arenaR + 4;
    const rimWidth = rimOuter - rimInner;
    const stoneSegments = Math.max(28, Math.round((Math.PI * 2 * arenaR) / 9));
    const image = ctx.createImageData(width, height);
    const data = image.data;
    const C = BACKGROUND_COLORS;

    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const dx = x + 0.5 - centerX;
            const dy = y + 0.5 - centerY;
            const dist = Math.hypot(dx, dy);
            const low = valueNoise(x / 26, y / 26, 11);
            const mid = valueNoise(x / 9, y / 9, 23);
            const grain = hashPixel(x, y, 37);
            let color: Rgb;

            if (dist > rimOuter) {
                // 外围草地：大块深浅 + 1px 草叶 + 极少量小野花
                const region = low * 0.68 + mid * 0.32;
                color = region < 0.38 ? C.grassA : region < 0.68 ? C.grassB : C.grassC;
                const blade = hashPixel(x, y, 53);
                if (blade > 0.972) color = C.grassBlade;
                else if (blade < 0.024) color = C.grassLight;
                if (hashPixel(x, y, 71) > 0.9985) color = C.flower;
            } else if (dist >= rimInner) {
                // 分段石环：内外 / 径向接缝 + 每段石块的明暗与高光 + 内缘苔藓
                const angle = Math.atan2(dy, dx);
                const segF = ((angle + Math.PI) / (Math.PI * 2)) * stoneSegments;
                const seg = Math.floor(segF);
                const segPos = segF - seg;
                const radial = (dist - rimInner) / rimWidth;
                const stoneTone = hashPixel(seg, 7, 101);
                const isJoint = radial < 0.16 || radial > 0.84 || segPos < 0.08 || segPos > 0.92;
                if (isJoint) {
                    color = C.stoneDark;
                } else if (radial > 0.28 && radial < 0.56 && segPos > 0.18 && segPos < 0.82) {
                    color = C.stoneLight;
                } else {
                    color = stoneTone > 0.45 ? C.stoneLight : C.stoneDark;
                }
                if (dist > rimOuter - 1) color = C.stoneDark;
                if (radial < 0.22 && hashPixel(x, y, 89) > 0.82) color = C.grassBlade;
            } else {
                // 场地内部：边缘草地有机过渡，中部踩实土地
                const edgeNorm = dist / rimInner;
                const patch = low * 0.55 + mid * 0.45;
                const grassEdge = edgeNorm + (patch - 0.5) * 0.24;
                if (grassEdge > 0.78) {
                    color = mid < 0.4 ? C.grassA : mid < 0.76 ? C.grassB : C.grassC;
                    const blade = hashPixel(x, y, 151);
                    if (blade > 0.96) color = C.grassBlade;
                    else if (blade < 0.028) color = C.grassLight;
                    if (patch < 0.32 && edgeNorm < 0.86) color = C.pathC;
                } else {
                    const soil = mid * 0.72 + grain * 0.28;
                    color = soil < 0.34 ? C.pathA : soil < 0.66 ? C.pathB : C.pathC;
                    if (grain > 0.965) color = C.pathC;
                    else if (grain < 0.035) color = C.pathB;
                    if (hashPixel(x, y, 197) > 0.9945) color = C.pebble;
                    if (soil < 0.58 && hashPixel(x + Math.floor(y / 4), y, 211) > 0.991) color = C.pathC;
                }
            }

            const offset = (y * width + x) * 4;
            data[offset] = color[0];
            data[offset + 1] = color[1];
            data[offset + 2] = color[2];
            data[offset + 3] = 255;
        }
    }

    ctx.putImageData(image, 0, 0);
}

/** 地面装饰：小花草铺在场地地面层，灌木 / 玫瑰铺在场地外草地。 */
function drawDecorations(ctx: CanvasRenderingContext2D, decorations: Decoration[]): void {
    for (const decoration of decorations) {
        drawPixelAsset(ctx, decoration.key, decoration.x, decoration.y, decoration.flip, 1);
    }
}

/** 地面区域：半透明范围圈 + 收缩预警环 + 区域中心 16×16 像素图标（冰晶 / 藤叶 / 雷击）。 */
function drawZones(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    for (const zone of vm.zones) {
        const x = Math.round(zone.x);
        const y = Math.round(zone.y);
        const radius = Math.max(3, Math.round(zone.radius));

        if (zone.kind === "thunder") {
            const pulse = 0.5 + 0.5 * Math.abs(Math.sin(vm.time * 20 + zone.id));
            ctx.globalAlpha = 0.1 + 0.12 * pulse;
            ctx.fillStyle = zone.color;
            ctx.beginPath();
            ctx.arc(x, y, radius, 0, Math.PI * 2);
            ctx.fill();

            const shrink = Math.max(1, Math.round(radius * (0.25 + 0.75 * zone.lifeRatio)));
            ctx.globalAlpha = 0.55 + 0.4 * pulse;
            ctx.strokeStyle = zone.accent;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(x, y, shrink, 0, Math.PI * 2);
            ctx.stroke();

            ctx.globalAlpha = 1;
            drawPixelAsset(ctx, ZONE_ICON_KEYS.thunder, x, y, false, 0.6 + 0.4 * pulse);
        } else {
            ctx.globalAlpha = 0.22;
            ctx.fillStyle = zone.color;
            ctx.beginPath();
            ctx.arc(x, y, radius, 0, Math.PI * 2);
            ctx.fill();

            ctx.globalAlpha = 0.65;
            ctx.strokeStyle = zone.accent;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(x, y, radius, 0, Math.PI * 2);
            ctx.stroke();

            ctx.globalAlpha = 1;
            const iconAlpha = 0.78 + 0.22 * Math.sin(vm.time * 5 + zone.id);
            drawPixelAsset(ctx, ZONE_ICON_KEYS[zone.kind], x, y, false, iconAlpha);
        }
    }
    ctx.globalAlpha = 1;
}

/** 石墩掩体：16×16 像素巨石素材（三种造型轮换），未就绪时回退到程序化灰色石块。 */
function drawObstacles(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    for (let i = 0; i < vm.obstacles.length; i += 1) {
        const obstacle = vm.obstacles[i];
        const x = Math.round(obstacle.x);
        const y = Math.round(obstacle.y);

        ctx.fillStyle = PALETTE.shadow;
        ctx.beginPath();
        ctx.ellipse(x, y + 5, obstacle.radius * 0.95, obstacle.radius * 0.4, 0, 0, Math.PI * 2);
        ctx.fill();

        const key = BOULDER_KEYS[i % BOULDER_KEYS.length];
        if (!drawPixelAsset(ctx, key, x, y - 1)) {
            ctx.fillStyle = PALETTE.obstacleBody;
            ctx.beginPath();
            ctx.arc(x, y, obstacle.radius, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = PALETTE.obstacleTop;
            ctx.beginPath();
            ctx.arc(x - 1, y - 2, obstacle.radius * 0.55, 0, Math.PI * 2);
            ctx.fill();
        }
    }
}

/**
 * 玩家 → 准星距离辅助线：从角色本体外缘到准星中心附近的 1px 点虚线。
 * 亮金 / 青色交替，绘制在石墩之上、灵草与角色之下；桌面指针离开画布、触屏或本人阵亡时不显示。
 */
function drawAimLine(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    const aim = vm.aim;
    if (!aim) return;

    const x0 = Math.round(aim.fromX);
    const y0 = Math.round(aim.fromY);
    const x1 = Math.round(aim.toX);
    const y1 = Math.round(aim.toY);
    const dx = x1 - x0;
    const dy = y1 - y0;
    const length = Math.hypot(dx, dy);
    if (length <= 12) return;

    const ux = dx / length;
    const uy = dy / length;
    ctx.save();
    ctx.globalAlpha = 0.9;
    let step = 0;
    for (let distance = 9; distance <= length - 3; distance += 3) {
        const px = Math.round(x0 + ux * distance);
        const py = Math.round(y0 + uy * distance);
        ctx.fillStyle = step % 2 === 0 ? PALETTE.sparkA : PALETTE.sparkB;
        ctx.fillRect(px, py, 1, 1);
        step += 1;
    }
    ctx.restore();
}

/** 灵草：16×16 像素魔法草药素材，上下浮动并带闪光点；未就绪时回退到旧 ASCII 草丛。 */
function drawPickups(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    for (const pickup of vm.pickups) {
        const baseX = Math.round(pickup.x);
        const baseY = Math.round(pickup.y);
        const bob = Math.round((pickup.pulse - 1) * 8);
        const y = baseY + bob;

        ctx.fillStyle = PALETTE.shadow;
        ctx.beginPath();
        ctx.ellipse(baseX, baseY + 5, 6, 2, 0, 0, Math.PI * 2);
        ctx.fill();

        if (!drawPixelAsset(ctx, "herb", baseX, y)) {
            drawSprite(ctx, GRASS_SPRITE, baseX, y, false);
        }

        if (pickup.pulse > 1.05) {
            const phase = pickup.id % 2;
            ctx.fillStyle = PALETTE.sparkA;
            ctx.fillRect(baseX - 8, y - 2 - phase, 1, 1);
            ctx.fillRect(baseX + 7, y + 1 + phase, 1, 1);
            ctx.fillStyle = PALETTE.white;
            ctx.fillRect(baseX - 1, y - 10, 1, 1);
        }
    }
}

/** 飞行物：炎符用 16×16 像素火球素材；灵矢保持小而清晰的双层菱形弹（根色外壳 + 白色核心）。 */
function drawProjectiles(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    for (const projectile of vm.projectiles) {
        const x = Math.round(projectile.x);
        const y = Math.round(projectile.y);

        if (projectile.kind === "fireball") {
            if (drawPixelAsset(ctx, "fireball", x, y)) continue;
            const r = Math.max(2, Math.round(projectile.radius));
            ctx.fillStyle = projectile.color;
            ctx.fillRect(x - r, y - r + 1, r * 2, r * 2 - 2);
            ctx.fillRect(x - r + 1, y - r, r * 2 - 2, r * 2);
            ctx.fillStyle = projectile.accent;
            ctx.fillRect(x - 1, y - 1, 2, 2);
            ctx.fillStyle = PALETTE.white;
            ctx.fillRect(x - 1, y - 1, 1, 1);
            continue;
        }

        const r = Math.max(2, Math.round(projectile.radius * 1.2));
        ctx.save();
        ctx.globalAlpha = 0.55;
        ctx.fillStyle = projectile.color;
        ctx.fillRect(x - 2, y - 2, 1, 1);
        ctx.fillRect(x + 1, y - 2, 1, 1);
        ctx.fillRect(x - 2, y + 1, 1, 1);
        ctx.fillRect(x + 1, y + 1, 1, 1);
        ctx.restore();

        ctx.fillStyle = projectile.color;
        ctx.fillRect(x - r - 1, y - 1, (r + 1) * 2, 2);
        ctx.fillRect(x - 1, y - r - 1, 2, (r + 1) * 2);
        ctx.fillStyle = projectile.accent;
        ctx.fillRect(x - 1, y - 1, 2, 2);
        ctx.fillStyle = PALETTE.white;
        ctx.fillRect(x - 1, y - 1, 1, 1);
    }
}

/** 所有存活玩家：脚下身份色环 + 阴影、状态提示、16×16 灵根法师素材（失败回退 ASCII 小人）、血条与自身箭头。 */
function drawPlayers(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    for (const player of vm.players) {
        if (!player.alive) continue;

        const x = Math.round(player.x);
        const y = Math.round(player.y);
        const walkStep = player.moving ? Math.floor(vm.time * 12) % 2 : 0;
        const bodyCenterY = y - 1 - walkStep;

        // 脚下阴影
        ctx.fillStyle = PALETTE.shadow;
        ctx.beginPath();
        ctx.ellipse(x, y + 5, 6, 2, 0, 0, Math.PI * 2);
        ctx.fill();

        // 玩家身份色环（同灵根多人时也能一眼区分；自身另有白色箭头）
        ctx.save();
        ctx.globalAlpha = 0.86;
        ctx.strokeStyle = player.color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(x, y + 6, 7, 2.6, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // 控制 / 负面状态：脚下绿色（定身）、青蓝（减速），护体是外圈青色光环。
        if (player.rooted) {
            ctx.fillStyle = PALETTE.rooted;
            ctx.fillRect(x - 6, y + 7, 2, 1);
            ctx.fillRect(x + 4, y + 7, 2, 1);
        }
        if (player.slowed) {
            ctx.fillStyle = PALETTE.slowed;
            ctx.fillRect(x - 7, y + 5, 1, 2);
            ctx.fillRect(x + 6, y + 5, 1, 2);
        }
        if (player.spawnGuard) {
            const pulse = 0.55 + 0.35 * Math.sin(vm.time * 10 + x);
            ctx.save();
            ctx.globalAlpha = pulse;
            ctx.strokeStyle = PALETTE.guard;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(x, y - 1, 10, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
        }

        // 角色：四灵根 16×16 像素法师；素材加载失败时回退到按配色染色的 ASCII 小人。
        if (!drawPixelAsset(ctx, ROOT_MAGE_KEYS[player.rootId], x, bodyCenterY, player.facingLeft)) {
            drawSprite(ctx, playerSprite(player.color, player.rootId), x, y - 2 - walkStep, player.facingLeft);
        }

        // 灼烧：头顶跳动的橙色小火星
        if (player.burning) {
            const flicker = Math.floor(vm.time * 18 + player.x) % 3;
            ctx.fillStyle = PALETTE.burn;
            ctx.fillRect(x - 4 + flicker, y - 11 - flicker, 2, 2);
            ctx.fillStyle = PALETTE.sparkA;
            ctx.fillRect(x + 2 - flicker, y - 12 + (flicker % 2), 1, 1);
        }

        // 头顶血条（12 像素宽 + 2 像素边框）
        const barX = x - 7;
        const barY = y - 16;
        ctx.fillStyle = PALETTE.hpBack;
        ctx.fillRect(barX, barY, 14, 4);
        const fillWidth = Math.max(1, Math.round(12 * player.hpRatio));
        ctx.fillStyle = player.hpRatio <= 0.35 ? PALETTE.hpLow : PALETTE.hpHigh;
        ctx.fillRect(barX + 1, barY + 1, fillWidth, 2);

        // 自身标记：血条上方白色小箭头，方便在混战里一眼找到自己。
        if (player.isSelf) {
            ctx.fillStyle = PALETTE.selfMarker;
            ctx.fillRect(x - 3, barY - 4, 1, 1);
            ctx.fillRect(x - 2, barY - 3, 1, 1);
            ctx.fillRect(x, barY - 5, 1, 1);
            ctx.fillRect(x + 2, barY - 3, 1, 1);
            ctx.fillRect(x + 3, barY - 4, 1, 1);
        }
    }
}

/** 瞬时爆发特效：施法 / 爆裂时在大致位置绘制 16×16 像素素材并按剩余寿命淡出。 */
function drawEffects(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    for (let i = 0; i < vm.effectCount; i += 1) {
        const effect = vm.effects[i];
        drawPixelAsset(ctx, EFFECT_ASSET_KEYS[effect.kind], effect.x, effect.y, false, effect.alpha);
    }
}

/** 火花：1~3 像素的小方块，颜色由事件（命中 / 施法 / 爆炸 / 灵草）决定。 */
function drawSparks(ctx: CanvasRenderingContext2D, vm: ViewModel): void {
    for (let i = 0; i < vm.sparkCount; i += 1) {
        const spark = vm.sparks[i];
        const size = Math.max(1, Math.round(spark.size));
        ctx.fillStyle = spark.color;
        ctx.fillRect(Math.round(spark.x), Math.round(spark.y), size, size);
    }
}
