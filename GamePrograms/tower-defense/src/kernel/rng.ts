/**
 * kernel · 随机数
 *
 * 定位：内核里唯一允许的随机来源。状态是一个 uint32，可 JSON 序列化，
 *       因此"同种子 + 同意图流"必然复现同一个世界（TEMPLATE-SPEC §6）。
 *
 * 用法：
 *   const world = createWorld({ seed: 42 });   // 内部 makeRng(42)
 *   rngNext(world.rng);                        // 取下一个 [0,1)
 *
 * 本作说明：波次防守的出怪与结算全部确定（同种子 + 同意图流必然复现同一局），
 * 规则层**不用** rng；它保留只为满足内核契约（世界可序列化、含随机状态），
 * 将来加"随机事件"类玩法时直接可用。
 *
 * 副作用：调用会推进 rng.state；这是内核里唯一被允许的原地修改。
 */

/** 可序列化的随机数状态。 */
export interface Rng {
    state: number;
}

/**
 * 由种子创建随机数状态。种子为 0 时替换成常量，避免"种子 0 退化"。
 */
export function makeRng(seed: number): Rng {
    return { state: (seed >>> 0) || 0x9e3779b9 };
}

/**
 * 取下一个 [0, 1) 浮点数（mulberry32）。
 * 常量与移位都是算法的一部分，不要改。
 */
export function rngNext(rng: Rng): number {
    rng.state = (rng.state + 0x6d2b79f5) >>> 0;
    let t = rng.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** 取 [min, max) 区间内的浮点数。 */
export function rngRange(rng: Rng, min: number, max: number): number {
    return min + rngNext(rng) * (max - min);
}
