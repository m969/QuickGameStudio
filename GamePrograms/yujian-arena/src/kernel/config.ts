/**
 * kernel · 数值表与模式配置
 *
 * 定位：玩法里所有可调数字、武器 / 防御法器 / 五行灵器表、双模式（自由混战 / 4v4）场地表的唯一落点。
 *       改手感、改平衡只动本文件，不碰逻辑。
 * 本作是横屏修仙题材第三人称射击：主攻由身侧本命飞剑斩出的「剑气」（可选三种剑气），
 * 辅以「五行灵器」主动 + 被动、「天雷」法术与「御风」位移；阵亡后可重新选择武器、防御法器与五行灵器。
 * 禁令（TEMPLATE-SPEC §3）：本层不引 three / DOM / Math.random / Date。
 */

/** 内核推进频率（Hz）。client 与 server 都必须按这个频率喂 step。 */
export const TICK_HZ = 30;

/** 单个内核步的秒数，等于 1 / TICK_HZ。 */
export const DT = 1 / TICK_HZ;

/** 单帧时间上限（秒）。切标签页回来时 dt 会非常大，调用方需按它钳住。 */
export const MAX_FRAME_DT = 0.05;

/** 自由混战每局时长（秒）与击败上限（兼容旧常量）。 */
export const ROUND_SECONDS = 150;
export const KILLS_TO_WIN = 10;

/** 自由混战圆形仙台半径（世界单位）。 */
export const ARENA_RADIUS = 28;

/** 4v4 竞技场半径（世界单位）。 */
export const TEAM_ARENA_RADIUS = 34;

/** 4v4 队伍胜场击败目标（两队累计击败）。 */
export const TEAM_KILLS_TO_WIN = 24;

/** 单房间 / 单边模式最多玩家数。 */
export const MAX_PLAYERS = 8;

/** 4v4 单队人数上限。 */
export const MAX_TEAM_SIZE = 4;

/** 同屏法宝飞行物上限（剑气 + 兼容保留的符箓飞行物；对象池容量与表现层对齐）。 */
export const MAX_BULLETS = 96;

/** 同屏五行灵器地面区域上限（藤蔓 / 冰面 / 火区 / 剑阵 / 落石预警；渲染实例池与它对齐）。 */
export const MAX_ZONES = 48;

/** 昵称最大长度（字符）。 */
export const MAX_NAME_LENGTH = 12;

/** 房间码：3~12 位大写字母或数字。 */
export const ROOM_CODE_PATTERN = /^[A-Z0-9]{3,12}$/;

/** 玩家会话 id：4~32 位字母数字下划线连字符。 */
export const PLAYER_ID_PATTERN = /^[a-z0-9_-]{4,32}$/i;

/** 俯仰角限制（弧度）：正数抬头，负数低头。 */
export const PITCH_MIN = -0.85;
export const PITCH_MAX = 0.55;

/** 核心修士参数。 */
export const PLAYER = {
    /** 正常移动速度（世界单位/秒）。 */
    speed: 8.4,
    /** 碰撞半径。 */
    radius: 0.62,
    /** 身高体积（命中判定上沿）。 */
    height: 1.9,
    /** 满血值。 */
    maxHp: 100,
    /** 阵亡后重生等待（秒）；期间展示武器 / 防御法器选择界面。 */
    respawnSeconds: 4,
    /** 重生保护（秒），期间不掉血。 */
    spawnGuard: 2.0,
    /** 自由混战出生点数量与环半径。 */
    spawnCount: 8,
    spawnRadius: 21,
    /** 可用配色数量（与渲染层色板对齐）。 */
    colorCount: 8,
};

/** 御风（冲刺）参数。 */
export const DASH = {
    speed: 22,
    duration: 0.16,
    cooldown: 1.6,
};

/** 剑气公共枪口 / 命中体积参数（具体剑气数值在 WEAPONS 表）。 */
export const SWORD = {
    /** 出剑高度（世界单位）。 */
    muzzleHeight: 1.22,
    /** 出剑点相对角色中心向屏幕右侧偏移。 */
    muzzleSide: 0.55,
    /** 出剑点沿视线方向前移（不越过近身敌人，保证贴脸也能命中）。 */
    muzzleForward: 0.9,
    /** 命中体积的下沿 / 上沿。 */
    hitMinY: 0.2,
    hitMaxY: 1.85,
    /** 默认剑气（拂云）参数，兼容旧引用。 */
    speed: 36,
    life: 1.15,
    radius: 0.26,
    damage: 20,
    cooldown: 0.22,
};

/** 可选剑气武器。 */
export type WeaponId = "qingfeng" | "chongyue" | "liuguang";

export interface WeaponDef {
    id: WeaponId;
    name: string;
    subtitle: string;
    description: string;
    damage: number;
    cooldown: number;
    speed: number;
    life: number;
    radius: number;
    /** 每次扳机同时发出的剑气数量。 */
    count: number;
    /** 多发时相邻剑气的水平夹角（弧度）。 */
    spread: number;
    /** 渲染层剑气视觉缩放。 */
    scale: number;
}

/** 三种剑气：均衡连发 / 重击慢速 / 三向散射。 */
export const WEAPONS: Record<WeaponId, WeaponDef> = {
    qingfeng: {
        id: "qingfeng",
        name: "拂云剑气",
        subtitle: "均衡连发",
        description: "单发 20 伤害，0.22s 间隔，速度与范围均衡。",
        damage: 20,
        cooldown: 0.22,
        speed: 36,
        life: 1.15,
        radius: 0.26,
        count: 1,
        spread: 0,
        scale: 0.94,
    },
    chongyue: {
        id: "chongyue",
        name: "镇岳剑气",
        subtitle: "重击慢速",
        description: "单发 46 伤害，0.62s 间隔，斩击波更大、稍慢。",
        damage: 46,
        cooldown: 0.62,
        speed: 30,
        life: 1.5,
        radius: 0.42,
        count: 1,
        spread: 0,
        scale: 1.45,
    },
    liuguang: {
        id: "liuguang",
        name: "流光剑气",
        subtitle: "三向散射",
        description: "每次扇形射出 3 道小剑气，单道 12 伤害，间隔 0.34s。",
        damage: 12,
        cooldown: 0.34,
        speed: 40,
        life: 1.0,
        radius: 0.22,
        count: 3,
        spread: 0.13,
        scale: 0.78,
    },
};

export const WEAPON_IDS: readonly WeaponId[] = ["qingfeng", "chongyue", "liuguang"];
export const DEFAULT_WEAPON_ID: WeaponId = "qingfeng";

export function isWeaponId(value: unknown): value is WeaponId {
    return value === "qingfeng" || value === "chongyue" || value === "liuguang";
}

/** 可选防御法器：阵亡选择界面与武器一起切换，重生时生效。 */
export type ArtifactId = "huyu" | "xuanjia" | "huichun";

export interface ArtifactDef {
    id: ArtifactId;
    name: string;
    subtitle: string;
    description: string;
    /** 每次重生获得的护盾值（优先吸收伤害）。 */
    shield: number;
    /** 受击伤害倍率（<1 即减伤）。 */
    damageScale: number;
    /** 击杀敌人回复的生命值。 */
    killHeal: number;
}

export const ARTIFACTS: Record<ArtifactId, ArtifactDef> = {
    huyu: {
        id: "huyu",
        name: "护体玉符",
        subtitle: "护盾 25",
        description: "每次重生获得 25 点护盾，优先吸收伤害。",
        shield: 25,
        damageScale: 1,
        killHeal: 0,
    },
    xuanjia: {
        id: "xuanjia",
        name: "玄龟甲",
        subtitle: "减伤 25%",
        description: "受到的所有伤害降低 25%。",
        shield: 0,
        damageScale: 0.75,
        killHeal: 0,
    },
    huichun: {
        id: "huichun",
        name: "回春葫芦",
        subtitle: "击杀回血 30",
        description: "每次击败敌人回复 30 点生命（不超过上限）。",
        shield: 0,
        damageScale: 1,
        killHeal: 30,
    },
};

export const ARTIFACT_IDS: readonly ArtifactId[] = ["huyu", "xuanjia", "huichun"];
export const DEFAULT_ARTIFACT_ID: ArtifactId = "huyu";

export function isArtifactId(value: unknown): value is ArtifactId {
    return value === "huyu" || value === "xuanjia" || value === "huichun";
}

/** 五行灵器：占 1 / 右键 槽位，每件提供一个主动技能与一个被动技能。 */
export type SpiritId = "metal" | "wood" | "water" | "fire" | "earth";

export interface SpiritDef {
    id: SpiritId;
    /** 五行汉字（金木水火土），用于 HUD 徽记与卡面。 */
    element: string;
    /** 五行事件 / HUD 配色（十六进制）。 */
    color: number;
    /** 灵器名（太白剑匣 / 青帝灵种 / 玄冥灵珠 / 离火灵符 / 后土灵印）。 */
    name: string;
    activeName: string;
    /** 触屏按钮 / 紧凑 HUD 用的主动简称。 */
    shortActiveName: string;
    passiveName: string;
    subtitle: string;
    activeDesc: string;
    passiveDesc: string;
    /** 选装卡片完整说明（主动 + 被动）。 */
    description: string;
}

/** 五件五行灵器（设定见 docs/FIVE-ELEMENTS.md）。 */
export const SPIRITS: Record<SpiritId, SpiritDef> = {
    metal: {
        id: "metal",
        element: "金",
        color: 0xfff2c4,
        name: "太白剑匣",
        activeName: "庚金剑阵",
        shortActiveName: "剑阵",
        passiveName: "庚金锐意",
        subtitle: "单体点杀 / 剑气增伤",
        activeDesc: "指地成阵，三柄庚金剑影依次刺向阵内最近的敌人；无敌人时短暂驻留，遇敌即发。",
        passiveDesc: "庚金锐意：剑气伤害提高 12%。",
        description: "主动 · 庚金剑阵：指地成阵，三柄庚金剑影依次刺向阵内最近的敌人，无敌人时短暂驻留。被动 · 庚金锐意：剑气伤害提高 12%。",
    },
    wood: {
        id: "wood",
        element: "木",
        color: 0x7be36a,
        name: "青帝灵种",
        activeName: "青木缚",
        shortActiveName: "木缚",
        passiveName: "生生不息",
        subtitle: "控制 / 续航",
        activeDesc: "指地生藤，藤蔓内敌人减速、中心短暂定身；施法者站在藤蔓上缓慢回复生命。",
        passiveDesc: "生生不息：受到的治疗效果提高 25%。",
        description: "主动 · 青木缚：指地生藤，范围内敌人减速，中心短暂定身；施法者站在藤蔓上缓慢回血。被动 · 生生不息：受到的治疗效果提高 25%。",
    },
    water: {
        id: "water",
        element: "水",
        color: 0x7fd8ff,
        name: "玄冥灵珠",
        activeName: "玄水寒潮",
        shortActiveName: "寒潮",
        passiveName: "寒髓",
        subtitle: "区域封锁 / 机动",
        activeDesc: "指地涌泉，寒潮内敌人减速并留下冰面；可熄灭离火符火区并清除灼烧。",
        passiveDesc: "寒髓：受到的减速效果降低 30%，移动速度提高 4%；不受自身寒潮影响。",
        description: "主动 · 玄水寒潮：指地涌泉，范围内敌人持续减速并留下冰面；熄灭离火符火区并清除灼烧。被动 · 寒髓：减速抗性 30%，移速提高 4%，不受自身寒潮影响。",
    },
    fire: {
        id: "fire",
        element: "火",
        color: 0xff8a3d,
        name: "离火灵符",
        activeName: "离火符",
        shortActiveName: "离火符",
        passiveName: "焚心",
        subtitle: "范围爆发 / 灼烧",
        activeDesc: "指地落符，落点爆开造成范围伤害并附加灼烧；落在青木缚藤蔓上会点燃藤蔓、扩大燃烧范围。",
        passiveDesc: "焚心：对处于灼烧状态的敌人造成的伤害提高 10%。",
        description: "主动 · 离火符：指地落符，范围爆开并附加灼烧；落在青木缚藤蔓上会点燃藤蔓、扩大燃烧范围。被动 · 焚心：对灼烧目标伤害提高 10%。",
    },
    earth: {
        id: "earth",
        element: "土",
        color: 0xffc45e,
        name: "后土灵印",
        activeName: "戊土落石",
        shortActiveName: "落石",
        passiveName: "厚土",
        subtitle: "范围控制 / 击倒",
        activeDesc: "指地落岩，短暂延迟后落石砸击范围，造成伤害、击退并短暂击倒；砸碎冰面，不生成掩体。",
        passiveDesc: "厚土：受到的所有伤害降低 6%。",
        description: "主动 · 戊土落石：指地落岩，短暂延迟后落石造成范围伤害、击退并击倒；砸碎冰面，不生成掩体。被动 · 厚土：受到的所有伤害降低 6%。",
    },
};

export const SPIRIT_IDS: readonly SpiritId[] = ["metal", "wood", "water", "fire", "earth"];
export const DEFAULT_SPIRIT_ID: SpiritId = "metal";

export function isSpiritId(value: unknown): value is SpiritId {
    return value === "metal" || value === "wood" || value === "water" || value === "fire" || value === "earth";
}

/** 机器人灵器冷却倍率（本地演练用；不改变真人冷却）。 */
export const BOT_SPIRIT_COOLDOWN_SCALE = 1.75;

/** 五行灵器数值表（首版平衡试调；改手感 / 冷却只动这里）。 */
export const SPIRIT_TUNING = {
    metal: {
        cooldown: 5.0,
        /** 准星指向天空时沿水平朝向落点的距离。 */
        fallbackRange: 22,
        /** 剑阵搜索半径与驻留时间。 */
        searchRadius: 6.0,
        swords: 3,
        strikeInterval: 0.38,
        holdSeconds: 3.2,
        damage: 16,
        /** 被动：剑气伤害提高比例。 */
        swordQiBonus: 0.12,
    },
    wood: {
        cooldown: 6.0,
        fallbackRange: 24,
        radius: 3.7,
        rootRadius: 1.8,
        duration: 4.5,
        /** 范围内敌人移动速度降低比例。 */
        slow: 0.35,
        /** 中心定身时长与同一目标再次触发定身的锁定时间。 */
        rootSeconds: 0.85,
        rootLockout: 2.4,
        /** 施法者站在藤蔓上的周期回血。 */
        regenEvery: 0.5,
        regenHeal: 3,
        /** 被动：受到的治疗提高比例。 */
        healBonus: 0.25,
    },
    water: {
        cooldown: 5.5,
        fallbackRange: 24,
        radius: 4.6,
        duration: 4.5,
        /** 范围内敌人移动速度降低比例。 */
        slow: 0.4,
        /** 被动：减速抗性、移动速度加成；不受自身寒潮影响。 */
        slowResist: 0.3,
        moveBonus: 0.04,
    },
    fire: {
        cooldown: 2.6,
        fallbackRange: 26,
        radius: 4.2,
        damage: 30,
        /** 灼烧：持续时间、跳伤间隔、每跳伤害。 */
        burnDuration: 2.4,
        burnInterval: 0.6,
        burnTickDamage: 5,
        /** 普通离火符火区持续时间。 */
        zoneLife: 1.8,
        /** 木生火：点燃藤蔓后的火区持续时间与半径外扩。 */
        vineFireLife: 3.0,
        vineFireRadiusBonus: 0.8,
        /** 火克金：被灼烧后的庚金剑阵后续伤害系数。 */
        metalDamageScale: 0.65,
        /** 被动：对灼烧目标伤害提高比例。 */
        burnBonus: 0.1,
    },
    earth: {
        cooldown: 5.0,
        fallbackRange: 22,
        radius: 4.0,
        /** 落石延迟（秒）。 */
        delay: 0.85,
        damage: 34,
        knockback: 2.2,
        /** 命中后的短暂击倒（无法移动 / 御风）时长。 */
        knockdown: 0.75,
        /** 木克土：藤蔓缓冲后的落石伤害系数。 */
        vineCushion: 0.6,
        /** 被动：受到的所有伤害降低比例。 */
        damageReduction: 0.06,
    },
} as const;

/** 准星射线与场景求交的公共参数（五行灵器 / 天雷共用）。 */
export const AIM = {
    /** 射线求交最大距离（世界单位），覆盖整座仙台。 */
    maxRange: 90,
    /** 落点夹进场地时保留的边缘距离。 */
    clampMargin: 1.5,
};

/** 天雷诀参数：按 Q / 2 键，在准星射线与地面 / 掩体的交点处落雷，范围伤害，冷却 8 秒；不参与五行生克。 */
export const THUNDER = {
    cooldown: 8,
    radius: 4.5,
    damage: 45,
    /** 准星指向天空（射线未命中地面 / 掩体）时，沿水平朝向落点的距离。 */
    fallbackRange: 14,
};

/** 游戏模式：自由混战 / 4v4 四象对阵。 */
export type GameModeId = "ffa" | "team4v4";
export type TeamId = "A" | "B";

export interface GameModeConfig {
    id: GameModeId;
    title: string;
    arenaRadius: number;
    maxPlayers: number;
    maxTeamSize: number;
    killsToWin: number;
    roundSeconds: number;
    teamMode: boolean;
}

export const MODE_CONFIGS: Record<GameModeId, GameModeConfig> = {
    ffa: {
        id: "ffa",
        title: "自由混战",
        arenaRadius: ARENA_RADIUS,
        maxPlayers: MAX_PLAYERS,
        maxTeamSize: 0,
        killsToWin: KILLS_TO_WIN,
        roundSeconds: ROUND_SECONDS,
        teamMode: false,
    },
    team4v4: {
        id: "team4v4",
        title: "4v4 四象对阵",
        arenaRadius: TEAM_ARENA_RADIUS,
        maxPlayers: MAX_PLAYERS,
        maxTeamSize: MAX_TEAM_SIZE,
        killsToWin: TEAM_KILLS_TO_WIN,
        roundSeconds: ROUND_SECONDS,
        teamMode: true,
    },
};

export const MODE_IDS: readonly GameModeId[] = ["ffa", "team4v4"];

/** 把外部传入的模式值收敛成受支持的 GameModeId（非法回退自由混战）。 */
export function normalizeGameMode(value: unknown): GameModeId {
    return value === "team4v4" ? "team4v4" : "ffa";
}

/** 按模式取场地半径。 */
export function arenaRadiusFor(mode: GameModeId): number {
    return MODE_CONFIGS[mode].arenaRadius;
}

/** 4v4 队伍配色索引分组（A 冷色：青 / 蓝 / 竹 / 紫；B 暖色：橙 / 金 / 桃 / 朱）。 */
export const TEAM_COLOR_INDICES: Record<TeamId, readonly number[]> = {
    A: [0, 7, 3, 2],
    B: [1, 4, 5, 6],
};

/** 掩体的形状类型：镇灵塔 / 石灯 / 石碑。 */
export type ObstacleKind = "pagoda" | "lantern" | "stele";

/**
 * 掩体运动方式（确定性周期运动，只依赖世界时间）：
 *   orbit  绕中心点匀速圆周巡游：center + radius*(cos(phase+omega*t), sin(phase+omega*t))
 *   slide  沿线段往返滑动：s = 0.5 + 0.5*sin(phase+omega*t)，在 a→b 间插值
 */
export type ObstacleMotion =
    | { type: "orbit"; cx: number; cz: number; radius: number; omega: number; phase: number }
    | { type: "slide"; ax: number; az: number; bx: number; bz: number; omega: number; phase: number };

/** 掩体定义：内核用圆柱碰撞（半径 r、高度 h），渲染层按 kind 出模型；motion 存在时位置随世界时间移动。 */
export interface ObstacleDef {
    id: string;
    x: number;
    z: number;
    r: number;
    h: number;
    kind: ObstacleKind;
    /** 运动参数；缺省 = 静止掩体。注意 x/z 只是 t=0 的初始位置，判定一律走 obstaclePose。 */
    motion?: ObstacleMotion;
}

/** 计算掩体在给定世界时间的位置（纯函数，内核 / 表现层 / 服务端共用同一公式）。 */
export function obstaclePose(obstacle: ObstacleDef, time: number): { x: number; z: number } {
    const motion = obstacle.motion;
    if (!motion) return { x: obstacle.x, z: obstacle.z };
    if (motion.type === "orbit") {
        const angle = motion.phase + motion.omega * time;
        return {
            x: motion.cx + Math.cos(angle) * motion.radius,
            z: motion.cz + Math.sin(angle) * motion.radius,
        };
    }
    const s = 0.5 + 0.5 * Math.sin(motion.phase + motion.omega * time);
    return {
        x: motion.ax + (motion.bx - motion.ax) * s,
        z: motion.az + (motion.bz - motion.az) * s,
    };
}

/**
 * 自由混战仙台（半径 28，障碍物加大尺寸）：
 *   - 中心一座静止镇灵塔（r=2.5 / h=5.8）
 *   - 中圈 8 个静止掩体（4 石灯 r=1.55 / h=3.3 + 4 石碑 r=1.35 / h=3.3，基准半径 13）
 *   - 4 个移动掩体：2 盏巡游石灯围绕半径 17.2 对向巡游；2 座滑动石碑沿 X 轴 ±8 ~ ±12.5 对称往返
 */
export const OBSTACLES: ObstacleDef[] = (() => {
    const list: ObstacleDef[] = [{ id: "pagoda", x: 0, z: 0, r: 2.5, h: 5.8, kind: "pagoda" }];
    const ring = 13;
    for (let i = 0; i < 8; i += 1) {
        const angle = Math.PI / 8 + (i * Math.PI) / 4;
        const lantern = i % 2 === 0;
        list.push({
            id: `cover-${i}`,
            x: Math.cos(angle) * ring,
            z: Math.sin(angle) * ring,
            r: lantern ? 1.55 : 1.35,
            h: 3.3,
            kind: lantern ? "lantern" : "stele",
        });
    }
    const orbitRadius = 17.2;
    list.push(
        {
            id: "mover-lantern-a",
            x: orbitRadius,
            z: 0,
            r: 1.55,
            h: 3.3,
            kind: "lantern",
            motion: { type: "orbit", cx: 0, cz: 0, radius: orbitRadius, omega: 0.32, phase: 0 },
        },
        {
            id: "mover-lantern-b",
            x: -orbitRadius,
            z: 0,
            r: 1.55,
            h: 3.3,
            kind: "lantern",
            motion: { type: "orbit", cx: 0, cz: 0, radius: orbitRadius, omega: 0.32, phase: Math.PI },
        },
        {
            id: "mover-stele-a",
            x: 0,
            z: 0,
            r: 1.35,
            h: 3.3,
            kind: "stele",
            motion: { type: "slide", ax: -8, az: 0, bx: -12.5, bz: 0, omega: 0.9, phase: 0 },
        },
        {
            id: "mover-stele-b",
            x: 10.25,
            z: 0,
            r: 1.35,
            h: 3.3,
            kind: "stele",
            motion: { type: "slide", ax: 8, az: 0, bx: 12.5, bz: 0, omega: 0.9, phase: 0 },
        }
    );
    // 让两个滑动石碑的 x/z 初始字段与实际 t=0 位姿一致（obstaclePose 为准，这里仅方便调试）
    for (const item of list) {
        if (item.motion) {
            const pose = obstaclePose(item, 0);
            item.x = pose.x;
            item.z = pose.z;
        }
    }
    return list;
})();

/**
 * 4v4 四象对阵场景（半径 34，沿 X / Z 轴镜像对称）：
 *   - 双子镇灵塔分列中线两翼（±7, 0，r=2.1 / h=5.8）
 *   - 4 座石碑守侧翼（±17, ±10，r=1.35 / h=3.3）
 *   - 4 座石灯守前后场（±10, ±16，r=1.55 / h=3.3）
 *   - 2 盏巡游石灯沿半径 23.2 圆环对向巡游（omega=0.28）
 *   - 2 座滑动石碑在 z=±12 两条横线对称往返（omega=0.55）
 */
export const TEAM_OBSTACLES: ObstacleDef[] = (() => {
    const list: ObstacleDef[] = [
        { id: "team-pagoda-a", x: -7, z: 0, r: 2.1, h: 5.8, kind: "pagoda" },
        { id: "team-pagoda-b", x: 7, z: 0, r: 2.1, h: 5.8, kind: "pagoda" },
        { id: "team-stele-a1", x: -17, z: -10, r: 1.35, h: 3.3, kind: "stele" },
        { id: "team-stele-a2", x: -17, z: 10, r: 1.35, h: 3.3, kind: "stele" },
        { id: "team-stele-b1", x: 17, z: -10, r: 1.35, h: 3.3, kind: "stele" },
        { id: "team-stele-b2", x: 17, z: 10, r: 1.35, h: 3.3, kind: "stele" },
        { id: "team-lantern-a1", x: -10, z: -16, r: 1.55, h: 3.3, kind: "lantern" },
        { id: "team-lantern-a2", x: 10, z: -16, r: 1.55, h: 3.3, kind: "lantern" },
        { id: "team-lantern-b1", x: -10, z: 16, r: 1.55, h: 3.3, kind: "lantern" },
        { id: "team-lantern-b2", x: 10, z: 16, r: 1.55, h: 3.3, kind: "lantern" },
        {
            id: "team-orbit-lantern-a",
            x: 23.2,
            z: 0,
            r: 1.55,
            h: 3.3,
            kind: "lantern",
            motion: { type: "orbit", cx: 0, cz: 0, radius: 23.2, omega: 0.28, phase: 0 },
        },
        {
            id: "team-orbit-lantern-b",
            x: -23.2,
            z: 0,
            r: 1.55,
            h: 3.3,
            kind: "lantern",
            motion: { type: "orbit", cx: 0, cz: 0, radius: 23.2, omega: 0.28, phase: Math.PI },
        },
        {
            id: "team-slide-stele-a",
            x: 0,
            z: 12,
            r: 1.35,
            h: 3.3,
            kind: "stele",
            motion: { type: "slide", ax: -10, az: 12, bx: 10, bz: 12, omega: 0.55, phase: 0 },
        },
        {
            id: "team-slide-stele-b",
            x: 0,
            z: -12,
            r: 1.35,
            h: 3.3,
            kind: "stele",
            motion: { type: "slide", ax: 10, az: -12, bx: -10, bz: -12, omega: 0.55, phase: 0 },
        },
    ];
    for (const item of list) {
        if (item.motion) {
            const pose = obstaclePose(item, 0);
            item.x = pose.x;
            item.z = pose.z;
        }
    }
    return list;
})();

/** 按模式取当前掩体表。 */
export function obstaclesFor(mode: GameModeId): ObstacleDef[] {
    return mode === "team4v4" ? TEAM_OBSTACLES : OBSTACLES;
}

/** 自由混战出生点表：外圈 8 个等分方向，避开中圈掩体。 */
export const SPAWN_POINTS: Array<{ x: number; z: number }> = Array.from({ length: PLAYER.spawnCount }, (_, i) => {
    const angle = (i * Math.PI * 2) / PLAYER.spawnCount;
    return { x: Math.cos(angle) * PLAYER.spawnRadius, z: Math.sin(angle) * PLAYER.spawnRadius };
});

/** 4v4 双方各 4 个出生点：A 队在下半场（z<0），B 队在上半场（z>0），180° 中心对称。 */
export const TEAM_SPAWN_POINTS: Record<TeamId, Array<{ x: number; z: number }>> = {
    A: [
        { x: -12, z: -24 },
        { x: -4, z: -26 },
        { x: 4, z: -26 },
        { x: 12, z: -24 },
    ],
    B: [
        { x: 12, z: 24 },
        { x: 4, z: 26 },
        { x: -4, z: 26 },
        { x: -12, z: 24 },
    ],
};

/** 按模式 / 队伍取出生点列表；自由混战忽略队伍。 */
export function spawnPointsFor(mode: GameModeId, team: TeamId | null = null): Array<{ x: number; z: number }> {
    if (mode === "team4v4") return TEAM_SPAWN_POINTS[team === "B" ? "B" : "A"];
    return SPAWN_POINTS;
}

/** 本地演练机器人数量与昵称（自由混战 3 名；4v4 用 7 名凑满 4v4）。 */
export const BOT_COUNT = 3;
export const TEAM_BOT_COUNT = 7;
export const BOT_NAMES = ["剑痴", "符师", "雷修", "青岚", "玄羽", "白露", "墨渊"];

/** 玩家配色索引数量：给服务器分配配色用。 */
export const COLOR_COUNT = PLAYER.colorCount;
