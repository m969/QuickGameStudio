/**
 * kernel · 世界配置数据模型与校验
 *
 * 定位：`data/world/world.config.json` 的**唯一规格**。纯数据 + 纯函数，
 *       不碰 DOM / three / node —— 界面表单与服务端写盘共用同一份校验。
 */

/** 二维点（地图坐标，单位米）。 */
export interface Point2 {
    x: number;
    z: number;
}

/** 资源/物品消耗。 */
export interface Cost {
    resourceCode: string;
    amount: number;
}

/** 一份持久世界配置。 */
export interface WorldConfigDocument {
    schemaVersion: 1;
    id: "world.main";
    name: string;
    world: {
        mapWidth: number;
        mapDepth: number;
        respawnPoint: Point2;
    };
    character: {
        moveSpeedPerSecond: number;
        initialHealth: number;
        maxHealth: number;
        respawnDelaySeconds: number;
    };
    monster: {
        id: string;
        spawnPointId: string;
        type: string;
        name: string;
        position: Point2;
        maxHealth: number;
        attackDamage: number;
        attackIntervalSeconds: number;
        respawnDelaySeconds: number;
        killReward: Cost;
    };
    alchemyRoom: {
        buildingType: string;
        buildCost: Cost;
        buildDurationSeconds: number;
        productionCost: Cost;
        productionDurationSeconds: number;
        output: {
            itemCode: string;
            amount: number;
            healAmount: number;
        };
    };
}

/** 校验失败：服务端据此回 400，界面据此把消息显示出来。 */
export class ValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ValidationError";
    }
}

/** 是不是一个普通 JSON 对象（数组与 null 不算）。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
    if (!isRecord(value)) throw new ValidationError(`${label} 配置格式无效`);
    return value;
}

/** 数值范围校验；integer 为真时要求整数。 */
export function numberInRange(value: unknown, label: string, min: number, max: number, integer = false): number {
    if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < min ||
        value > max ||
        (integer && !Number.isInteger(value))
    ) {
        throw new ValidationError(`${label} 数值无效（应在 ${min} ~ ${max}${integer ? " 的整数" : ""}）`);
    }
    return value;
}

function text(value: unknown, label: string, maxLength = 80): string {
    if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) {
        throw new ValidationError(`${label} 不能为空，且不能超过 ${maxLength} 个字符`);
    }
    return value.trim();
}

/** 标识符：字母数字开头，允许 . _ -。 */
function code(value: unknown, label: string): string {
    const result = text(value, label, 64);
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(result)) {
        throw new ValidationError(`${label} 必须是有效标识符（字母数字开头，可用 . _ -）`);
    }
    return result;
}

/**
 * 地图上的点：必须落在地图范围内。
 * 宽深先校验过，所以这里能拿到合法边界。
 */
function point(value: unknown, label: string, width: number, depth: number): Point2 {
    const record = requireRecord(value, label);
    return {
        x: numberInRange(record.x, `${label}.x`, 0, width),
        z: numberInRange(record.z, `${label}.z`, 0, depth),
    };
}

/**
 * 校验并规整一份世界配置。
 * 顺序有意为之：先拿地图尺寸，再用它约束所有坐标点的合法范围。
 */
export function validateWorldConfig(value: unknown): WorldConfigDocument {
    const root = requireRecord(value, "持久世界");
    if (root.schemaVersion !== 1 || root.id !== "world.main") {
        throw new ValidationError("持久世界配置版本或 ID 无效");
    }

    const world = requireRecord(root.world, "世界");
    const character = requireRecord(root.character, "角色");
    const monster = requireRecord(root.monster, "魔物");
    const reward = requireRecord(monster.killReward, "击杀奖励");
    const alchemyRoom = requireRecord(root.alchemyRoom, "炼丹房");
    const buildCost = requireRecord(alchemyRoom.buildCost, "建造消耗");
    const productionCost = requireRecord(alchemyRoom.productionCost, "生产消耗");
    const output = requireRecord(alchemyRoom.output, "产出");

    const mapWidth = numberInRange(world.mapWidth, "地图宽度", 1, 10000);
    const mapDepth = numberInRange(world.mapDepth, "地图深度", 1, 10000);

    const initialHealth = numberInRange(character.initialHealth, "角色初始生命", 1, 1000000, true);
    const maxHealth = numberInRange(character.maxHealth, "角色最大生命", 1, 1000000, true);
    if (initialHealth > maxHealth) {
        throw new ValidationError("角色初始生命不能超过最大生命");
    }

    return {
        schemaVersion: 1,
        id: "world.main",
        name: text(root.name, "配置名称"),
        world: {
            mapWidth,
            mapDepth,
            respawnPoint: point(world.respawnPoint, "复活点", mapWidth, mapDepth),
        },
        character: {
            moveSpeedPerSecond: numberInRange(character.moveSpeedPerSecond, "角色移动速度", 0.01, 1000),
            initialHealth,
            maxHealth,
            respawnDelaySeconds: numberInRange(character.respawnDelaySeconds, "角色复活时间", 0, 86400, true),
        },
        monster: {
            id: code(monster.id, "魔物 ID"),
            spawnPointId: code(monster.spawnPointId, "刷新点 ID"),
            type: code(monster.type, "魔物类型"),
            name: text(monster.name, "魔物名称"),
            // 位置同受地图边界约束：改小地图后越界的刷新点会被拒绝。
            position: point(monster.position, "魔物位置", mapWidth, mapDepth),
            maxHealth: numberInRange(monster.maxHealth, "魔物生命", 1, 1000000, true),
            attackDamage: numberInRange(monster.attackDamage, "魔物攻击力", 1, 1000000, true),
            attackIntervalSeconds: numberInRange(monster.attackIntervalSeconds, "魔物攻击间隔", 0.01, 86400),
            respawnDelaySeconds: numberInRange(monster.respawnDelaySeconds, "魔物重生等待", 0, 86400, true),
            killReward: {
                resourceCode: code(reward.resourceCode, "奖励资源代码"),
                amount: numberInRange(reward.amount, "奖励数量", 1, 1000000, true),
            },
        },
        alchemyRoom: {
            buildingType: code(alchemyRoom.buildingType, "建筑类型"),
            buildCost: {
                resourceCode: code(buildCost.resourceCode, "建造资源代码"),
                amount: numberInRange(buildCost.amount, "建造资源数量", 1, 1000000, true),
            },
            buildDurationSeconds: numberInRange(alchemyRoom.buildDurationSeconds, "建造耗时", 1, 86400, true),
            productionCost: {
                resourceCode: code(productionCost.resourceCode, "生产资源代码"),
                amount: numberInRange(productionCost.amount, "生产资源数量", 1, 1000000, true),
            },
            productionDurationSeconds: numberInRange(
                alchemyRoom.productionDurationSeconds,
                "生产耗时",
                1,
                86400,
                true,
            ),
            output: {
                itemCode: code(output.itemCode, "产出物品代码"),
                amount: numberInRange(output.amount, "产出数量", 1, 1000000, true),
                healAmount: numberInRange(output.healAmount, "恢复生命值", 1, 1000000, true),
            },
        },
    };
}

/** 深拷贝：界面上的 draft 不能和快照里的对象共享引用。 */
export function cloneConfig(config: WorldConfigDocument): WorldConfigDocument {
    return {
        ...config,
        world: { ...config.world, respawnPoint: { ...config.world.respawnPoint } },
        character: { ...config.character },
        monster: {
            ...config.monster,
            position: { ...config.monster.position },
            killReward: { ...config.monster.killReward },
        },
        alchemyRoom: {
            ...config.alchemyRoom,
            buildCost: { ...config.alchemyRoom.buildCost },
            productionCost: { ...config.alchemyRoom.productionCost },
            output: { ...config.alchemyRoom.output },
        },
    };
}
