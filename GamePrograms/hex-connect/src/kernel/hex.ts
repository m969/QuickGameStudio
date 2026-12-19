/**
 * kernel · 六边形棋盘拓扑与连通算法
 *
 * 坐标：index = row * size + col；采用 pointy-top 六边形的 axial 邻接：
 *   (r,c) 的六个邻居 = (r,c±1)、(r±1,c)、(r-1,c+1)、(r+1,c-1)。
 * 边归属：黑方（1）连接 top(row=0) 与 bottom(row=size-1)；白方（2）连接 left(col=0) 与 right(col=size-1)。
 * 本文件全是纯函数；邻接表按 size 缓存（只依赖尺寸，结果确定）。
 */
import { BLACK, WHITE, type PlayerColor } from "./config.ts";

/** 邻居增量：[dr, dc]。 */
const DIRS: ReadonlyArray<readonly [number, number]> = [
    [0, 1],
    [0, -1],
    [1, 0],
    [-1, 0],
    [-1, 1],
    [1, -1],
];

/** 邻接表缓存：size → 每个格子的邻居索引数组。 */
const NEIGHBOR_CACHE = new Map<number, number[][]>();

/** 取某个尺寸的邻接表（首次调用时构建并缓存）。 */
export function neighborsFor(size: number): number[][] {
    let cached = NEIGHBOR_CACHE.get(size);
    if (cached) return cached;
    const table: number[][] = new Array(size * size);
    for (let row = 0; row < size; row += 1) {
        for (let col = 0; col < size; col += 1) {
            const index = row * size + col;
            const list: number[] = [];
            for (const [dr, dc] of DIRS) {
                const nr = row + dr;
                const nc = col + dc;
                if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
                list.push(nr * size + nc);
            }
            table[index] = list;
        }
    }
    cached = table;
    NEIGHBOR_CACHE.set(size, cached);
    return cached;
}

export function rowOf(index: number, size: number): number {
    return Math.floor(index / size);
}

export function colOf(index: number, size: number): number {
    return index % size;
}

export function indexOf(row: number, col: number, size: number): number {
    return row * size + col;
}

/** 格子到棋盘中心的六边形距离（cube 距离），用于 AI 中心偏好与交换判断。 */
export function centerDistance(size: number, index: number): number {
    const center = (size - 1) / 2;
    const dq = colOf(index, size) - center;
    const dr = rowOf(index, size) - center;
    return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
}

function isStartBoundary(index: number, size: number, color: PlayerColor): boolean {
    return color === BLACK ? rowOf(index, size) === 0 : colOf(index, size) === 0;
}

function isEndBoundary(index: number, size: number, color: PlayerColor): boolean {
    return color === BLACK ? rowOf(index, size) === size - 1 : colOf(index, size) === size - 1;
}

/**
 * 查找某颜色是否已经连通两条目标边；连通则返回其中一条路径（格子索引数组），否则 null。
 * BFS 从所有起点边棋子出发，到达任意终点边棋子即结束；路径顺序从起点到终点。
 */
export function findWinningPath(cells: readonly number[], size: number, color: PlayerColor): number[] | null {
    const total = size * size;
    const neighbors = neighborsFor(size);
    const parent = new Int32Array(total).fill(-1);
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;

    for (let index = 0; index < total; index += 1) {
        if (cells[index] === color && isStartBoundary(index, size, color)) {
            parent[index] = index;
            queue[tail] = index;
            tail += 1;
        }
    }

    while (head < tail) {
        const current = queue[head];
        head += 1;
        if (isEndBoundary(current, size, color)) {
            const path: number[] = [];
            let cursor = current;
            while (true) {
                path.push(cursor);
                const before = parent[cursor];
                if (before === cursor) break;
                cursor = before;
            }
            path.reverse();
            return path;
        }
        for (const next of neighbors[current]) {
            if (cells[next] !== color || parent[next] !== -1) continue;
            parent[next] = current;
            queue[tail] = next;
            tail += 1;
        }
    }
    return null;
}

/** 判断某颜色是否已经连通。 */
export function hasWon(cells: readonly number[], size: number, color: PlayerColor): boolean {
    return findWinningPath(cells, size, color) !== null;
}

/** 不可达代价（棋盘最大 13×13，路径空位数最多 169，999 足够当 ∞）。 */
export const INFINITE_COST = 999;

/**
 * 某颜色连通两条目标边最少还需要占用多少个空格（已有棋子代价 0，空格代价 1，对手棋子不可通行）。
 * 0 表示已经连通；INFINITE_COST 表示被完全封锁。
 * 用 0-1 BFS 在规则棋盘上求最短路，供 AI 评估与落点打分使用。
 */
export function shortestPathCost(cells: readonly number[], size: number, color: PlayerColor): number {
    const total = size * size;
    const neighbors = neighborsFor(size);
    const opponent = color === BLACK ? WHITE : BLACK;
    const dist = new Uint16Array(total);
    dist.fill(INFINITE_COST);
    const visited = new Uint8Array(total);

    // 0-1 BFS 用环形双端队列；每条边最多引起少量入队，容量取格子数的 8 倍足够。
    const capacity = total * 8 + 16;
    const deque = new Int32Array(capacity);
    let head = 0;
    let tail = 0;
    let count = 0;

    const pushFront = (node: number): void => {
        head = (head - 1 + capacity) % capacity;
        deque[head] = node;
        count += 1;
    };
    const pushBack = (node: number): void => {
        deque[tail] = node;
        tail = (tail + 1) % capacity;
        count += 1;
    };

    for (let index = 0; index < total; index += 1) {
        if (!isStartBoundary(index, size, color)) continue;
        const cell = cells[index];
        if (cell === opponent) continue;
        const cost = cell === color ? 0 : 1;
        if (cost < dist[index]) {
            dist[index] = cost;
            if (cost === 0) pushFront(index);
            else pushBack(index);
        }
    }

    while (count > 0) {
        const current = deque[head];
        head = (head + 1) % capacity;
        count -= 1;
        if (visited[current]) continue;
        visited[current] = 1;

        if (isEndBoundary(current, size, color)) return dist[current];

        const base = dist[current];
        for (const next of neighbors[current]) {
            if (visited[next]) continue;
            const cell = cells[next];
            if (cell === opponent) continue;
            const stepCost = cell === color ? 0 : 1;
            const nextCost = base + stepCost;
            if (nextCost < dist[next]) {
                dist[next] = nextCost;
                if (stepCost === 0) pushFront(next);
                else pushBack(next);
            }
        }
    }

    return INFINITE_COST;
}

/** 统计空格数量。 */
export function countEmpty(cells: readonly number[]): number {
    let count = 0;
    for (let i = 0; i < cells.length; i += 1) {
        if (cells[i] === 0) count += 1;
    }
    return count;
}
