/**
 * PlayStudio · 设备预设
 *
 * 定位：试玩台里可选的"手机壳"。宽高是**逻辑分辨率（CSS 像素）**，DPR 只用于信息展示——
 *       浏览器窗口无法真的改变 devicePixelRatio，所以 DPR 列仅供参考，
 *       真实的高分屏表现要看游戏内部的 renderer.setPixelRatio 封顶策略。
 *
 * 竖屏小游戏以 390×844 为设计基准（与 GamePrograms 里的舞台比例一致），
 * 选中它时与真机画面基本 1:1。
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
    { id: "iphone14", name: "iPhone 14 / 15", width: 390, height: 844, dpr: 3, baseline: true },
    { id: "iphone15pro", name: "iPhone 15 Pro", width: 393, height: 852, dpr: 3 },
    { id: "iphonese", name: "iPhone SE", width: 375, height: 667, dpr: 2 },
    { id: "pixel7", name: "Pixel 7", width: 412, height: 915, dpr: 2.625 },
    { id: "galaxys8", name: "Galaxy S8", width: 360, height: 740, dpr: 4 },
    { id: "ipadmini", name: "iPad mini", width: 744, height: 1133, dpr: 2 },
    { id: "landscape", name: "横屏 844×390", width: 844, height: 390, dpr: 3 },
];

/** 按 id 找预设；找不到返回第一个（记忆里的旧 id 失效时兜底）。 */
export function findDevice(id: string): Device {
    return DEVICES.find((device) => device.id === id) ?? DEVICES[0];
}
