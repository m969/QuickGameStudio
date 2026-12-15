/**
 * kernel · 内容数据（JSON 表）与纯函数校验
 *
 * 定位：public/data/*.json 的 TypeScript 形状、查找 helper 与统一校验。
 *       客户端 fetch 后校验、服务端读盘后校验，两边共用同一份校验逻辑，避免"客户端能跑服务端报错"。
 *
 * 禁令（TEMPLATE-SPEC §3）：本文件是纯数据与纯函数，不读文件、不碰 DOM、不引 three。
 */

/** 地面平面上的二维点。 */
export interface Vec2 {
    x: number;
    z: number;
}

/** NPC 定义（位置与显示）。 */
export interface NpcDef {
    id: string;
    name: string;
    title: string;
    x: number;
    z: number;
    color: string;
}

/** 障碍物（圆形碰撞体）：树或岩石。 */
export interface ObstacleDef {
    x: number;
    z: number;
    r: number;
    kind: "tree" | "rock";
}

/** 怪物刷新区：中心、半径与数量。 */
export interface SpawnDef {
    monsterId: string;
    count: number;
    x: number;
    z: number;
    radius: number;
}

/** 区域定义：边界、出生点、NPC、障碍与刷新区。 */
export interface ZoneDef {
    version: number;
    id: string;
    name: string;
    bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
    spawn: Vec2;
    npcs: NpcDef[];
    obstacles: ObstacleDef[];
    spawns: SpawnDef[];
}

/** 境界（等级）定义：突破所需修为与基础属性。 */
export interface RealmDef {
    id: string;
    name: string;
    expToNext: number;
    maxHp: number;
    atk: number;
}

export interface ProgressionDef {
    version: number;
    realms: RealmDef[];
}

/** 技能定义：伤害型与治疗型二选一。 */
export type SkillDef =
    | {
          id: string;
          name: string;
          key: string;
          kind: "damage";
          cooldown: number;
          castRange: number;
          damageMul: number;
          color: string;
          desc: string;
      }
    | {
          id: string;
          name: string;
          key: string;
          kind: "heal";
          cooldown: number;
          healRatio: number;
          color: string;
          desc: string;
      };

export interface SkillsDef {
    version: number;
    skills: SkillDef[];
}

/** 掉落表条目：概率与数量区间（整数）。 */
export interface LootDef {
    itemId: string;
    chance: number;
    min: number;
    max: number;
}

/** 妖物定义：属性、仇恨/攻击参数、刷新时间与掉落。 */
export interface MonsterDef {
    id: string;
    name: string;
    maxHp: number;
    atk: number;
    speed: number;
    aggroRange: number;
    attackRange: number;
    attackInterval: number;
    leashRange: number;
    radius: number;
    exp: number;
    color: string;
    respawn: number;
    loot: LootDef[];
}

export interface MonstersDef {
    version: number;
    monsters: MonsterDef[];
}

/** 物品类型：材料 / 武器 / 护甲 / 消耗品。 */
export type ItemType = "material" | "weapon" | "armor" | "consumable";

export interface ItemDef {
    id: string;
    name: string;
    type: ItemType;
    desc: string;
    color: string;
    stackable?: boolean;
    stats?: { atk?: number; hp?: number };
    heal?: number;
}

export interface ItemsDef {
    version: number;
    items: ItemDef[];
}

/** 任务目标：击杀某妖物或收集某物品。 */
export type ObjectiveDef =
    | { type: "kill"; monsterId: string; count: number }
    | { type: "collect"; itemId: string; count: number };

/** 任务奖励：修为与物品。 */
export interface RewardDef {
    exp: number;
    items: { itemId: string; count: number }[];
}

export interface QuestDef {
    id: string;
    title: string;
    giverNpcId: string;
    prerequisite: string | null;
    summary: string;
    acceptText: string;
    progressText: string;
    finishText: string;
    objectives: ObjectiveDef[];
    rewards: RewardDef;
}

export interface QuestsDef {
    version: number;
    quests: QuestDef[];
}

/** 全部内容表的集合。 */
export interface Content {
    zone: ZoneDef;
    progression: ProgressionDef;
    skills: SkillsDef;
    monsters: MonstersDef;
    items: ItemsDef;
    quests: QuestsDef;
}

/** 判断是不是普通对象（非 null 非数组）。 */
function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 判断是不是有限数字。 */
function isNum(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

/** 判断是不是非空字符串。 */
function isStr(value: unknown): value is string {
    return typeof value === "string" && value.length > 0;
}

/** 判断是不是数组。 */
function isArr(value: unknown): value is unknown[] {
    return Array.isArray(value);
}

/**
 * 校验整份内容数据，返回错误列表（空数组表示通过）。
 *
 * 只做结构与引用完整性检查：字段类型、ID 唯一、任务/掉落/NPC 引用是否存在。
 * 这是纯函数，客户端与服务端加载 JSON 后都调用它。
 */
export function validateContent(raw: unknown): string[] {
    const errors: string[] = [];
    if (!isObject(raw)) return ["内容根节点必须是对象"];

    const itemIds = new Set<string>();
    const monsterIds = new Set<string>();
    const npcIds = new Set<string>();
    const skillIds = new Set<string>();
    const questIds = new Set<string>();

    // items
    if (!isObject(raw.items) || !isArr(raw.items.items)) {
        errors.push("items.items 必须是数组");
    } else {
        raw.items.items.forEach((item, index) => {
            const path = `items.items[${index}]`;
            if (!isObject(item)) {
                errors.push(`${path} 必须是对象`);
                return;
            }
            if (!isStr(item.id)) errors.push(`${path}.id 缺失`);
            else if (itemIds.has(item.id)) errors.push(`${path}.id 重复：${item.id}`);
            else itemIds.add(item.id);
            if (!isStr(item.name)) errors.push(`${path}.name 缺失`);
            if (!isStr(item.desc)) errors.push(`${path}.desc 缺失`);
            if (!isStr(item.color)) errors.push(`${path}.color 缺失`);
            if (!["material", "weapon", "armor", "consumable"].includes(item.type as string)) {
                errors.push(`${path}.type 非法：${String(item.type)}`);
            }
            if (item.stats !== undefined) {
                if (!isObject(item.stats)) {
                    errors.push(`${path}.stats 必须是对象`);
                } else {
                    if (item.stats.atk !== undefined && !isNum(item.stats.atk)) errors.push(`${path}.stats.atk 必须是数字`);
                    if (item.stats.hp !== undefined && !isNum(item.stats.hp)) errors.push(`${path}.stats.hp 必须是数字`);
                }
            }
            if (item.heal !== undefined && !isNum(item.heal)) errors.push(`${path}.heal 必须是数字`);
        });
    }

    // monsters
    if (!isObject(raw.monsters) || !isArr(raw.monsters.monsters)) {
        errors.push("monsters.monsters 必须是数组");
    } else {
        raw.monsters.monsters.forEach((monster, index) => {
            const path = `monsters.monsters[${index}]`;
            if (!isObject(monster)) {
                errors.push(`${path} 必须是对象`);
                return;
            }
            if (!isStr(monster.id)) errors.push(`${path}.id 缺失`);
            else if (monsterIds.has(monster.id)) errors.push(`${path}.id 重复：${monster.id}`);
            else monsterIds.add(monster.id);
            if (!isStr(monster.name)) errors.push(`${path}.name 缺失`);
            if (!isStr(monster.color)) errors.push(`${path}.color 缺失`);
            for (const field of [
                "maxHp",
                "atk",
                "speed",
                "aggroRange",
                "attackRange",
                "attackInterval",
                "leashRange",
                "radius",
                "exp",
                "respawn",
            ]) {
                if (!isNum(monster[field]) || (monster[field] as number) <= 0) {
                    errors.push(`${path}.${field} 必须是正数`);
                }
            }
            if (!isArr(monster.loot)) {
                errors.push(`${path}.loot 必须是数组`);
            } else {
                monster.loot.forEach((entry, lootIndex) => {
                    const lootPath = `${path}.loot[${lootIndex}]`;
                    if (!isObject(entry)) {
                        errors.push(`${lootPath} 必须是对象`);
                        return;
                    }
                    if (!isStr(entry.itemId)) errors.push(`${lootPath}.itemId 缺失`);
                    else if (!itemIds.has(entry.itemId)) errors.push(`${lootPath}.itemId 未在 items 中定义：${entry.itemId}`);
                    if (!isNum(entry.chance) || entry.chance < 0 || entry.chance > 1) {
                        errors.push(`${lootPath}.chance 必须在 0..1 之间`);
                    }
                    if (!isNum(entry.min) || entry.min < 1 || !Number.isInteger(entry.min)) {
                        errors.push(`${lootPath}.min 必须是 >=1 的整数`);
                    }
                    if (!isNum(entry.max) || entry.max < 1 || !Number.isInteger(entry.max)) {
                        errors.push(`${lootPath}.max 必须是 >=1 的整数`);
                    }
                    if (isNum(entry.min) && isNum(entry.max) && entry.min > entry.max) {
                        errors.push(`${lootPath}.min 不能大于 max`);
                    }
                });
            }
        });
    }

    // progression
    if (!isObject(raw.progression) || !isArr(raw.progression.realms)) {
        errors.push("progression.realms 必须是数组");
    } else {
        if (raw.progression.realms.length === 0) errors.push("progression.realms 不能为空");
        const realmIds = new Set<string>();
        raw.progression.realms.forEach((realm, index) => {
            const path = `progression.realms[${index}]`;
            if (!isObject(realm)) {
                errors.push(`${path} 必须是对象`);
                return;
            }
            if (!isStr(realm.id)) errors.push(`${path}.id 缺失`);
            else if (realmIds.has(realm.id)) errors.push(`${path}.id 重复：${realm.id}`);
            else realmIds.add(realm.id);
            if (!isStr(realm.name)) errors.push(`${path}.name 缺失`);
            if (!isNum(realm.expToNext) || realm.expToNext < 0) errors.push(`${path}.expToNext 必须是非负数`);
            if (!isNum(realm.maxHp) || realm.maxHp <= 0) errors.push(`${path}.maxHp 必须是正数`);
            if (!isNum(realm.atk) || realm.atk < 0) errors.push(`${path}.atk 必须是非负数`);
        });
    }

    // skills
    if (!isObject(raw.skills) || !isArr(raw.skills.skills)) {
        errors.push("skills.skills 必须是数组");
    } else {
        raw.skills.skills.forEach((skill, index) => {
            const path = `skills.skills[${index}]`;
            if (!isObject(skill)) {
                errors.push(`${path} 必须是对象`);
                return;
            }
            if (!isStr(skill.id)) errors.push(`${path}.id 缺失`);
            else if (skillIds.has(skill.id)) errors.push(`${path}.id 重复：${skill.id}`);
            else skillIds.add(skill.id);
            if (!isStr(skill.name)) errors.push(`${path}.name 缺失`);
            if (!isStr(skill.key)) errors.push(`${path}.key 缺失`);
            if (!isStr(skill.color)) errors.push(`${path}.color 缺失`);
            if (!isStr(skill.desc)) errors.push(`${path}.desc 缺失`);
            if (!isNum(skill.cooldown) || skill.cooldown <= 0) errors.push(`${path}.cooldown 必须是正数`);
            if (skill.kind === "damage") {
                if (!isNum(skill.castRange) || skill.castRange <= 0) errors.push(`${path}.castRange 必须是正数`);
                if (!isNum(skill.damageMul) || skill.damageMul <= 0) errors.push(`${path}.damageMul 必须是正数`);
            } else if (skill.kind === "heal") {
                if (!isNum(skill.healRatio) || skill.healRatio <= 0) errors.push(`${path}.healRatio 必须是正数`);
            } else {
                errors.push(`${path}.kind 非法：${String(skill.kind)}`);
            }
        });
    }

    // zone
    if (!isObject(raw.zone)) {
        errors.push("zone 必须是对象");
    } else {
        const zone = raw.zone;
        if (!isStr(zone.id)) errors.push("zone.id 缺失");
        if (!isStr(zone.name)) errors.push("zone.name 缺失");
        if (!isObject(zone.bounds)) {
            errors.push("zone.bounds 必须是对象");
        } else {
            const bounds = zone.bounds;
            for (const field of ["minX", "maxX", "minZ", "maxZ"]) {
                if (!isNum(bounds[field])) errors.push(`zone.bounds.${field} 必须是数字`);
            }
            if (isNum(bounds.minX) && isNum(bounds.maxX) && bounds.minX >= bounds.maxX) {
                errors.push("zone.bounds.minX 必须小于 maxX");
            }
            if (isNum(bounds.minZ) && isNum(bounds.maxZ) && bounds.minZ >= bounds.maxZ) {
                errors.push("zone.bounds.minZ 必须小于 maxZ");
            }
        }
        if (!isObject(zone.spawn) || !isNum(zone.spawn.x) || !isNum(zone.spawn.z)) {
            errors.push("zone.spawn 必须是 { x, z } 数字点");
        }
        if (!isArr(zone.npcs)) {
            errors.push("zone.npcs 必须是数组");
        } else {
            zone.npcs.forEach((npc, index) => {
                const path = `zone.npcs[${index}]`;
                if (!isObject(npc)) {
                    errors.push(`${path} 必须是对象`);
                    return;
                }
                if (!isStr(npc.id)) errors.push(`${path}.id 缺失`);
                else if (npcIds.has(npc.id)) errors.push(`${path}.id 重复：${npc.id}`);
                else npcIds.add(npc.id);
                if (!isStr(npc.name)) errors.push(`${path}.name 缺失`);
                if (!isStr(npc.title)) errors.push(`${path}.title 缺失`);
                if (!isStr(npc.color)) errors.push(`${path}.color 缺失`);
                if (!isNum(npc.x) || !isNum(npc.z)) errors.push(`${path} 坐标必须是数字`);
            });
        }
        if (!isArr(zone.obstacles)) {
            errors.push("zone.obstacles 必须是数组");
        } else {
            zone.obstacles.forEach((obstacle, index) => {
                const path = `zone.obstacles[${index}]`;
                if (!isObject(obstacle)) {
                    errors.push(`${path} 必须是对象`);
                    return;
                }
                if (!isNum(obstacle.x) || !isNum(obstacle.z) || !isNum(obstacle.r) || obstacle.r <= 0) {
                    errors.push(`${path} 需要 x/z/r（r 为正数）`);
                }
                if (obstacle.kind !== "tree" && obstacle.kind !== "rock") {
                    errors.push(`${path}.kind 必须是 tree 或 rock`);
                }
            });
        }
        if (!isArr(zone.spawns)) {
            errors.push("zone.spawns 必须是数组");
        } else {
            zone.spawns.forEach((spawn, index) => {
                const path = `zone.spawns[${index}]`;
                if (!isObject(spawn)) {
                    errors.push(`${path} 必须是对象`);
                    return;
                }
                if (!isStr(spawn.monsterId)) errors.push(`${path}.monsterId 缺失`);
                else if (!monsterIds.has(spawn.monsterId)) {
                    errors.push(`${path}.monsterId 未在 monsters 中定义：${spawn.monsterId}`);
                }
                if (!isNum(spawn.count) || !Number.isInteger(spawn.count) || spawn.count < 1) {
                    errors.push(`${path}.count 必须是 >=1 的整数`);
                }
                if (!isNum(spawn.x) || !isNum(spawn.z)) errors.push(`${path} 坐标必须是数字`);
                if (!isNum(spawn.radius) || spawn.radius <= 0) errors.push(`${path}.radius 必须是正数`);
            });
        }
    }

    // quests：先收集全部 id，再校验引用（允许 prerequisite 指向后面的任务）
    if (!isObject(raw.quests) || !isArr(raw.quests.quests)) {
        errors.push("quests.quests 必须是数组");
    } else {
        raw.quests.quests.forEach((quest, index) => {
            if (!isObject(quest) || !isStr(quest.id)) return;
            if (questIds.has(quest.id)) errors.push(`quests.quests[${index}].id 重复：${quest.id}`);
            else questIds.add(quest.id);
        });
        raw.quests.quests.forEach((quest, index) => {
            const path = `quests.quests[${index}]`;
            if (!isObject(quest)) {
                errors.push(`${path} 必须是对象`);
                return;
            }
            if (!isStr(quest.id)) errors.push(`${path}.id 缺失`);
            if (!isStr(quest.title)) errors.push(`${path}.title 缺失`);
            if (!isStr(quest.giverNpcId)) errors.push(`${path}.giverNpcId 缺失`);
            else if (!npcIds.has(quest.giverNpcId)) {
                errors.push(`${path}.giverNpcId 未在 zone.npcs 中定义：${quest.giverNpcId}`);
            }
            if (quest.prerequisite !== null) {
                if (!isStr(quest.prerequisite)) errors.push(`${path}.prerequisite 必须是 null 或任务 id`);
                else if (!questIds.has(quest.prerequisite)) {
                    errors.push(`${path}.prerequisite 未在 quests 中定义：${quest.prerequisite}`);
                }
            }
            for (const field of ["summary", "acceptText", "progressText", "finishText"]) {
                if (!isStr(quest[field])) errors.push(`${path}.${field} 缺失`);
            }
            if (!isArr(quest.objectives) || quest.objectives.length === 0) {
                errors.push(`${path}.objectives 必须是非空数组`);
            } else {
                quest.objectives.forEach((objective, objIndex) => {
                    const objPath = `${path}.objectives[${objIndex}]`;
                    if (!isObject(objective)) {
                        errors.push(`${objPath} 必须是对象`);
                        return;
                    }
                    if (!isNum(objective.count) || !Number.isInteger(objective.count) || objective.count < 1) {
                        errors.push(`${objPath}.count 必须是 >=1 的整数`);
                    }
                    if (objective.type === "kill") {
                        if (!isStr(objective.monsterId)) errors.push(`${objPath}.monsterId 缺失`);
                        else if (!monsterIds.has(objective.monsterId)) {
                            errors.push(`${objPath}.monsterId 未在 monsters 中定义：${objective.monsterId}`);
                        }
                    } else if (objective.type === "collect") {
                        if (!isStr(objective.itemId)) errors.push(`${objPath}.itemId 缺失`);
                        else if (!itemIds.has(objective.itemId)) {
                            errors.push(`${objPath}.itemId 未在 items 中定义：${objective.itemId}`);
                        }
                    } else {
                        errors.push(`${objPath}.type 必须是 kill 或 collect`);
                    }
                });
            }
            if (!isObject(quest.rewards)) {
                errors.push(`${path}.rewards 必须是对象`);
            } else {
                const rewards = quest.rewards;
                if (!isNum(rewards.exp) || rewards.exp < 0) errors.push(`${path}.rewards.exp 必须是非负数`);
                if (!isArr(rewards.items)) {
                    errors.push(`${path}.rewards.items 必须是数组`);
                } else {
                    rewards.items.forEach((entry, rewardIndex) => {
                        const rPath = `${path}.rewards.items[${rewardIndex}]`;
                        if (!isObject(entry)) {
                            errors.push(`${rPath} 必须是对象`);
                            return;
                        }
                        if (!isStr(entry.itemId)) errors.push(`${rPath}.itemId 缺失`);
                        else if (!itemIds.has(entry.itemId)) {
                            errors.push(`${rPath}.itemId 未在 items 中定义：${entry.itemId}`);
                        }
                        if (!isNum(entry.count) || !Number.isInteger(entry.count) || entry.count < 1) {
                            errors.push(`${rPath}.count 必须是 >=1 的整数`);
                        }
                    });
                }
            }
        });
    }

    return errors;
}

/**
 * 校验并转成 Content 类型。校验失败直接抛出带明细的错误，让问题在启动时暴露。
 * 输入数据来自 JSON.parse，未做任何预处理。
 */
export function parseContent(raw: unknown): Content {
    const errors = validateContent(raw);
    if (errors.length > 0) throw new Error(`内容数据校验失败：\n${errors.join("\n")}`);
    return raw as Content;
}

/** 按 id 取妖物定义；id 缺失属于内容数据错误，直接抛错。 */
export function getMonsterDef(content: Content, id: string): MonsterDef {
    const def = content.monsters.monsters.find((monster) => monster.id === id);
    if (!def) throw new Error(`未知妖物定义：${id}`);
    return def;
}

/** 按 id 取物品定义。 */
export function getItemDef(content: Content, id: string): ItemDef {
    const def = content.items.items.find((item) => item.id === id);
    if (!def) throw new Error(`未知物品定义：${id}`);
    return def;
}

/** 按 id 取任务定义。 */
export function getQuestDef(content: Content, id: string): QuestDef {
    const def = content.quests.quests.find((quest) => quest.id === id);
    if (!def) throw new Error(`未知任务定义：${id}`);
    return def;
}

/** 按 id 取技能定义。 */
export function getSkillDef(content: Content, id: string): SkillDef {
    const def = content.skills.skills.find((skill) => skill.id === id);
    if (!def) throw new Error(`未知技能定义：${id}`);
    return def;
}

/** 按 id 取 NPC 定义。 */
export function getNpcDef(content: Content, id: string): NpcDef {
    const def = content.zone.npcs.find((npc) => npc.id === id);
    if (!def) throw new Error(`未知 NPC 定义：${id}`);
    return def;
}

/** 按索引取境界定义。 */
export function getRealmDef(content: Content, realmIndex: number): RealmDef {
    const def = content.progression.realms[realmIndex];
    if (!def) throw new Error(`未知境界索引：${realmIndex}`);
    return def;
}
