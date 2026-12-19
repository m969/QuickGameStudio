/**
 * kernel · 数值表
 *
 * 定位：玩法里所有可调数字的唯一落点。改手感、改平衡只动本文件，不碰逻辑。
 * 禁令（TEMPLATE-SPEC §3）：本层不引 three / DOM / Math.random / Date。
 */

/** 内核推进频率（Hz）。client 与 server 都必须按这个频率喂 step。 */
export const TICK_HZ = 30;

/** 单个内核步的秒数，等于 1 / TICK_HZ。 */
export const DT = 1 / TICK_HZ;

/** 单帧时间上限（秒）。切标签页回来时 dt 会非常大，调用方需按它钳住。 */
export const MAX_FRAME_DT = 0.05;

/** 每局时长（秒），超时按击败数决胜。 */
export const ROUND_SECONDS = 150;

/** 击败数达到该值直接结束对局。 */
export const KILLS_TO_WIN = 10;

/** 圆形场地半径（世界单位），玩家、子弹都受这个边界约束。 */
export const ARENA_RADIUS = 28;

/** 单房间最多玩家数。 */
export const MAX_PLAYERS = 8;

/** 同屏子弹上限（对象池容量与表现层对齐）。 */
export const MAX_BULLETS = 96;

/** 昵称最大长度（字符）。 */
export const MAX_NAME_LENGTH = 12;

/** 房间码：3~12 位大写字母或数字。 */
export const ROOM_CODE_PATTERN = /^[A-Z0-9]{3,12}$/;

/** 玩家会话 id：4~32 位字母数字下划线连字符。 */
export const PLAYER_ID_PATTERN = /^[a-z0-9_-]{4,32}$/i;

/** 俯仰角限制（弧度）：正数抬头，负数低头。 */
export const PITCH_MIN = -0.85;
export const PITCH_MAX = 0.55;

/** 原生三人称角色参数。 */
export const PLAYER = {
    /** 正常移动速度（世界单位/秒）。 */
    speed: 8.4,
    /** 开镜时的移动速度倍率。 */
    adsSpeedScale: 0.58,
    /** 碰撞半径。 */
    radius: 0.62,
    /** 身高体积（命中判定上沿）。 */
    height: 1.9,
    /** 满血值。 */
    maxHp: 100,
    /** 阵亡后重生等待（秒）。 */
    respawnSeconds: 3,
    /** 重生保护（秒），期间不掉血。 */
    spawnGuard: 2.0,
    /** 出生点数量与环半径。 */
    spawnCount: 8,
    spawnRadius: 21,
    /** 可用配色数量（与渲染层色板对齐）。 */
    colorCount: 8,
};

/** 冲刺（翻滚）参数。 */
export const DASH = {
    /** 冲刺速度（世界单位/秒）。 */
    speed: 22,
    /** 冲刺持续（秒）。 */
    duration: 0.16,
    /** 冷却（秒）。 */
    cooldown: 1.6,
};

/** 能量弹参数。 */
export const BOLT = {
    /** 飞行速度（世界单位/秒）。 */
    speed: 36,
    /** 最大存活（秒）。 */
    life: 1.1,
    /** 弹体碰撞半径。 */
    radius: 0.26,
    /** 单发伤害。 */
    damage: 20,
    /** 射击间隔（秒）。 */
    fireCooldown: 0.22,
    /** 枪口高度（世界单位）。 */
    muzzleHeight: 1.22,
    /** 枪口相对角色中心向屏幕右侧偏移。 */
    muzzleSide: 0.55,
    /** 枪口沿视线方向前移（不越过近身敌人，保证贴脸也能命中）。 */
    muzzleForward: 0.9,
    /** 命中体积的下沿 / 上沿。 */
    hitMinY: 0.2,
    hitMaxY: 1.85,
    /** 弹体上限（与 MAX_BULLETS 对齐）。 */
    maxCount: MAX_BULLETS,
};

/** 掩体的形状类型：中心能量塔 / 低箱 / 立柱。 */
export type ObstacleKind = "pylon" | "crate" | "pillar";

/** 掩体定义：内核用圆柱碰撞（半径 r、高度 h），渲染层按 kind 出模型。 */
export interface ObstacleDef {
    id: string;
    x: number;
    z: number;
    r: number;
    h: number;
    kind: ObstacleKind;
}

/**
 * 场地掩体表：中心能量塔 + 中圈 8 个掩体（箱 / 柱交替）。
 * 位置对称，八个出生点在更外一圈，双方到掩体的距离一致。
 */
export const OBSTACLES: ObstacleDef[] = (() => {
    const list: ObstacleDef[] = [{ id: "pylon", x: 0, z: 0, r: 2.0, h: 3.2, kind: "pylon" }];
    const ring = 13;
    for (let i = 0; i < 8; i += 1) {
        const angle = Math.PI / 8 + (i * Math.PI) / 4;
        const crate = i % 2 === 0;
        list.push({
            id: `cover-${i}`,
            x: Math.cos(angle) * ring,
            z: Math.sin(angle) * ring,
            r: crate ? 1.45 : 1.1,
            h: crate ? 1.65 : 2.5,
            kind: crate ? "crate" : "pillar",
        });
    }
    return list;
})();

/** 出生点表：外圈 8 个等分方向，避开中圈掩体。 */
export const SPAWN_POINTS: Array<{ x: number; z: number }> = Array.from({ length: PLAYER.spawnCount }, (_, i) => {
    const angle = (i * Math.PI * 2) / PLAYER.spawnCount;
    return { x: Math.cos(angle) * PLAYER.spawnRadius, z: Math.sin(angle) * PLAYER.spawnRadius };
});

/** 本地演练模式（npm run dev）的机器人数量与昵称。 */
export const BOT_COUNT = 3;
export const BOT_NAMES = ["赤焰", "碧波", "紫电"];

/** 玩家配色索引数量：给服务器分配配色用。 */
export const COLOR_COUNT = PLAYER.colorCount;
