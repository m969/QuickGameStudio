/**
 * render · 像素素材加载与绘制
 *
 * 定位：渲染层唯一管理 16×16 像素 PNG 的地方。素材来自 Pixel Search（Pixel Art Atlas 1.4M，
 *       CC0 1.0），以 1x 原图落在 `public/assets/pixel/`，渲染时按 1:1 低分辨率像素绘制，
 *       由主画布做最近邻整数倍放大；加载失败 / 未就绪时调用方回退到 `sprites.ts` 的 ASCII 占位。
 *
 * 约定：
 *   - 文件路径相对页面（`./assets/pixel/...`），适配 Vite base "./" 的子路径部署；
 *   - 每张素材都是 16×16、硬边透明底、≤32 色，已通过 `Tools/Cli/PixelSearch/pixel_check.mjs` 体检；
 *   - 来源、编号与 CC0 许可见工程 `docs/ASSETS.md`。
 */
import type { RootId } from "../kernel/index.ts";

/** 工程使用的全部 16×16 像素素材：键名 → public/assets/pixel/ 下的相对路径。 */
export const PIXEL_ASSET_FILES = {
    // 四灵根修士（同一 16×16 法师系列的四个配色 / 造型）
    "mage-fire": "characters/mage-fire.png",
    "mage-ice": "characters/mage-ice.png",
    "mage-wood": "characters/mage-wood.png",
    "mage-thunder": "characters/mage-thunder.png",
    // 道具 / 拾取物
    herb: "items/herb.png",
    // 法术与区域中心图标
    fireball: "spells/fireball.png",
    "frost-crystal": "spells/frost-crystal.png",
    "vine-leaf": "spells/vine-leaf.png",
    lightning: "spells/lightning.png",
    // UI 灵根图标（开始界面卡片 / HUD 灵根徽记）与鼠标准星
    "icon-fire": "icons/root-fire.png",
    "icon-ice": "icons/root-ice.png",
    "icon-wood": "icons/root-wood.png",
    "icon-thunder": "icons/root-thunder.png",
    crosshair: "ui/crosshair.png",
    // 瞬时爆发特效（施法 / 命中爆裂）
    "burst-fire": "effects/burst-fire.png",
    "burst-ultimate": "effects/burst-ultimate.png",
    "burst-blue": "effects/burst-blue.png",
    "burst-green": "effects/burst-green.png",
    // 石墩掩体（三种不同造型按障碍顺序轮换）
    "boulder-a": "terrain/boulder-a.png",
    "boulder-b": "terrain/boulder-b.png",
    "boulder-c": "terrain/boulder-c.png",
    // 原野装饰（小花草 / 苔藓在场地内，灌木 / 玫瑰在场地外草地上）
    "decor-daisy": "terrain/decor-daisy.png",
    "decor-flower": "terrain/decor-flower.png",
    "decor-clover": "terrain/decor-clover.png",
    "decor-grass": "terrain/decor-grass.png",
    "decor-tallgrass": "terrain/decor-tallgrass.png",
    "decor-moss-a": "terrain/decor-moss-a.png",
    "decor-moss-b": "terrain/decor-moss-b.png",
    "decor-tuft": "terrain/decor-tuft.png",
    "decor-spikygrass": "terrain/decor-spikygrass.png",
    "decor-bush": "terrain/decor-bush.png",
    "decor-rose": "terrain/decor-rose.png",
} as const;

/** 素材键联合类型。 */
export type PixelAssetKey = keyof typeof PIXEL_ASSET_FILES;

/** 四灵根对应的角色素材。 */
export const ROOT_MAGE_KEYS: Record<RootId, PixelAssetKey> = {
    fire: "mage-fire",
    ice: "mage-ice",
    wood: "mage-wood",
    thunder: "mage-thunder",
};

/** 四灵根对应的 UI 图标素材。 */
export const ROOT_ICON_KEYS: Record<RootId, PixelAssetKey> = {
    fire: "icon-fire",
    ice: "icon-ice",
    wood: "icon-wood",
    thunder: "icon-thunder",
};

/** 已创建并开始加载的图片缓存；同一个键只创建一次 Image。 */
const imageCache = new Map<PixelAssetKey, HTMLImageElement>();

/** 素材的页面相对 URL（用于 `<img src>` 与 CSS url）。 */
export function pixelAssetUrl(key: PixelAssetKey): string {
    return `./assets/pixel/${PIXEL_ASSET_FILES[key]}`;
}

/**
 * 预加载全部 16×16 像素素材；幂等，重复调用不会重建 Image。
 * 由 `createScene()` 在页面启动时调用，开始界面选择灵根期间图片已在后台加载。
 */
export function loadPixelAssets(): void {
    if (imageCache.size > 0) return;
    for (const key of Object.keys(PIXEL_ASSET_FILES) as PixelAssetKey[]) {
        const image = new Image();
        image.decoding = "async";
        image.src = pixelAssetUrl(key);
        imageCache.set(key, image);
    }
}

/** 取已加载完成的素材；尚未就绪或加载失败时返回 null，由调用方走 ASCII / 程序化回退。 */
export function pixelAssetImage(key: PixelAssetKey): HTMLImageElement | null {
    const image = imageCache.get(key);
    if (!image) return null;
    return image.complete && image.naturalWidth > 0 ? image : null;
}

/**
 * 以 (centerX, centerY) 为中心 1:1 绘制一张 16×16 像素素材。
 * @returns 素材已就绪并完成绘制返回 true；未就绪返回 false（调用方自行回退）
 */
export function drawPixelAsset(
    ctx: CanvasRenderingContext2D,
    key: PixelAssetKey,
    centerX: number,
    centerY: number,
    flipX = false,
    alpha = 1
): boolean {
    const image = pixelAssetImage(key);
    if (!image) return false;
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.translate(Math.round(centerX), Math.round(centerY));
    if (flipX) ctx.scale(-1, 1);
    ctx.drawImage(image, -8, -8, 16, 16);
    ctx.restore();
    return true;
}
