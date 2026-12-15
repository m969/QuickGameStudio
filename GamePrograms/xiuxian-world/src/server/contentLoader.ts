/**
 * server · 内容数据加载
 *
 * 定位：服务端启动时从 <root>/public/data/ 读取六张 JSON 表，走内核统一校验。
 *       客户端联机模式的内容表由 hello 下发，来源就是这里读到的同一份。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseContent, type Content } from "../kernel/index.ts";

/** 读取并校验全部内容表；JSON 解析失败或引用不完整会直接抛错。 */
export async function loadServerContent(root: string): Promise<Content> {
    const dir = path.join(root, "public", "data");

    async function load(name: string): Promise<unknown> {
        const text = await readFile(path.join(dir, name), "utf8");
        return JSON.parse(text) as unknown;
    }

    const [zone, progression, skills, monsters, items, quests] = await Promise.all([
        load("zone.json"),
        load("progression.json"),
        load("skills.json"),
        load("monsters.json"),
        load("items.json"),
        load("quests.json"),
    ]);

    return parseContent({ zone, progression, skills, monsters, items, quests });
}
