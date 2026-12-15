/**
 * kernel · 存档序列化
 *
 * 定位：把 World 与一份可长期保存的 SaveData 互相转换。
 *       World 本身在设计上就是"纯数据 + 可 JSON 往返"，所以这里只做两件事：
 *       挑字段（去掉不必要的一次性数据）和**校验**（外部存档可能是旧版本或被改坏的）。
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 DOM、不引 three、不读 Date——
 * 存档时间戳由调用方（client）算好传进来，内核只负责装。
 */
import { createWorld, recomputeStats, type Building, type World } from "./world.ts";
import type { Rng } from "./rng.ts";

/** 存档格式版本。World 结构改了就加一，旧存档会被拒绝而不是崩掉。 */
export const SAVE_VERSION = 1;

/**
 * 一份存档。
 * 只存会影响玩法的量：建筑、金币、居民、成就、随机源状态。
 * rating / homes / capacity / tourists / stars 都是**推导量**，恢复时重算，不信任存档里的值。
 */
export interface SaveData {
    version: number;
    /** 存档时间戳（毫秒）。由调用方传入，内核不读时钟。 */
    savedAt: number;
    seed: number;
    time: number;
    ticks: number;
    coins: number;
    residents: number;
    incomeProgress: number;
    nextId: number;
    achievements: string[];
    buildings: Building[];
    rng: Rng;
}

/** 导出存档。`savedAt` 由调用方给出（client 用 Date.now()）。 */
export function toSave(world: World, savedAt: number): SaveData {
    return {
        version: SAVE_VERSION,
        savedAt,
        seed: world.seed,
        time: world.time,
        ticks: world.ticks,
        coins: world.coins,
        residents: world.residents,
        incomeProgress: world.incomeProgress,
        nextId: world.nextId,
        achievements: [...world.achievements],
        buildings: world.buildings.map((b) => ({ ...b })),
        rng: { ...world.rng },
    };
}

/**
 * 从存档恢复世界；不合法时返回 null（调用方据此退回新开一局）。
 *
 * 校验故意做得严格但简短：版本、必需字段类型、数值有限性。
 * 任何一项不对就整体拒绝——半个坏存档比没有存档更难查。
 */
export function fromSave(data: unknown): World | null {
    if (!data || typeof data !== "object") return null;

    const save = data as Partial<SaveData>;
    if (save.version !== SAVE_VERSION) return null;
    if (!Array.isArray(save.buildings) || !Array.isArray(save.achievements)) return null;
    if (!isFiniteNumber(save.seed) || !isFiniteNumber(save.coins)) return null;

    const buildings = save.buildings.filter(isValidBuilding);
    if (buildings.length !== save.buildings.length) return null;

    const world = createWorld({ seed: save.seed });

    world.time = finiteOr(save.time, 0);
    world.ticks = finiteOr(save.ticks, 0);
    world.coins = save.coins;
    world.residents = finiteOr(save.residents, 0);
    world.incomeProgress = finiteOr(save.incomeProgress, 0);
    world.nextId = Math.max(finiteOr(save.nextId, 1), maxId(buildings) + 1);
    world.achievements = save.achievements.filter((id): id is string => typeof id === "string");
    world.buildings = buildings;
    world.rng = isFiniteNumber(save.rng?.state) ? { state: save.rng.state } : world.rng;

    // 推导量一律重算：旧存档里的 rating / capacity 可能来自不同版本的公式。
    recomputeStats(world);

    return world;
}

/** 数值字段是否是可用的有限数（拒绝 NaN / Infinity / 字符串）。 */
function isFiniteNumber(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

function finiteOr(value: unknown, fallback: number): number {
    return isFiniteNumber(value) ? value : fallback;
}

/** 建筑条目是否合法：id/type/坐标齐全，阶段是已知值。 */
function isValidBuilding(value: unknown): value is Building {
    if (!value || typeof value !== "object") return false;
    const b = value as Partial<Building>;
    return (
        isFiniteNumber(b.id) &&
        typeof b.type === "string" &&
        isFiniteNumber(b.x) &&
        isFiniteNumber(b.z) &&
        isFiniteNumber(b.w) &&
        isFiniteNumber(b.h) &&
        (b.phase === "building" || b.phase === "active") &&
        isFiniteNumber(b.progress)
    );
}

/** 已有建筑里的最大 id，用于保证 nextId 不会与它们撞车。 */
function maxId(buildings: Building[]): number {
    return buildings.reduce((max, b) => Math.max(max, b.id), 0);
}
