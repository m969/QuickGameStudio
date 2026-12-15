/**
 * client · 存档
 *
 * 定位：把内核的 SaveData 落到浏览器里（localStorage 自动存档）并支持导出/导入文件。
 *       这是 client 层的职责：它可以用 Date、可以用 DOM/File API，内核不碰这些。
 *
 * 三种用法：
 *   自动存档：loadSave() 开局读一次，saveNow(world) 定时写
 *   导出文件：downloadSave(world) 下载一份 JSON，方便备份或分享给朋友
 *   导入文件：readSaveFile(file) 解析成 World，替换当前这局
 *
 * 限制：只在单进程（本地世界）模式下有意义。?net=server 时世界在服务端，
 *       客户端存下的是服务端某一瞬间的快照，恢复后两边会不同步，所以那种模式下不主动存档。
 */
import { fromSave, toSave, type SaveData } from "../kernel/save.ts";
import type { World } from "../kernel/index.ts";

/** localStorage 的键；带版本号，格式升级后旧档自然失效。 */
const STORAGE_KEY = "island-tycoon.save.v1";

/** 自动存档间隔（毫秒）。5 秒既不会频繁写盘，也不会丢太多进度。 */
const AUTOSAVE_INTERVAL = 5000;

/**
 * 读存档。没有、坏了、版本对不上都返回 null——调用方据此新开一局。
 * 解析失败时会顺手清掉坏档，避免每次启动都白读一遍。
 */
export function loadSave(): World | null {
    let raw: string | null = null;
    try {
        raw = localStorage.getItem(STORAGE_KEY);
    } catch {
        // 隐私模式下 localStorage 可能直接抛异常，当作没有存档。
        return null;
    }
    if (!raw) return null;

    try {
        const world = fromSave(JSON.parse(raw));
        if (world) return world;
    } catch {
        // 落到下面统一清理
    }

    clearSave();
    return null;
}

/** 写存档。写失败（配额满 / 隐私模式）时静默忽略——存档不该让游戏崩。 */
export function saveNow(world: World): void {
    try {
        const data: SaveData = toSave(world, Date.now());
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
        // 忽略：玩家仍能继续玩，只是这一局不落盘。
    }
}

/** 清档（重开一局时调用）。 */
export function clearSave(): void {
    try {
        localStorage.removeItem(STORAGE_KEY);
    } catch {
        // 同上，忽略。
    }
}

/**
 * 自动存档器：按固定间隔写盘，并保证"重开"后第一次写盘会覆盖旧档。
 * 返回一个每帧调用的 tick 函数，由 client 的主循环驱动。
 */
export function createAutosave(world: () => World): { tick: (dt: number) => void; flush: () => void } {
    let elapsed = 0;

    return {
        tick(dt: number): void {
            elapsed += dt;
            if (elapsed < AUTOSAVE_INTERVAL / 1000) return;
            elapsed = 0;
            saveNow(world());
        },
        /** 立刻写一次（页面隐藏 / 关闭前调用）。 */
        flush(): void {
            elapsed = 0;
            saveNow(world());
        },
    };
}

/** 导出成 JSON 文件下载。文件名带时间戳，便于区分多份存档。 */
export function downloadSave(world: World): void {
    const data = toSave(world, Date.now());
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");
    link.href = url;
    link.download = `island-tycoon-${new Date(data.savedAt).toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`;
    link.click();

    // 下载是异步的，稍后释放 URL 即可。
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 读一个用户选中的存档文件；解析失败返回 null。 */
export async function readSaveFile(file: File): Promise<World | null> {
    try {
        const text = await file.text();
        return fromSave(JSON.parse(text));
    } catch {
        return null;
    }
}
