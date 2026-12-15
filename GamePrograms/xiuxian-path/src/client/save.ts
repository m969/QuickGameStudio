/**
 * client · 存档同步
 *
 * 定位：唯一和 server 打交道的地方。存档文件的格式与校验在 kernel/save.ts，
 *       这里只负责 HTTP 与"读失败要不要继续玩"这种客户端决策。
 *
 * 为什么存档放 server：单机也要能跨浏览器/清缓存不丢进度，
 * 而且存档是"有状态的东西"，不该塞进 localStorage 那种随时被清的地方。
 */
import { restoreSave, type RestoreResult, type SaveData } from "../kernel/index.ts";

/** 读存档。没有存档时返回 null（首次进游戏）。 */
export async function loadSave(): Promise<RestoreResult | null> {
    const response = await fetch("/api/save", { headers: { Accept: "application/json" } });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`读取存档失败：HTTP ${response.status}`);

    const body: unknown = await response.json();
    if (body === null) return null;
    return restoreSave(body, { savedAtFallback: 0 });
}

/** 写存档。失败抛出，让调用方决定是否提示。 */
export async function writeSave(data: SaveData): Promise<void> {
    const response = await fetch("/api/save", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
    });

    if (!response.ok) {
        const message = await readError(response);
        throw new Error(message);
    }
}

/** 清空存档（调试抽屉用）。 */
export async function resetSave(): Promise<void> {
    const response = await fetch("/api/save", { method: "DELETE" });
    if (!response.ok) throw new Error(await readError(response));
}

async function readError(response: Response): Promise<string> {
    try {
        const body: unknown = await response.json();
        if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") {
            return body.error;
        }
    } catch {
        // 响应不是 JSON：退回状态码描述。
    }
    return `本地存档服务返回 HTTP ${response.status}`;
}
