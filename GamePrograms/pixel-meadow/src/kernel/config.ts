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
export const ROUND_SECONDS = 120;

/** 先达到多少次击败立即结束（时间到时按击败高、阵亡少判胜）。 */
export const KILLS_TO_WIN = 8;

/** 单个房间 / 本地世界最多容纳的修士数。 */
export const MAX_PLAYERS = 6;

/** 圆形场地半径（世界单位），玩家、弹体与灵草都不出这个圈。 */
export const ARENA_RADIUS = 12;

/** 地面平面上的二维点。 */
export interface Point2 {
    x: number;
    z: number;
}

/** 8 个固定出生点：均匀分布在半径 10.4 的圆环上。 */
export const SPAWN_POINTS: readonly Point2[] = Array.from({ length: 8 }, (_, index) => {
    const angle = (Math.PI / 4) * index + Math.PI / 8;
    return { x: Math.cos(angle) * 10.4, z: Math.sin(angle) * 10.4 };
});

/** 石墩掩体：碰撞阻挡玩家、弹体与火球；不参与视线计算（首版无视野遮挡）。 */
export interface ObstacleDef {
    x: number;
    z: number;
    radius: number;
}

export const OBSTACLES: readonly ObstacleDef[] = [
    { x: 0, z: -4.8, radius: 1.15 },
    { x: -4.2, z: 2.4, radius: 1.15 },
    { x: 4.2, z: 2.4, radius: 1.15 },
];

/** 灵草候选生长点：6 处均匀分布在半径 7.5 的圆环上，避开石墩与出生点。 */
export const GRASS = {
    max: 3,
    spawnEvery: 6,
    firstDelay: 1.5,
    heal: 12,
    energyGain: 25,
    pickupRadius: 0.75,
    spots: [
        { x: 7.5, z: 0 },
        { x: 3.75, z: 6.5 },
        { x: -3.75, z: 6.5 },
        { x: -7.5, z: 0 },
        { x: -3.75, z: -6.5 },
        { x: 3.75, z: -6.5 },
    ] as readonly Point2[],
} as const;

/** 主角属性：移动速度、表现尺寸（世界单位）、碰撞半径、生命与复活参数。 */
export const PLAYER = {
    speed: 7,
    /** 像素精灵在表现层的基准尺寸（世界单位）。 */
    size: 1,
    /** 角色碰撞圆半径：移动碰撞、弹体命中与玩家分离共用。 */
    radius: 0.45,
    maxHp: 100,
    /** 阵亡后等待自动复活的秒数。 */
    respawnSeconds: 2,
    /** 重生后的护体时间（期间不受伤、不可被击退），秒。 */
    spawnGuard: 1,
};

/** 通用普攻「灵矢」：沿瞄准方向直线飞行，命中第一个敌人。 */
export const PRIMARY = {
    cooldown: 0.28,
    damage: 8,
    speed: 16,
    life: 1.4,
    radius: 0.28,
};

/** 通用位移「草上飞」：沿移动 / 瞄准方向短距离冲刺，不穿过石墩与场地边界。 */
export const DASH = {
    distance: 3.0,
    duration: 0.14,
    cooldown: 1.6,
};

/** 灵能槽：拾取灵草充能，满槽可释放通用奥义「灵脉爆发」。 */
export const ENERGY = {
    max: 100,
    perGrass: 25,
};

/** 通用奥义「灵脉爆发」：以自身为中心的范围伤害与击退，不消耗冷却、只消耗满槽灵能。 */
export const ULTIMATE = {
    radius: 3.2,
    damage: 30,
    knockback: 2.5,
};

/** 五行 / 四灵根标识：首版开放火、冰、木、雷四系，各自只有一个主动术法。 */
export type RootId = "fire" | "ice" | "wood" | "thunder";

/** 可选灵根顺序（也是 UI 卡片的显示顺序）。 */
export const ROOT_IDS: readonly RootId[] = ["fire", "ice", "wood", "thunder"];

/** 默认灵根（未指定或非法时回退）。 */
export const DEFAULT_ROOT_ID: RootId = "fire";

/** 校验外部输入里的灵根标识。 */
export function isRootId(value: unknown): value is RootId {
    return value === "fire" || value === "ice" || value === "wood" || value === "thunder";
}

/** 灵根的展示信息：名称、术法名、短描述与配色（只读静态配置）。 */
export interface RootDef {
    id: RootId;
    /** 单字五行徽记，用于 HUD / 卡片（火 / 冰 / 木 / 雷）。 */
    element: string;
    name: string;
    skillName: string;
    description: string;
    /** 主色：术法、卡片边框与提示色。 */
    color: string;
    /** 高亮辅助色：弹体核心、火花内层。 */
    accent: string;
}

export const ROOTS: Record<RootId, RootDef> = {
    fire: {
        id: "fire",
        element: "火",
        name: "离火灵根",
        skillName: "炎符",
        description: "火球命中爆炸，附加持续灼烧",
        color: "#ff8a3d",
        accent: "#ffd166",
    },
    ice: {
        id: "ice",
        element: "冰",
        name: "玄水灵根",
        skillName: "霜雾",
        description: "寒雾范围伤害并减速",
        color: "#6fd6ff",
        accent: "#c9f4ff",
    },
    wood: {
        id: "wood",
        element: "木",
        name: "青木灵根",
        skillName: "缠藤",
        description: "藤蔓定身并持续减速",
        color: "#7ec850",
        accent: "#d8ff9e",
    },
    thunder: {
        id: "thunder",
        element: "雷",
        name: "引雷灵根",
        skillName: "落雷",
        description: "短暂预警后范围落雷",
        color: "#c9a7ff",
        accent: "#fff3b0",
    },
};

/** 四灵根主动术法的首版数值表（冷却、射程、范围、伤害与状态时长）。 */
export const ROOT_TUNING = {
    fire: {
        cooldown: 4.5,
        range: 10,
        projectileSpeed: 12,
        projectileRadius: 0.45,
        explosionRadius: 2.0,
        damage: 24,
        burnDuration: 1.5,
        burnInterval: 0.5,
        burnTickDamage: 2,
    },
    ice: {
        cooldown: 5.0,
        range: 8,
        radius: 2.6,
        damage: 10,
        slow: 0.35,
        slowDuration: 2.2,
    },
    wood: {
        cooldown: 5.5,
        range: 8,
        radius: 2.4,
        damage: 6,
        rootDuration: 0.7,
        slow: 0.25,
        slowDuration: 1.5,
    },
    thunder: {
        cooldown: 4.0,
        range: 8,
        radius: 2.2,
        delay: 0.45,
        damage: 28,
    },
} as const;

/** 单局最多同时存在的飞行物、地面区域与灵草数量（也是表现层对象池容量依据）。 */
export const MAX_PROJECTILES = 64;
export const MAX_ZONES = 16;

/** 六套玩家身份配色（与灵根主色区分；用于角色服装、排行榜与击杀提示）。 */
export const PLAYER_COLORS: readonly string[] = [
    "#ff6b6b",
    "#5aa9ff",
    "#7ee081",
    "#ffd166",
    "#c792ea",
    "#4dd0c4",
];

/** 一次拾取灵草申请的火花数量（表现层对象池按固定容量预分配，不随事件增长）。 */
export const SPARKS_PER_PICKUP = 8;
