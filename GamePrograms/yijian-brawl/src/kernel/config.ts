/**
 * kernel · 数值表与武器/道具定义
 *
 * 定位：玩法里所有可调数字、武器与道具表的唯一落点。改手感、改强度只动本文件，不碰逻辑。
 * 禁令（TEMPLATE-SPEC §3）：本层不引 three / DOM / Math.random / Date。
 */

/** 内核推进频率（Hz）。client 与 server 都必须按这个频率喂 step。 */
export const TICK_HZ = 30;

/** 单个内核步的秒数，等于 1 / TICK_HZ。 */
export const DT = 1 / TICK_HZ;

/** 单帧时间上限（秒）。切标签页回来时 dt 会非常大，调用方需按它钳住。 */
export const MAX_FRAME_DT = 0.05;

/** 每局时长（秒）。 */
export const ROUND_SECONDS = 90;

/** 圆形古剑台半径（世界单位，从 10.5 → 31.5 → 94.5，共放大 9 倍），所有玩家活动范围都在这个圈内。 */
export const ARENA_RADIUS = 94.5;

/** 宝箱分三圈分布（半径 26 / 46 / 60，每圈 6 个，共 18 个；避开半径 32 与 68 的回廊墙）。 */
export const CHEST_RING_RADII = [26, 46, 60];

/** AI 剑修初始站位：四个斜向方阵，半径 34 / 50 交替，开局不至于离玩家太远。 */
export const BOT_SPAWN_ANGLES = [45, 135, 225, 315];
export const BOT_SPAWN_RADII = [34, 50, 34, 50];

/** 玩家碰撞半径（世界单位）。 */
export const PLAYER_RADIUS = 0.55;

/** 除玩家外的 AI 剑修数量（局内共 1 + BOT_COUNT 名玩家混战）。 */
export const BOT_COUNT = 4;

/** 玩家最大生命与开局护盾层数。 */
export const PLAYER_MAX_HP = 100;
export const START_SHIELD = 1;
export const MAX_SHIELD = 3;

/** 移动速度与蓄势时移动速度倍率（蓄势也能移动选位，但稍慢）。 */
export const MOVE_SPEED = 6.2;
export const CHARGE_MOVE_FACTOR = 0.82;

/** 蓄满所需时间（秒）。 */
export const CHARGE_MAX = 1.5;

/** 一剑斩的范围成长：蓄势越久，攻击距离越远、扇形角度越大、伤害越高。 */
export const ATTACK_MIN_RANGE = 3.2;
export const ATTACK_MAX_RANGE = 7.6;
export const ATTACK_MIN_HALF_ANGLE = 0.55;
export const ATTACK_MAX_HALF_ANGLE = 0.95;
export const ATTACK_MIN_DAMAGE = 16;
export const ATTACK_MAX_DAMAGE = 34;

/** 出招后的攻击冷却（秒），防止贴脸连点。 */
export const ATTACK_COOLDOWN = 0.55;

/** 阵亡后的复活等待时间（秒）。 */
export const RESPAWN_DELAY = 3;

/** 宝箱数量（三圈 × 6）与击碎后的重生时间（秒）。 */
export const CHEST_COUNT = 18;
export const CHEST_RESPAWN = 16;

/** 宝箱碰撞半径与掉落物自动拾取半径。 */
export const CHEST_RADIUS = 0.55;
export const PICKUP_RADIUS = 1.25;

/** 道具效果数值。 */
export const HEAL_AMOUNT = 35;

/** 默认武器 id。 */
export const DEFAULT_WEAPON_ID = "bamboo-sword";

/** 武器定义：伤害加成 + 攻击距离加成。 */
export interface WeaponDef {
    id: string;
    name: string;
    damageBonus: number;
    rangeBonus: number;
    color: string;
}

/** 宝箱可掉落的武器表。 */
export const WEAPONS: Record<string, WeaponDef> = {
    "bamboo-sword": { id: "bamboo-sword", name: "青竹剑", damageBonus: 0, rangeBonus: 0, color: "#9be564" },
    "iron-sword": { id: "iron-sword", name: "玄铁剑", damageBonus: 8, rangeBonus: 0, color: "#c9d6e3" },
    "azure-sword": { id: "azure-sword", name: "青霜剑", damageBonus: 2, rangeBonus: 1.3, color: "#7fe7ff" },
    "flame-sword": { id: "flame-sword", name: "赤霄剑", damageBonus: 11, rangeBonus: 0.6, color: "#ff9f43" },
};

/** 道具定义：护盾符 / 回气丹。 */
export interface ItemDef {
    id: string;
    name: string;
    color: string;
    desc: string;
}

export const ITEMS: Record<string, ItemDef> = {
    "shield-talisman": { id: "shield-talisman", name: "护盾符", color: "#8ff0ff", desc: "护盾 +1（上限 3）" },
    "healing-pill": { id: "healing-pill", name: "回气丹", color: "#ff8fa3", desc: `回复 ${HEAL_AMOUNT} 生命` },
};

/** 宝箱掉落池：武器 + 道具，按索引等概率抽取（rng 驱动）。 */
export interface LootEntry {
    itemId: string;
    kind: "weapon" | "item";
}

export const CHEST_LOOT: LootEntry[] = [
    { itemId: "iron-sword", kind: "weapon" },
    { itemId: "azure-sword", kind: "weapon" },
    { itemId: "flame-sword", kind: "weapon" },
    { itemId: "shield-talisman", kind: "item" },
    { itemId: "healing-pill", kind: "item" },
    { itemId: "healing-pill", kind: "item" },
];

/** AI 剑修名字。 */
export const BOT_NAMES = ["剑痴", "酒剑仙", "青莲客", "斩月"];

/** 取武器定义；id 缺失属于配置错误，直接抛错。 */
export function getWeaponDef(id: string): WeaponDef {
    const def = WEAPONS[id];
    if (!def) throw new Error(`未知武器：${id}`);
    return def;
}

/** 取道具定义；id 缺失属于配置错误，直接抛错。 */
export function getItemDef(id: string): ItemDef {
    const def = ITEMS[id];
    if (!def) throw new Error(`未知道具：${id}`);
    return def;
}

/** 掉落物统一取显示名与颜色（武器 / 道具二选一）。 */
export function lootDisplay(kind: "weapon" | "item", itemId: string): { name: string; color: string } {
    if (kind === "weapon") {
        const def = getWeaponDef(itemId);
        return { name: def.name, color: def.color };
    }
    const def = getItemDef(itemId);
    return { name: def.name, color: def.color };
}

/** 场景障碍物类型：建筑（碰撞用占位）、牌坊立柱、岩石、残柱、断剑堆、灵泉池。 */
export type ObstacleKind = "building" | "gate-pillar" | "rock" | "pillar" | "sword-pile" | "pond";

/** 圆形碰撞体（内核走位与渲染物件共用同一份坐标）。 */
export interface ObstacleDef {
    id: string;
    kind: ObstacleKind;
    x: number;
    z: number;
    radius: number;
}

/** 可渲染建筑：楼阁 / 镇剑塔 / 祭坛（丹炉）。 */
export interface BuildingDef {
    id: string;
    kind: "pavilion" | "tower" | "altar";
    x: number;
    z: number;
    rotation: number;
    radius: number;
}

/** 山门牌坊：由两根立柱碰撞体组成，中间可穿行。 */
export interface GateDef {
    id: string;
    x: number;
    z: number;
    rotation: number;
}

/** 迷宫回廊墙段（有限线段 + 厚度碰撞）；由两圈残缺弧墙 + 8 道径向障壁组成。 */
export interface WallDef {
    id: string;
    x1: number;
    z1: number;
    x2: number;
    z2: number;
    thickness: number;
    height: number;
}

/** 点（x,z）到线段（x1,z1）-（x2,z2）的距离（纯几何，供布置与碰撞共用）。 */
export function distancePointToSegment(x: number, z: number, x1: number, z1: number, x2: number, z2: number): number {
    const abx = x2 - x1;
    const abz = z2 - z1;
    const len2 = abx * abx + abz * abz;
    let t = len2 > 1e-9 ? ((x - x1) * abx + (z - z1) * abz) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(x - (x1 + abx * t), z - (z1 + abz * t));
}

function polar(angleDeg: number, radius: number): { x: number; z: number } {
    const rad = (angleDeg * Math.PI) / 180;
    return { x: Math.cos(rad) * radius, z: Math.sin(rad) * radius };
}

/** 八座大型建筑：四角亭式楼阁、镇剑塔与祭坛交替分布在 8 个扇区，避开主路与 AI 出生线。 */
export const BUILDINGS: BuildingDef[] = [];
export const GATES: GateDef[] = [];
export const OBSTACLES: ObstacleDef[] = [];

const BUILDING_SPECS: Array<{ kind: "pavilion" | "tower" | "altar"; angle: number; radius: number; collider: number }> = [
    { kind: "pavilion", angle: 22.5, radius: 60, collider: 6.2 },
    { kind: "altar", angle: 67.5, radius: 50, collider: 3.4 },
    { kind: "tower", angle: 112.5, radius: 58, collider: 4.2 },
    { kind: "altar", angle: 157.5, radius: 50, collider: 3.4 },
    { kind: "pavilion", angle: 202.5, radius: 60, collider: 6.2 },
    { kind: "altar", angle: 247.5, radius: 50, collider: 3.4 },
    { kind: "tower", angle: 292.5, radius: 58, collider: 4.2 },
    { kind: "altar", angle: 337.5, radius: 50, collider: 3.4 },
];

BUILDING_SPECS.forEach((spec, index) => {
    const point = polar(spec.angle, spec.radius);
    const id = `building-${index}`;
    BUILDINGS.push({ id, kind: spec.kind, x: point.x, z: point.z, rotation: (spec.angle * Math.PI) / 180, radius: spec.collider });
    OBSTACLES.push({ id, kind: "building", x: point.x, z: point.z, radius: spec.collider });
});

// 四座山门牌坊在正东西南北四条主路上（半径 88），只给两根立柱做碰撞，中间可穿行
[0, 90, 180, 270].forEach((angleDeg, index) => {
    const center = polar(angleDeg, 88);
    const rad = (angleDeg * Math.PI) / 180;
    const perpX = -Math.sin(rad);
    const perpZ = Math.cos(rad);
    const id = `gate-${index}`;
    GATES.push({ id, x: center.x, z: center.z, rotation: -rad });
    for (const side of [-1, 1]) {
        OBSTACLES.push({
            id: `${id}-pillar-${side}`,
            kind: "gate-pillar",
            x: center.x + perpX * 3.4 * side,
            z: center.z + perpZ * 3.4 * side,
            radius: 1.0,
        });
    }
});

/** 迷宫回廊：两圈弧墙（半径 32 / 68，在四个正方向与四个斜方向留通道口）+ 8 道径向障壁。 */
export const WALLS: WallDef[] = [];

function addArcWalls(prefix: string, radius: number, fromDeg: number, toDeg: number, segments: number, thickness: number, height: number): void {
    const step = (toDeg - fromDeg) / segments;
    for (let i = 0; i < segments; i += 1) {
        const a1 = fromDeg + i * step;
        const a2 = a1 + step;
        const p1 = polar(a1, radius);
        const p2 = polar(a2, radius);
        WALLS.push({ id: `${prefix}-${i}`, x1: p1.x, z1: p1.z, x2: p2.x, z2: p2.z, thickness, height });
    }
}

function addRadialWall(id: string, angleDeg: number, r1: number, r2: number, thickness: number, height: number): void {
    const p1 = polar(angleDeg, r1);
    const p2 = polar(angleDeg, r2);
    WALLS.push({ id, x1: p1.x, z1: p1.z, x2: p2.x, z2: p2.z, thickness, height });
}

// 内圈弧墙（半径 32）：每个 90° 扇区在正方向 ±9° 与斜方向 ±8° 留缺口，中间两段弧墙
for (let quad = 0; quad < 4; quad += 1) {
    const base = quad * 90;
    addArcWalls(`wall-a-${quad}-1`, 32, base + 9, base + 37, 2, 1.6, 2.6);
    addArcWalls(`wall-a-${quad}-2`, 32, base + 53, base + 81, 2, 1.6, 2.6);
    // 外圈弧墙（半径 68）：同样的缺口，墙更高更厚
    addArcWalls(`wall-b-${quad}-1`, 68, base + 10, base + 36, 2, 2.0, 3.4);
    addArcWalls(`wall-b-${quad}-2`, 68, base + 54, base + 80, 2, 2.0, 3.4);
}
// 径向障壁：交替从内圈向外伸 33→43、从外圈向内伸 57→68，形成回廊式绕行
for (const angle of [22.5, 112.5, 202.5, 292.5]) addRadialWall(`wall-radial-in-${angle}`, angle, 33, 43, 1.4, 2.8);
for (const angle of [67.5, 157.5, 247.5, 337.5]) addRadialWall(`wall-radial-out-${angle}`, angle, 57, 68, 1.6, 3.4);

/** 在已有障碍物与回廊墙之外找一个不重叠的极坐标落点（失败后顺时针偏移角度重试）。 */
function addProp(kind: ObstacleKind, id: string, angleDeg: number, radius: number, colliderRadius: number): void {
    let angle = angleDeg;
    for (let attempt = 0; attempt < 48; attempt += 1) {
        const rad = (angle * Math.PI) / 180;
        const x = Math.cos(rad) * radius;
        const z = Math.sin(rad) * radius;
        let clear = true;
        for (const obstacle of OBSTACLES) {
            if (Math.hypot(obstacle.x - x, obstacle.z - z) < obstacle.radius + colliderRadius + 1.4) {
                clear = false;
                break;
            }
        }
        if (clear) {
            for (const wall of WALLS) {
                const distance = distancePointToSegment(x, z, wall.x1, wall.z1, wall.x2, wall.z2);
                if (distance < wall.thickness / 2 + colliderRadius + 1.4) {
                    clear = false;
                    break;
                }
            }
        }
        if (clear) {
            OBSTACLES.push({ id, kind, x, z, radius: colliderRadius });
            return;
        }
        angle += 11.3;
    }
    const fallback = polar(angleDeg, radius);
    OBSTACLES.push({ id, kind, x: fallback.x, z: fallback.z, radius: colliderRadius });
}

// 障碍物：16 块岩石、8 根残柱、12 处断剑堆、4 口灵泉池
for (let i = 0; i < 16; i += 1) addProp("rock", `rock-${i}`, i * 137.5 + 11, 18 + (i % 5) * 13, 1.2 + (i % 3) * 0.4);
for (let i = 0; i < 8; i += 1) addProp("pillar", `pillar-${i}`, i * 45 + 30, 26 + (i % 4) * 16, 1.1);
for (let i = 0; i < 12; i += 1) addProp("sword-pile", `sword-${i}`, i * 30 + 7, 20 + (i % 5) * 14, 1.1);
for (let i = 0; i < 4; i += 1) addProp("pond", `pond-${i}`, i * 90 + 22, 28 + (i % 2) * 26, 4.2);
