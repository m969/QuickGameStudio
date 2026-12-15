/**
 * kernel · 数值表
 *
 * 定位：火星开发模拟器所有可调数字的唯一落点。调经济、调难度只动本文件。
 * 禁令（TEMPLATE-SPEC §3）：本层不引 three / DOM / Math.random / Date。
 */

/** 内核推进频率（Hz）。 */
export const TICK_HZ = 30;

/** 单个内核步的秒数。 */
export const DT = 1 / TICK_HZ;

/** 单帧时间上限（秒），调用方按它钳住 dt。 */
export const MAX_FRAME_DT = 0.05;

/**
 * 可建区边长（格）。12×12 = 144 格。
 * 再大会让每格在竖屏上掉到 20px 以下、点不准，所以停在这里。
 */
export const GRID_SIZE = 12;

/**
 * 泥土平面的边长（格）。刻意做得远大于可建区，让整个屏幕都是地面、看不到天空。
 *
 * 估算：45° 俯视 + 50° 视野下，屏幕**上边缘**的视线与地面交点在约 77 个世界单位外
 * （相机高度 ~28，上边缘俯角 20°，28 / tan20° ≈ 77）。要覆盖它，地面半径得 ≥ 77，
 * 所以边长取 200。远处的地面交给雾渐隐成天空色，不会有生硬的边。
 */
export const GROUND_SIZE = 200;


/** 起始金币。够建 1 座小屋 + 留半座的钱。 */
export const START_COINS = 50;

/** 拆除退款比例。 */
export const REFUND_RATIO = 0.5;

/** 公园给每个相邻建筑的评分与接待位加成（可叠加）。 */
export const NEIGHBOR_BONUS = 0.2;

/**
 * 收入结算周期（秒）。游客每凑够一个周期消费一次，而不是每秒涓流——
 * 这样"收入"是可见事件（飞币），节奏也像"一车游客到了"。
 */
export const INCOME_CYCLE = 3;

/** 每位被接待的访客每个周期的基础消费。 */
export const PRICE_PER_TOURIST = 1.4;

/**
 * 评级带来的消费力加成：实际单价 = 基础单价 ×（1 + 评级 × 这个系数）。
 * 有了它，温室（只加评级、不接待）才有独立价值——同样的补给位，评级高的基地更赚钱。
 */
export const RATING_PRICE_BONUS = 0.01;

/**
 * 评分换算成游客数： tourists = floor(rating × 这个系数)。
 * 取 1.2：一座居住舱（2 评级 / 2 居住位）刚好住满，起步就能看到收入；
 * 温室虽然评级高但不接待，访客会溢出，逼玩家给温室配补给站。
 */
export const TOURISTS_PER_RATING = 1.2;

/** 基地等级阈值（评级达到就往上升，最多 5 级）。定得低一点，让沙盒前几分钟就有解锁。 */
export const STAR_THRESHOLDS = [0, 12, 30, 60, 110];

/** 每位殖民者每个周期交的居住税（稳定收入，不受访客影响）。 */
export const RENT_PER_RESIDENT = 1.6;

/** 殖民者入住速度（人/秒）：居住舱建好后要过一会儿才住满，像真的有人从地球抵达。 */
export const RESIDENT_GROWTH_PER_SECOND = 0.45;

/** 氧气循环：温室产氧、殖民者耗氧，缺氧会压评级并逼走人。 */
export const OXYGEN = {
    /** 基础储备容量（不建温室也有这么多）。 */
    baseCapacity: 40,
    /** 每座温室额外提供的容量。 */
    capacityPerGreenhouse: 14,
    /** 每座温室每周期产氧。 */
    producePerGreenhouse: 7,
    /** 每位殖民者每周期耗氧。 */
    consumePerColonist: 0.35,
    /** 氧气低于容量的这个比例就开始"供氧不足"。 */
    stressRatio: 0.2,
    /** 供氧不足时评级打的折扣（访客随之减少）。 */
    stressFactor: 0.7,
    /** 氧气见底时每周期流失的殖民者数。 */
    starveLoss: 1,
};

/** 沙尘暴：周期性来袭，访客锐减、天空变暗。 */
export const STORM = {
    /** 距上次结束到下次来袭的间隔（秒）。 */
    interval: 50,
    /** 持续时长（秒）。 */
    duration: 12,
    /** 期间的访客系数。 */
    visitorFactor: 0.35,
};

/** 地球补给船：周期性抵达，带来一波考察团与额外资源。 */
export const SUPPLY = {
    interval: 80,
    /** 访客加成持续时长（秒）。 */
    boostDuration: 10,
    /** 加成期间的访客系数。 */
    visitorFactor: 2.5,
    /** 抵达时每位殖民者带来的额外资源。 */
    bonusPerColonist: 2,
};

/** 一个里程碑：达成时给一次提示，并计入 HUD 的成就数。 */
export interface Milestone {
    id: string;
    label: string;
    /** 判定用的指标。 */
    metric: "rating" | "residents" | "tourists" | "buildings" | "coins";
    value: number;
}

/** 里程碑清单。全部是越玩越久自然会碰到的目标，没有失败条件。 */
export const MILESTONES: readonly Milestone[] = [
    { id: "rating-30", label: "殖民地评级达到 30", metric: "rating", value: 30 },
    { id: "rating-80", label: "殖民地评级达到 80", metric: "rating", value: 80 },
    { id: "rating-150", label: "殖民地评级达到 150", metric: "rating", value: 150 },
    { id: "residents-10", label: "10 位殖民者定居", metric: "residents", value: 10 },
    { id: "residents-30", label: "30 位殖民者定居", metric: "residents", value: 30 },
    { id: "tourists-25", label: "同时 25 位访客", metric: "tourists", value: 25 },
    { id: "tourists-60", label: "同时 60 位访客", metric: "tourists", value: 60 },
    { id: "buildings-15", label: "建成 15 栋建筑", metric: "buildings", value: 15 },
    { id: "coins-1000", label: "攒到 1000 金币", metric: "coins", value: 1000 },
    { id: "coins-5000", label: "攒到 5000 金币", metric: "coins", value: 5000 },
];

/** 同时渲染的访客上限（表现层按此申请实例池）。 */
export const MAX_TOURIST_SPRITES = 64;

/** 建筑类型 id。新增建筑时同时加到 BUILDINGS 与 render 的造型表。 */
export type BuildingId = "habitat" | "depot" | "refinery" | "greenhouse";

/** 一种建筑的定义。只含逻辑字段；颜色与造型在 render 层按 id 映射。 */
export interface BuildingDef {
    id: BuildingId;
    /** 显示名（HUD 用，render 直接渲染，不做加工）。 */
    name: string;
    /** 造价。 */
    cost: number;
    /** 殖民地评级贡献（温室比住宅更值钱，所以温室评分最高）。 */
    score: number;
    /** 居住位：能安置多少殖民者，殖民者按周期交居住税（稳定收入）。 */
    homes: number;
    /** 补给位：能同时招待多少地球访客，访客按周期消费（波动收入）。 */
    beds: number;
    /** 占地格数（宽 × 深）。 */
    w: number;
    h: number;
    /** 是否提供相邻加成（温室）。 */
    aura: boolean;
    /** 解锁所需基地等级：达不到时建造栏置灰、内核对放置请求也会拒绝。 */
    unlockStars: number;
}

/**
 * 建筑表。
 *
 * 火星殖民地的三条腿：
 *   居住舱 = **殖民者住的**（交居住税，稳定但收益低）
 *   补给站 / 精炼厂 = **接待与商业**（地球来的考察团在这里补给消费，收益高但依赖评级拉人）
 *   温室 = **景观与生态**（只加评级 + 相邻加成，把访客和单价一起抬高）
 *
 * 解锁顺序（1 级基地只有居住舱和温室 → 3 级补给站 → 4 级精炼厂）
 * 逼玩家先把住的地方和生态做起来，不能一上来就铺最赚钱的工业。
 */
export const BUILDINGS: readonly BuildingDef[] = [
    // 居住舱兼作临时招待所：2 个居住位 + 1 个补给位，让 1 级阶段也有访客消费。
    { id: "habitat", name: "居住舱", cost: 30, score: 2, homes: 2, beds: 1, w: 1, h: 1, aura: false, unlockStars: 1 },
    { id: "depot", name: "补给站", cost: 90, score: 3, homes: 0, beds: 6, w: 1, h: 1, aura: false, unlockStars: 3 },
    { id: "refinery", name: "精炼厂", cost: 240, score: 4, homes: 0, beds: 18, w: 2, h: 2, aura: false, unlockStars: 4 },
    { id: "greenhouse", name: "温室", cost: 60, score: 9, homes: 0, beds: 0, w: 1, h: 1, aura: true, unlockStars: 1 },
];

/** 按 id 取建筑定义；id 由 intent 传入，可能来自外部，取不到时返回 undefined 交由调用方拒绝。 */
export function buildingDef(id: string): BuildingDef | undefined {
    return BUILDINGS.find((def) => def.id === id);
}

/**
 * 建造时长（秒）：放下只是"开工"，盖完才进入生产。
 * 越贵的建筑盖得越慢，避免"瞬间铺满 + 立刻计产出"。
 */
export const BUILD_SECONDS: Record<BuildingId, number> = {
    habitat: 2.4,
    depot: 3.4,
    refinery: 4.8,
    greenhouse: 1.2,
};

/** 一次放置产生的特效火花数量（表现层按此申请对象池）。 */
export const SPARKS_PER_PLACE = 6;
