/**
 * kernel · AI 对手（纯函数，无 DOM / 无 Date / 无 Math.random）
 *
 * 思路：
 *   1. 先看自己有没有一手获胜点、对手有没有下一手获胜点（必抢 / 必挡）；
 *   2. 用「最短连通代价」评估每个空点：己方连通还差几个空格、对手还差几个空格，差值越大越好；
 *   3. 难度：
 *      - easy   在得分前 4 的候选里用确定性 rng 随机选一个（会挡必杀，但会错失部分好点）；
 *      - normal 直接选评分最高点；
 *      - hard   对前 8 个候选做两步极小化：假设对手走最优应手后，取对己方最不坏的结果；
 *   4. 白方遇到可交换局面（Swap）时按首手是否落在中心区域决定是否交换。
 *
 * 所有搜索都在拷贝/临时改写的 cells 上进行并立即还原；不修改传入的 World。
 * 随机性只来自 makeRng(seed ^ 派生值)，可由 world 复现。
 */
import { BLACK, WHITE, oppositeColor, type AiDifficulty, type PlayerColor } from "./config.ts";
import { centerDistance, findWinningPath, neighborsFor, shortestPathCost } from "./hex.ts";
import { makeRng, rngNext } from "./rng.ts";
import type { Intent } from "./rules.ts";
import type { World } from "./world.ts";

interface ScoredMove {
    index: number;
    score: number;
    centerDist: number;
}

/** 收集所有空点索引。 */
function collectEmpty(cells: readonly number[]): number[] {
    const empty: number[] = [];
    for (let i = 0; i < cells.length; i += 1) {
        if (cells[i] === 0) empty.push(i);
    }
    return empty;
}

/** 某颜色在当前棋盘上的位置评估：己方所需空位越少越好、对手所需空位越多越好。 */
function evaluateFor(cells: readonly number[], size: number, color: PlayerColor): number {
    const opponent = oppositeColor(color);
    const dSelf = shortestPathCost(cells, size, color);
    const dOpponent = shortestPathCost(cells, size, opponent);
    return dOpponent - dSelf;
}

/** 模拟落在 index 后，从 color 视角给这一手打分（越高越好）。 */
function scoreMove(cells: number[], size: number, index: number, color: PlayerColor): number {
    const opponent = oppositeColor(color);
    cells[index] = color;
    const dSelf = shortestPathCost(cells, size, color);
    const dOpponent = shortestPathCost(cells, size, opponent);
    cells[index] = 0;

    let score = dOpponent - dSelf;
    // 微小偏好：靠近中心、与自己已有棋子相邻，用来打破平局。
    score += (size - centerDistance(size, index)) * 0.02;
    const neighbors = neighborsFor(size);
    let adjacentOwn = 0;
    for (const neighbor of neighbors[index]) {
        if (cells[neighbor] === color) adjacentOwn += 1;
    }
    score += adjacentOwn * 0.05;
    return score;
}

/** 找出某颜色所有「落一手立即连通」的空点。 */
function findWinningMoves(cells: number[], size: number, color: PlayerColor): number[] {
    const result: number[] = [];
    for (let index = 0; index < cells.length; index += 1) {
        if (cells[index] !== 0) continue;
        cells[index] = color;
        const won = findWinningPath(cells, size, color) !== null;
        cells[index] = 0;
        if (won) result.push(index);
    }
    return result;
}

/** 从一组候选里挑最靠近中心的（用于必胜点 / 无明显差别的候选）。 */
function pickCentral(candidates: number[], size: number): number {
    let best = candidates[0];
    let bestDist = centerDistance(size, best);
    for (let i = 1; i < candidates.length; i += 1) {
        const dist = centerDistance(size, candidates[i]);
        if (dist < bestDist) {
            best = candidates[i];
            bestDist = dist;
        }
    }
    return best;
}

/** 生成按评分从高到低排序的候选；平局时更靠近中心优先。 */
function rankMoves(cells: number[], size: number, empty: number[], color: PlayerColor): ScoredMove[] {
    const scored: ScoredMove[] = empty.map((index) => ({
        index,
        score: scoreMove(cells, size, index, color),
        centerDist: centerDistance(size, index),
    }));
    scored.sort((a, b) => b.score - a.score || a.centerDist - b.centerDist || a.index - b.index);
    return scored;
}

/** 困难 AI：对前若干个候选做两步极小化搜索（考虑对手最优应手）。 */
function chooseHard(cells: number[], size: number, empty: number[], color: PlayerColor, candidates: ScoredMove[]): number {
    const opponent = oppositeColor(color);
    const top = candidates.slice(0, Math.min(8, candidates.length));
    let bestIndex = top[0].index;
    let bestValue = -Infinity;
    let bestSingleScore = top[0].score;

    for (const candidate of top) {
        cells[candidate.index] = color;

        // 对手所有应手里，对手评估最高的一手 = 对己方最不利的一手。
        let opponentBest = -Infinity;
        for (const reply of empty) {
            if (cells[reply] !== 0) continue;
            cells[reply] = opponent;
            const valueForOpponent = evaluateFor(cells, size, opponent);
            cells[reply] = 0;
            if (valueForOpponent > opponentBest) opponentBest = valueForOpponent;
        }

        cells[candidate.index] = 0;
        const worstCaseForSelf = -opponentBest;
        if (
            worstCaseForSelf > bestValue ||
            (worstCaseForSelf === bestValue && candidate.score > bestSingleScore)
        ) {
            bestValue = worstCaseForSelf;
            bestIndex = candidate.index;
            bestSingleScore = candidate.score;
        }
    }

    return bestIndex;
}

/** 普通 / 困难模式下选落点。 */
function chooseMove(world: World, color: PlayerColor, difficulty: AiDifficulty, empty: number[]): number {
    if (empty.length === 0) return -1;
    const cells = world.cells;
    const size = world.size;
    const opponent = oppositeColor(color);

    // 1. 自己能一手赢：直接赢（多个必胜点取中心）。
    const ownWins = findWinningMoves(cells, size, color);
    if (ownWins.length > 0) return pickCentral(ownWins, size);

    // 2. 对手下一手能赢：必须挡；在必挡点里挑评分最高的（兼顾反攻）。
    const opponentWins = findWinningMoves(cells, size, opponent);
    if (opponentWins.length > 0) {
        let best = opponentWins[0];
        let bestScore = -Infinity;
        for (const index of opponentWins) {
            const score = scoreMove(cells, size, index, color);
            if (score > bestScore) {
                best = index;
                bestScore = score;
            }
        }
        return best;
    }

    // 3. 常规排序。
    const ranked = rankMoves(cells, size, empty, color);
    if (ranked.length === 0) return -1;

    if (difficulty === "hard") {
        return chooseHard(cells, size, empty, color, ranked);
    }

    if (difficulty === "easy") {
        const pool = ranked.slice(0, Math.min(4, ranked.length));
        const seed = (world.seed ^ Math.imul(world.moveCount + 1, 0x9e3779b1)) >>> 0;
        const rng = makeRng(seed);
        const pick = Math.min(pool.length - 1, Math.floor(rngNext(rng) * pool.length));
        return pool[pick].index;
    }

    return ranked[0].index;
}

/** 白方 AI 是否交换执子：首手落在中心区域则交换（不同难度阈值不同）。 */
function shouldSwap(world: World, difficulty: AiDifficulty): boolean {
    if (world.lastMove === null || world.moveCount !== 1) return false;
    const ratio = difficulty === "easy" ? 0.16 : difficulty === "normal" ? 0.24 : 0.3;
    return centerDistance(world.size, world.lastMove) <= world.size * ratio;
}

/**
 * AI 走出一步：返回要应用的 Intent（place / swap），无需行动或游戏结束返回 null。
 * 调用方把返回的 Intent 交给 applyIntent；AI 本身不改 world。
 */
export function chooseAiAction(world: World, difficulty: AiDifficulty): Intent | null {
    if (world.phase !== "playing") return null;
    const color = world.turn;

    if (world.swapAvailable && color === WHITE && shouldSwap(world, difficulty)) {
        return { type: "swap" };
    }

    const empty = collectEmpty(world.cells);
    const index = chooseMove(world, color, difficulty, empty);
    if (index < 0) return null;
    return { type: "place", index };
}

/** 供调试 / 展示用：某颜色当前的最短连接成本（空格数）。 */
export function connectionDistance(world: World, color: PlayerColor): number {
    return shortestPathCost(world.cells, world.size, color);
}

/** 供渲染 / HUD 判断用：黑方目标边 black，白方目标边 white。 */
export const TARGET_EDGES = { [BLACK]: "top-bottom", [WHITE]: "left-right" } as const;
