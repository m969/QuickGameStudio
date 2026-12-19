/**
 * kernel · 世界数据与构造
 *
 * 定位：定义 Hex 对局世界（棋盘格子、轮到谁、胜负与交换规则状态）、创建与重置世界。
 *       World 全部字段可 JSON 往返（TEMPLATE-SPEC §4），不含函数与循环引用。
 * 协调：棋盘邻接、胜负连通判定放在 hex.ts；AI 放在 ai.ts；规则入口在 rules.ts。
 */
import { BLACK, DEFAULT_BOARD_SIZE, normalizeBoardSize, type PlayerColor } from "./config.ts";
import { makeRng, type Rng } from "./rng.ts";

/** 对局阶段。 */
export type Phase = "playing" | "over";

/** 内核产出的一次性事件（由 present 消费成落子 / 涟漪 / 交换 / 胜利动画）。 */
export type GameEvent =
    | { type: "place"; index: number; color: PlayerColor }
    | { type: "swap" }
    | { type: "win"; winner: PlayerColor; path: number[] }
    | { type: "restart" };

/**
 * 完整对局状态。
 * 格子索引：index = row * size + col；row 从上到下 0..size-1，col 从左上到右下 0..size-1。
 * 黑方连接 row=0 与 row=size-1；白方连接 col=0 与 col=size-1。
 */
export interface World {
    /** 生成种子（AI 若需要随机性从它派生；对局本身无随机）。 */
    seed: number;
    /** 可序列化随机源（保留模板字段）。 */
    rng: Rng;
    /** 累计时间 / 步数（回合制不驱动逻辑，保留契约）。 */
    time: number;
    ticks: number;
    /** 棋盘边长 n（n×n 格）。 */
    size: number;
    /** 是否启用交换规则（Swap / pie rule）。 */
    swapEnabled: boolean;
    /** 长度 n*n 的格子数组：0 空 / 1 黑 / 2 白。 */
    cells: number[];
    /** 当前轮到哪一方落子。 */
    turn: PlayerColor;
    phase: Phase;
    /** 0 未分胜负；1 黑胜；2 白胜。 */
    winner: 0 | PlayerColor;
    /** 获胜连通路径（格子索引数组），供渲染高亮。 */
    winPath: number[];
    /** 已落子总数。 */
    moveCount: number;
    /** 最后一手落子位置；无落子为 null。 */
    lastMove: number | null;
    /** 当前是否允许白方交换执子（仅第一手黑棋后为 true）。 */
    swapAvailable: boolean;
    /** 本局是否已经使用过交换规则。 */
    swapped: boolean;
    /** 待消费事件；drainEvents 之后清空。 */
    events: GameEvent[];
}

/** 创建一个新对局世界，黑方先手。 */
export function createWorld(opts: { seed: number; size?: number; swapEnabled?: boolean }): World {
    const size = normalizeBoardSize(opts.size ?? DEFAULT_BOARD_SIZE);
    const seed = opts.seed >>> 0;
    return {
        seed,
        rng: makeRng(seed),
        time: 0,
        ticks: 0,
        size,
        swapEnabled: opts.swapEnabled !== false,
        cells: new Array<number>(size * size).fill(0),
        turn: BLACK,
        phase: "playing",
        winner: 0,
        winPath: [],
        moveCount: 0,
        lastMove: null,
        swapAvailable: false,
        swapped: false,
        events: [],
    };
}

/** 清空棋盘回到开局状态（保留尺寸、交换规则设置、种子）。 */
export function resetWorld(world: World): void {
    world.cells.fill(0);
    world.turn = BLACK;
    world.phase = "playing";
    world.winner = 0;
    world.winPath = [];
    world.moveCount = 0;
    world.lastMove = null;
    world.swapAvailable = false;
    world.swapped = false;
}
