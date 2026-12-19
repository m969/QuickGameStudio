/**
 * PlayStudio · 设备预设
 *
 * 定位：试玩台里可选的"手机壳"。宽高是**逻辑分辨率（CSS 像素）**，DPR 只用于信息展示——
 *       浏览器窗口无法真的改变 devicePixelRatio，所以 DPR 列仅供参考，
 *       真实的高分屏表现要看游戏内部的 renderer.setPixelRatio 封顶策略。
 *
 * 竖屏小游戏以 390×844 为设计基准（与 GamePrograms 里的舞台比例一致），
 * 选中它时与真机画面基本 1:1；同时保留多档横屏预设（手机横屏 / 平板 / 16:9 通用），
 * 方便横屏 TPS、横版动作等工程按真实宽高比试玩。
 */

export interface Device {
    /** 下拉与记忆用的唯一 id。 */
    id: string;
    /** 展示名。 */
    name: string;
    width: number;
    height: number;
    /** 设备真实像素比，仅展示用。 */
    dpr: number;
    /** 是否与游戏设计分辨率一致。 */
    baseline?: boolean;
}

export const DEVICES: Device[] = [
    // 竖屏预设（6 个）
    { id: "iphone14", name: "iPhone 14 / 15", width: 390, height: 844, dpr: 3, baseline: true },
    { id: "iphone15pro", name: "iPhone 15 Pro", width: 393, height: 852, dpr: 3 },
    { id: "iphonese", name: "iPhone SE", width: 375, height: 667, dpr: 2 },
    { id: "pixel7", name: "Pixel 7", width: 412, height: 915, dpr: 2.625 },
    { id: "galaxys8", name: "Galaxy S8", width: 360, height: 740, dpr: 4 },
    { id: "ipadmini", name: "iPad mini", width: 744, height: 1133, dpr: 2 },
    // 横屏预设（8 个）：覆盖常见手机横屏、平板与 16:9 通用分辨率
    { id: "landscape", name: "横屏 844×390", width: 844, height: 390, dpr: 3 },
    { id: "landscape-15pro", name: "横屏 852×393", width: 852, height: 393, dpr: 3 },
    { id: "landscape-large", name: "横屏 932×430", width: 932, height: 430, dpr: 3 },
    { id: "landscape-se", name: "横屏 667×375", width: 667, height: 375, dpr: 2 },
    { id: "landscape-pixel7", name: "横屏 915×412", width: 915, height: 412, dpr: 2.625 },
    { id: "landscape-s8", name: "横屏 740×360", width: 740, height: 360, dpr: 4 },
    { id: "landscape-ipadmini", name: "横屏 1133×744", width: 1133, height: 744, dpr: 2 },
    { id: "landscape-720p", name: "横屏 1280×720", width: 1280, height: 720, dpr: 2 },
];

/** 按 id 找预设；找不到返回第一个（记忆里的旧 id 失效时兜底）。 */
export function findDevice(id: string): Device {
    return DEVICES.find((device) => device.id === id) ?? DEVICES[0];
}
