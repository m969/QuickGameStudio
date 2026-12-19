/**
 * kernel · 规则推进
 *
 * 定位：Hex 对局的唯一写入口。六入口契约保留：
 *   applyIntent  落子 / 交换执子 / 重开（唯一改世界的地方）
 *   step         回合制不驱动逻辑，只累计时间步数（满足固定步长契约）
 *   drainEvents  取走本帧事件
 *   snapshot     给 present 的浅视图
 *   hashState    状态摘要（FNV-1a）
 * 规则：黑方连接上下边、白方连接左右边；不可移动 / 提子；支持 Swap 交换规则。
 */
import { BLACK, WHITE, oppositeColor, type PlayerColor } from "./config.ts";
import { findWinningPath } from "./hex.ts";
import { resetWorld, type GameEvent, type Phase, type World } from "./world.ts";

/** 外部意图：必须可 JSON 序列化且带 type 字段。 */
export type Intent =
    | { type: "place"; index: number }
    | { type: "swap" }
    | { type: "restart" };

/** 交给表现层 / 网络的浅视图（不含一次性事件）。 */
export interface Snapshot {
    size: number;
    swapEnabled: boolean;
    cells: number[];
    turn: PlayerColor;
    phase: Phase;
    winner: 0 | PlayerColor;
    winPath: number[];
    moveCount: number;
    lastMove: number | null;
    swapAvailable: boolean;
    swapped: boolean;
}

/** 服务端校验客户端 POST 的意图：结构非法返回 null。 */
export function parseIntent(raw: unknown): Intent | null {
    if (!raw || typeof raw !== "object") return null;
    const data = raw as Record<string, unknown>;
    switch (data.type) {
        case "place": {
            if (typeof data.index !== "number" || !Number.isFinite(data.index)) return null;
            return { type: "place", index: Math.floor(data.index) };
        }
        case "swap":
            return { type: "swap" };
        case "restart":
            return { type: "restart" };
        default:
            return null;
    }
}

/** 判断某个空点当前是否可落子（不检查是否轮到哪个玩家，那由调用方保证）。 */
export function isLegalPlace(world: World, index: number): boolean {
    if (world.phase !== "playing") return false;
    if (!Number.isInteger(index)) return false;
    if (index < 0 || index >= world.size * world.size) return false;
    return world.cells[index] === 0;
}

/**
 * 应用一条意图。
 * 非法操作（越界、已占格、非交换时机、未结束重开）静默忽略，不改世界。
 */
export function applyIntent(world: World, intent: Intent): void {
    switch (intent.type) {
        case "place": {
            if (!isLegalPlace(world, intent.index)) return;
            const color = world.turn;
            const index = intent.index;
            world.cells[index] = color;
            world.moveCount += 1;
            world.lastMove = index;
            world.events.push({ type: "place", index, color });

            const path = findWinningPath(world.cells, world.size, color);
            if (path !== null) {
                world.phase = "over";
                world.winner = color;
                world.winPath = path;
                world.swapAvailable = false;
                world.events.push({ type: "win", winner: color, path: [...path] });
                return;
            }

            if (color === BLACK && world.moveCount === 1 && world.swapEnabled) {
                world.turn = WHITE;
                world.swapAvailable = true;
            } else {
                world.turn = oppositeColor(color);
                world.swapAvailable = false;
            }
            return;
        }
        case "swap": {
            if (world.phase !== "playing" || !world.swapAvailable) return;
            if (world.turn !== WHITE || world.moveCount !== 1) return;
            world.swapAvailable = false;
            world.swapped = true;
            world.events.push({ type: "swap" });
            // 交换执子后棋盘不变，仍由白方落子（旧黑方玩家改执白棋）。
            return;
        }
        case "restart": {
            if (world.phase !== "over") return;
            resetWorld(world);
            world.events.push({ type: "restart" });
            return;
        }
    }
}

/** 固定步长推进：回合制不需要自动逻辑，只累计时间与步数（满足内核契约）。 */
export function step(world: World, dt: number): void {
    world.ticks += 1;
    world.time += dt;
}

/** 取走本帧事件并清空。 */
export function drainEvents(world: World): GameEvent[] {
    if (world.events.length === 0) return [];
    const events = world.events;
    world.events = [];
    return events;
}

/** 浅视图：拷贝容易变化的数组 / 引用，避免上层持有内部引用。 */
export function snapshot(world: World): Snapshot {
    return {
        size: world.size,
        swapEnabled: world.swapEnabled,
        cells: [...world.cells],
        turn: world.turn,
        phase: world.phase,
        winner: world.winner,
        winPath: [...world.winPath],
        moveCount: world.moveCount,
        lastMove: world.lastMove,
        swapAvailable: world.swapAvailable,
        swapped: world.swapped,
    };
}

/**
 * 状态摘要（FNV-1a 32 位）。
 * 排除 events（一次性），时间取整到微秒；同一份 world JSON 往返后摘要一致。
 */
export function hashState(world: World): string {
    const text = JSON.stringify({
        seed: world.seed,
        rng: world.rng.state,
        time: Math.round(world.time * 1e6),
        size: world.size,
        swapEnabled: world.swapEnabled,
        cells: world.cells,
        turn: world.turn,
        phase: world.phase,
        winner: world.winner,
        winPath: world.winPath,
        moveCount: world.moveCount,
        lastMove: world.lastMove,
        swapAvailable: world.swapAvailable,
        swapped: world.swapped,
    });

    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}
