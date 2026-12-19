/**
 * server · 玩家存档持久化
 *
 * 定位：每名玩家一个 JSON 文件（server/data/players/<sid>.json），原子写（临时文件 + rename）。
 *       文件名来自服务端校验过的 sid（PLAYER_ID_PATTERN），不会出现路径分隔符。
 *       原型阶段 50~100 人够用；后续要上量可替换为 SQLite，这里保持 load/save 两件事。
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
    parseSavedPlayer,
    serializePlayer,
    type PlayerState,
    type SavedPlayer,
} from "../kernel/index.ts";

/** 玩家存档目录。 */
export function playerDataDir(root: string): string {
    return path.join(root, "server", "data", "players");
}

/** 某个玩家的存档文件路径。 */
function playerFile(root: string, id: string): string {
    return path.join(playerDataDir(root), `${id}.json`);
}

/**
 * 读取存档；文件不存在返回 null，JSON 损坏时打一条警告并返回 null（不让坏档阻塞进服）。
 */
export async function loadSavedPlayer(root: string, id: string): Promise<SavedPlayer | null> {
    const file = playerFile(root, id);
    let text: string;
    try {
        text = await readFile(file, "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
    }

    try {
        return parseSavedPlayer(JSON.parse(text) as unknown);
    } catch (error) {
        console.warn(`[persist] 存档损坏，忽略并重新开始：${file}`, error);
        return null;
    }
}

/** 原子写存档：先写同目录临时文件再 rename，避免进程中断留下半截 JSON。 */
export async function savePlayer(root: string, id: string, player: PlayerState): Promise<void> {
    const dir = playerDataDir(root);
    await mkdir(dir, { recursive: true });
    const file = playerFile(root, id);
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(serializePlayer(player), null, 2), "utf8");
    await rename(tmp, file);
}
