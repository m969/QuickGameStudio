/**
 * client · 内容数据加载（本地单机模式）
 *
 * 定位：单机开发模式下从 public/data/ 拉取六张 JSON 表，交给内核 parseContent 做校验后返回。
 *       联机模式下内容由服务端在 hello 里统一下发（server/contentLoader.ts 读同一份文件），不走这里。
 */
import { parseContent, type Content } from "../kernel/index.ts";

/** 读取一张 JSON 表；HTTP 非 2xx 直接抛错，让问题在启动时暴露。 */
async function loadJson(name: string): Promise<unknown> {
    const base = import.meta.env.BASE_URL;
    const response = await fetch(`${base}data/${name}`);
    if (!response.ok) throw new Error(`内容数据加载失败：${name}（HTTP ${response.status}）`);
    return response.json() as Promise<unknown>;
}

/** 并行加载六张内容表并通过统一校验。 */
export async function loadContent(): Promise<Content> {
    const [zone, progression, skills, monsters, items, quests] = await Promise.all([
        loadJson("zone.json"),
        loadJson("progression.json"),
        loadJson("skills.json"),
        loadJson("monsters.json"),
        loadJson("items.json"),
        loadJson("quests.json"),
    ]);
    return parseContent({ zone, progression, skills, monsters, items, quests });
}
