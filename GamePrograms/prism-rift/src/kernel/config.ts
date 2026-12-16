/**
 * kernel · 数值表
 *
 * 定位：玩法里所有可调数字的唯一落点。改手感、改难度只动本文件，不碰逻辑。
 * 禁令（TEMPLATE-SPEC §3）：本层不引 three / DOM / Math.random / Date。
 */

/** 内核推进频率（Hz）。client 与 server 都必须按这个频率喂 step。 */
export const TICK_HZ = 30;

/** 单个内核步的秒数，等于 1 / TICK_HZ。 */
export const DT = 1 / TICK_HZ;

/** 单帧时间上限（秒）。切标签页回来时 dt 会非常大，调用方需按它钳住。 */
export const MAX_FRAME_DT = 0.05;

/** 每局时长（秒）。 */
export const ROUND_SECONDS = 60;

/** 圆形场地半径（世界单位），玩家与目标都不出这个圈。 */
export const ARENA_RADIUS = 10;

/** 主角（立方体）：速度与边长。边长同时决定"踩到"的判定半径。 */
export const PLAYER = { speed: 7, size: 1 };

/**
 * 目标（发光球）：半径与生成环带。
 * 环带以玩家为中心，保证竖屏窄视野下目标也总在画面内（区间下限 > 相机可视半径的一半）。
 */
export const PICKUP = { radius: 0.55, minRadius: 4, maxRadius: 8 };

/** 收集判定余量：让"看起来碰到了"就能吃到。 */
export const PICKUP_SLACK = 0.15;

/** 一次收集事件产生的火花数量（表现层按此申请对象池，池容量 = 数量 × 4）。 */
export const SPARKS_PER_PICKUP = 8;
