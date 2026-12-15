/**
 * kernel · 数值表
 *
 * 定位：这款游戏所有可调数字的唯一落点。调经济、调难度只动本文件。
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

/** 每位被接待的游客每个周期的基础消费。 */
export const PRICE_PER_TOURIST = 1.4;

/**
 * 评分带来的消费力加成：实际单价 = 基础单价 ×（1 + 评分 × 这个系数）。
 * 有了它，公园（只加评分、不接待）才有独立价值——同样的床位，评分高的岛更赚钱。
 */
export const RATING_PRICE_BONUS = 0.01;

/**
 * 评分换算成游客数： tourists = floor(rating × 这个系数)。
 * 取 1.2：一座小屋（2 评分 / 2 床）刚好住满，起步就能看到收入；
 * 公园虽然评分高但不接待，游客会溢出，逼玩家给公园配住宿。
 */
export const TOURISTS_PER_RATING = 1.2;

/** 岛屿星级阈值（评分达到就往上升，最多 5 星）。定得低一点，让沙盒前几分钟就有解锁。 */
export const STAR_THRESHOLDS = [0, 12, 30, 60, 110];

/** 每位居民每个周期交的租金（稳定收入，不受游客影响）。 */
export const RENT_PER_RESIDENT = 1.6;

/** 居民入住速度（人/秒）：小屋建好后要过一会儿才住满，像真的有人搬进来。 */
export const RESIDENT_GROWTH_PER_SECOND = 0.45;

/** 一个成就：达成时给一次提示，并计入 HUD 的成就数。 */
export interface Milestone {
    id: string;
    label: string;
    /** 判定用的指标。 */
    metric: "rating" | "residents" | "tourists" | "buildings" | "coins";
    value: number;
}

/** 里程碑清单。全部是"越玩越久自然会碰到"的目标，没有失败条件。 */
export const MILESTONES: readonly Milestone[] = [
    { id: "rating-30", label: "评分达到 30", metric: "rating", value: 30 },
    { id: "rating-80", label: "评分达到 80", metric: "rating", value: 80 },
    { id: "rating-150", label: "评分达到 150", metric: "rating", value: 150 },
    { id: "residents-10", label: "10 位居民定居", metric: "residents", value: 10 },
    { id: "residents-30", label: "30 位居民定居", metric: "residents", value: 30 },
    { id: "tourists-25", label: "同时 25 位游客", metric: "tourists", value: 25 },
    { id: "tourists-60", label: "同时 60 位游客", metric: "tourists", value: 60 },
    { id: "buildings-15", label: "建成 15 栋建筑", metric: "buildings", value: 15 },
    { id: "coins-1000", label: "攒到 1000 金币", metric: "coins", value: 1000 },
    { id: "coins-5000", label: "攒到 5000 金币", metric: "coins", value: 5000 },
];

/** 同时渲染的游客上限（表现层按此申请实例池）。 */
export const MAX_TOURIST_SPRITES = 64;

/** 建筑类型 id。新增建筑时同时加到 BUILDINGS 与 render 的造型表。 */
export type BuildingId = "cabin" | "shop" | "workshop" | "park";

/** 一种建筑的定义。只含逻辑字段；颜色与造型在 render 层按 id 映射。 */
export interface BuildingDef {
    id: BuildingId;
    /** 显示名（HUD 用，render 直接渲染，不做加工）。 */
    name: string;
    /** 造价。 */
    cost: number;
    /** 岛屿评分贡献（景观比住宅更值钱，所以公园评分最高）。 */
    score: number;
    /** 住宅位：能定居多少居民，居民按周期交租金（稳定收入）。 */
    homes: number;
    /** 商业接待位：能同时招待多少游客，游客按周期消费（波动收入）。 */
    beds: number;
    /** 占地格数（宽 × 深）。 */
    w: number;
    h: number;
    /** 是否提供相邻加成（公园）。 */
    aura: boolean;
    /** 解锁所需星级：达不到时建造栏置灰、内核对放置请求也会拒绝。 */
    unlockStars: number;
}

/**
 * 建筑表。
 *
 * 分三条腿走路：
 *   小屋 = **住宅**（居民交租金，稳定但收益低）
 *   商铺 / 工坊 = **商业**（游客消费，收益高但依赖评分拉客）
 *   公园 = **景观**（只加评分 + 相邻加成，把游客和单价一起抬高）
 *
 * 解锁顺序（1 星小屋+公园 → 3 星商铺 → 4 星工坊）逼玩家先把住宅和景观做起来，
 * 不能一上来就铺最赚钱的商业。
 */
export const BUILDINGS: readonly BuildingDef[] = [
    // 小屋兼作民宿：2 个住宅位 + 1 个商业位，让 1 星阶段也有游客消费，不至于干看着红色告警。
    { id: "cabin", name: "小屋", cost: 30, score: 2, homes: 2, beds: 1, w: 1, h: 1, aura: false, unlockStars: 1 },
    { id: "shop", name: "商铺", cost: 90, score: 3, homes: 0, beds: 6, w: 1, h: 1, aura: false, unlockStars: 3 },
    { id: "workshop", name: "工坊", cost: 240, score: 4, homes: 0, beds: 18, w: 2, h: 2, aura: false, unlockStars: 4 },
    { id: "park", name: "公园", cost: 60, score: 9, homes: 0, beds: 0, w: 1, h: 1, aura: true, unlockStars: 1 },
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
    cabin: 2.4,
    shop: 3.4,
    workshop: 4.8,
    park: 1.2,
};

/** 一次放置产生的特效火花数量（表现层按此申请对象池）。 */
export const SPARKS_PER_PLACE = 6;
