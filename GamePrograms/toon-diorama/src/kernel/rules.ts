/**
 * kernel · 规则推进
 *
 * 定位：五层架构里唯一"世界会变化"的地方。四个入口分工：
 *   applyIntent  外部意图写入世界（唯一的写入口）
 *   step         按固定步长推进一帧规则
 *   drainEvents  取走本帧产出的一次性事件
 *   snapshot     给表现层/网络的浅视图
 *   hashState    逐 tick 摘要，用于复现对拍
 *
 * 禁令（TEMPLATE-SPEC §3）：不引 three / DOM / Math.random / Date / async。
 * 时间只能由调用方通过 step(world, dt) 传入。
 */
import { PICKUP, PICKUP_SLACK, PLAYER } from "./config.ts";
import { clampPlayer, resetWorld, spawnPickup, type GameEvent, type Phase, type PlayerState, type PickupState, type Vec2, type World } from "./world.ts";

/** 外部意图。必须是可 JSON 序列化的普通对象，且带 type 字段。 */
export type Intent =
    | { type: "steer"; x: number; z: number }
    | { type: "aim"; x: number; z: number }
    | { type: "aimClear" }
    | { type: "restart" };

/** 交给表现层/网络的浅视图：只含每帧会变的字段，静态配置不重复携带。 */
export interface Snapshot {
    time: number;
    timeLeft: number;
    score: number;
    phase: Phase;
    player: PlayerState;
    pickup: PickupState;
}

/**
 * 应用一条意图。
 * 这是**唯一**允许从外部改世界的入口：client / server 都不能直接改 world 字段。
 */
export function applyIntent(world: World, intent: Intent): void {
    switch (intent.type) {
        case "steer":
            // 方向向量由输入层归一化；这里仍做一次长度裁剪，防止外部传入超长向量。
            world.input.steerX = clampUnit(intent.x);
            world.input.steerZ = clampUnit(intent.z);
            return;
        case "aim":
            world.input.aim = { x: intent.x, z: intent.z };
            return;
        case "aimClear":
            world.input.aim = null;
            return;
        case "restart":
            resetWorld(world);
            world.events.push({ type: "restart" });
            return;
    }
}

/**
 * 推进一个固定步长。
 * 顺序固定：计时 → 移动 → 倒计时 → 收集判定。改顺序会影响判定边界，谨慎。
 */
export function step(world: World, dt: number): void {
    if (world.phase !== "playing") return;

    world.ticks += 1;
    world.time += dt;

    movePlayer(world, dt);

    world.timeLeft = Math.max(0, world.timeLeft - dt);
    if (world.timeLeft === 0) {
        world.phase = "over";
        world.events.push({ type: "end", score: world.score });
        return;
    }

    // 只在水平面比距离：目标飘在空中，按三维距离判定会出现"看着碰到吃不到"。
    const dx = world.pickup.x - world.player.x;
    const dz = world.pickup.z - world.player.z;
    if (Math.hypot(dx, dz) < PLAYER.size / 2 + PICKUP.radius + PICKUP_SLACK) {
        world.score += 1;
        world.events.push({ type: "pickup", x: world.pickup.x, z: world.pickup.z });
        spawnPickup(world);
    }
}

/** 取走本帧事件并清空；调用方（client 做特效 / server 广播）负责转发。 */
export function drainEvents(world: World): GameEvent[] {
    if (world.events.length === 0) return [];
    const events = world.events;
    world.events = [];
    return events;
}

/** 浅视图：拷贝可变的子对象，避免调用方持有 world 内部引用。 */
export function snapshot(world: World): Snapshot {
    return {
        time: world.time,
        timeLeft: world.timeLeft,
        score: world.score,
        phase: world.phase,
        player: { ...world.player },
        pickup: { ...world.pickup },
    };
}

/**
 * 状态摘要（FNV-1a 32 位）。
 * 刻意排除 events：事件是一次性的，JSON 往返前后的消费时机不同，纳入会让摘要不稳定。
 * 同一份 world 经 JSON.parse(JSON.stringify(...)) 后必须得到相同摘要。
 */
export function hashState(world: World): string {
    const text = JSON.stringify({
        seed: world.seed,
        rng: world.rng.state,
        time: Math.round(world.time * 1e6),
        timeLeft: Math.round(world.timeLeft * 1e6),
        score: world.score,
        phase: world.phase,
        player: world.player,
        pickup: world.pickup,
        ticks: world.ticks,
    });

    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * 按输入移动主角。
 * 指针目标（aim）优先于方向键；两种输入都不做惯性，"立即响应"比"有手感"更适合小游戏。
 */
function movePlayer(world: World, dt: number): void {
    const { input, player } = world;

    if (input.aim) {
        const dx = input.aim.x - player.x;
        const dz = input.aim.z - player.z;
        const distance = Math.hypot(dx, dz);
        // 离目标太近就不动，否则会在目标点附近来回抖。
        if (distance < 0.05) return;

        // 单帧位移不超过剩余距离，避免越过目标点后折返。
        const length = Math.min(PLAYER.speed * dt, distance);
        const ux = dx / distance;
        const uz = dz / distance;
        player.x += ux * length;
        player.z += uz * length;
        player.heading = Math.atan2(ux, uz);
        clampPlayer(world);
        return;
    }

    const dx = input.steerX;
    const dz = input.steerZ;
    const length = Math.hypot(dx, dz);
    if (length === 0) return;

    const ux = dx / length;
    const uz = dz / length;
    player.x += ux * PLAYER.speed * dt;
    player.z += uz * PLAYER.speed * dt;
    player.heading = Math.atan2(ux, uz);
    clampPlayer(world);
}

/** 把输入分量裁到 [-1, 1]，容忍外部传入的轻微越界。 */
function clampUnit(value: number): number {
    if (value > 1) return 1;
    if (value < -1) return -1;
    return value;
}

/** 指针目标点的构造 helper（client 从屏幕拾取到世界点后调用）。 */
export function aimAt(world: World, point: Vec2): void {
    applyIntent(world, { type: "aim", x: point.x, z: point.z });
}
