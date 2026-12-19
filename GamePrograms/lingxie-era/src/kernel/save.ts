/**
 * kernel · 玩家存档序列化
 *
 * 定位：定义落盘字段、校验并恢复玩家。派生属性（最大生命/攻击力）不落盘，读档时按境界重算。
 *       存档只保留"进度与装配"，不保留输入、冷却、锁定目标这类运行期瞬态。
 * 禁令：不碰文件系统与网络（读写盘由 server/persist.ts 负责）。
 */
import {
    DEFAULT_EQUIPPED,
    DEFAULT_OWNED,
    HUB,
    MODULE_SLOTS,
    MODULES,
    PLAYER_BASE,
    PLAYER_ID_PATTERN,
    REALMS,
    WORLD_BOUNDS,
    type ModuleDef,
} from "./config.ts";
import { clampToBounds, sanitizeName, type PlayerState, type World } from "./world.ts";

/** 落盘存档结构。 */
export interface SavedPlayer {
    id: string;
    name: string;
    x: number;
    z: number;
    hp: number;
    realm: number;
    exp: number;
    cores: number;
    ownedModules: string[];
    equipped: string[];
}

/** 从运行期玩家状态提取存档对象。 */
export function serializePlayer(player: PlayerState): SavedPlayer {
    return {
        id: player.id,
        name: player.name,
        x: Math.round(player.x * 100) / 100,
        z: Math.round(player.z * 100) / 100,
        hp: Math.round(player.hp * 10) / 10,
        realm: player.realm,
        exp: Math.round(player.exp),
        cores: Math.max(0, Math.round(player.cores)),
        ownedModules: [...player.ownedModules],
        equipped: [...player.equipped],
    };
}

/** 校验并规范化存档；明显损坏返回 null，让服务端当作新玩家处理。 */
export function parseSavedPlayer(raw: unknown): SavedPlayer | null {
    if (!raw || typeof raw !== "object") return null;
    const data = raw as Record<string, unknown>;
    if (typeof data.id !== "string" || !PLAYER_ID_PATTERN.test(data.id)) return null;
    if (typeof data.name !== "string") return null;
    if (typeof data.x !== "number" || !Number.isFinite(data.x)) return null;
    if (typeof data.z !== "number" || !Number.isFinite(data.z)) return null;

    const realm = typeof data.realm === "number" && Number.isFinite(data.realm) ? Math.floor(data.realm) : 0;
    const hp = typeof data.hp === "number" && Number.isFinite(data.hp) ? data.hp : REALMS[0].maxHp;
    const exp = typeof data.exp === "number" && Number.isFinite(data.exp) ? Math.max(0, data.exp) : 0;
    const cores = typeof data.cores === "number" && Number.isFinite(data.cores) ? Math.max(0, data.cores) : 0;
    const ownedModules = sanitizeModuleList(data.ownedModules, DEFAULT_OWNED);
    if (ownedModules.length === 0) ownedModules.push(...DEFAULT_OWNED);
    const equipped = sanitizeModuleList(data.equipped, DEFAULT_EQUIPPED).filter((id) => ownedModules.includes(id)).slice(0, MODULE_SLOTS);

    return {
        id: data.id,
        name: data.name,
        x: data.x,
        z: data.z,
        hp,
        realm: Math.min(Math.max(realm, 0), REALMS.length - 1),
        exp,
        cores,
        ownedModules,
        equipped,
    };
}

/** 把字符串数组收敛成合法模块 id 列表；非数组返回兜底。 */
function sanitizeModuleList(raw: unknown, fallback: string[]): string[] {
    if (!Array.isArray(raw)) return [...fallback];
    const valid = new Set<string>(MODULES.map((module) => module.id));
    const result: string[] = [];
    for (const item of raw) {
        if (typeof item !== "string" || !valid.has(item) || result.includes(item)) continue;
        result.push(item);
    }
    return result;
}

/**
 * 把存档恢复成世界里的玩家对象（若同 id 已存在则替换）。
 * 位置会夹回地图边界，生命按当前境界夹到 1..最大生命；运行期字段重新初始化。
 */
export function restorePlayer(world: World, saved: SavedPlayer): PlayerState {
    const realm = Math.min(Math.max(saved.realm, 0), REALMS.length - 1);
    const maxHp = REALMS[realm].maxHp;
    const position = clampToBounds(saved.x, saved.z, PLAYER_BASE.radius);
    const validIds = new Set<string>(MODULES.map((module) => module.id));
    const ownedModules = Array.from(new Set(saved.ownedModules.filter((id) => validIds.has(id))));
    if (ownedModules.length === 0) ownedModules.push(...DEFAULT_OWNED);
    const equipped = resolveEquipped(saved.equipped, ownedModules);

    const player: PlayerState = {
        id: saved.id,
        name: sanitizeName(saved.name, `修士${saved.id.slice(0, 4)}`),
        x: position.x,
        z: position.z,
        heading: 0.6,
        hp: Math.min(Math.max(saved.hp, 1), maxHp),
        shield: 0,
        shieldTime: 0,
        realm,
        exp: REALMS[realm].expToNext === null ? 0 : Math.max(0, saved.exp),
        cores: Math.max(0, Math.round(saved.cores)),
        ownedModules,
        equipped,
        cooldowns: [0, 0, 0],
        targetId: null,
        inputX: 0,
        inputZ: 0,
        inputAt: -10,
    };

    world.players[player.id] = player;
    return player;
}

/** 过滤非法 / 同槽位冲突 / 超出槽位上限的装配列表。 */
function resolveEquipped(equipped: string[], owned: string[]): string[] {
    const definitions = new Map<string, ModuleDef>(MODULES.map((module) => [module.id, module]));
    const usedSlots = new Set<string>();
    const result: string[] = [];
    for (const id of equipped) {
        if (result.length >= MODULE_SLOTS) break;
        if (!owned.includes(id) || result.includes(id)) continue;
        const def = definitions.get(id);
        if (!def) continue;
        if (def.slot !== "passive" && usedSlots.has(def.slot)) continue;
        if (def.slot !== "passive") usedSlots.add(def.slot);
        result.push(id);
    }
    return result;
}

/** 新建玩家或读档时可选：默认出生点（供 server/本地初始化参考）。 */
export const DEFAULT_SPAWN = { x: HUB.x, z: HUB.z, bounds: WORLD_BOUNDS };
