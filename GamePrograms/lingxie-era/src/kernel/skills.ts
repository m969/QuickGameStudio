/**
 * kernel · 境界、属性与灵械技能解析
 *
 * 定位：根据玩家境界与已装配灵械，算出派生属性与三个技能槽的最终形态。
 *       rules.ts 用它结算技能，present 用它生成 HUD 技能名/冷却/描述，双方共用同一份口径。
 * 禁令：不引 three / DOM / Math.random / Date。
 */
import { REALMS, SKILLS, TIDE, type RealmDef } from "./config.ts";
import type { World, PlayerState } from "./world.ts";

/** 技能最终形态（已应用灵械改造与过载被动）。 */
export interface SkillSpec {
    index: 0 | 1 | 2;
    key: "1" | "2" | "3";
    id: "sword" | "thunder" | "heal";
    name: string;
    description: string;
    /** 实际冷却时间（已过载修正）。 */
    cooldown: number;
    /** 施法/索敌距离；治疗为 0。 */
    range: number;
    /** 结算形态。 */
    kind: "sword" | "rail" | "swarm" | "thunder" | "chain" | "heal";
    /** 伤害倍率（乘以玩家攻击力）。 */
    damageMult: number;
    /** 治疗比例（最大生命）。 */
    healRatio: number;
    /** 护盾比例（最大生命）；0 表示不产生护盾。 */
    shieldRatio: number;
    /** 护盾持续秒数。 */
    shieldSeconds: number;
    /** 链式雷网最多弹射的目标数。 */
    chainTargets: number;
}

/** 按等级取境界定义，越界时夹到合法范围。 */
export function realmFor(level: number): RealmDef {
    const index = Math.min(Math.max(Math.floor(level), 0), REALMS.length - 1);
    return REALMS[index];
}

/** 当前最大生命。 */
export function playerMaxHp(player: PlayerState): number {
    return realmFor(player.realm).maxHp;
}

/** 当前攻击力。 */
export function playerAttack(player: PlayerState): number {
    return realmFor(player.realm).attack;
}

/** 是否装配了某个灵械。 */
export function hasModule(player: PlayerState, moduleId: string): boolean {
    return player.equipped.includes(moduleId);
}

/**
 * 解析某个技能槽的最终形态。
 * 同名槽位只允许装一件灵械（装备校验在 applyIntent 的 toggleModule 里做），所以这里顺序判断即可。
 */
export function resolveSkill(player: PlayerState, index: 0 | 1 | 2): SkillSpec {
    const base = SKILLS[index];
    const overclock = hasModule(player, "overclock");
    const cdMul = overclock ? 0.8 : 1;
    const dmgMul = overclock ? 1.15 : 1;

    const spec: SkillSpec = {
        index,
        key: base.key,
        id: base.id,
        name: base.name,
        description: base.description,
        cooldown: Math.round(base.cooldown * cdMul * 100) / 100,
        range: base.range,
        kind: base.id === "sword" ? "sword" : base.id === "thunder" ? "thunder" : "heal",
        damageMult: base.id === "sword" ? 1 : base.id === "thunder" ? 1.5 : 0,
        healRatio: base.id === "heal" ? 0.38 : 0,
        shieldRatio: 0,
        shieldSeconds: 0,
        chainTargets: 0,
    };

    if (index === 0) {
        spec.damageMult = 1 * dmgMul;
        if (hasModule(player, "rail-coil")) {
            spec.kind = "rail";
            spec.name = "磁轨飞剑";
            spec.description = "磁轨飞剑：直线贯穿路径上的敌人，造成 135% 攻击伤害";
            spec.damageMult = 1.35 * dmgMul;
        } else if (hasModule(player, "swarm-crate")) {
            spec.kind = "swarm";
            spec.name = "子母追魂剑";
            spec.description = "子母追魂剑：发射 3 枚追踪飞剑，每枚造成 60% 攻击伤害";
            spec.damageMult = 0.6 * dmgMul;
        }
    } else if (index === 1) {
        spec.damageMult = 1.5 * dmgMul;
        if (hasModule(player, "capacitor")) {
            spec.kind = "chain";
            spec.name = "链式雷网";
            spec.description = "链式雷网：在至多 4 个目标间弹射，每个目标受到 95% 攻击伤害";
            spec.damageMult = 0.95 * dmgMul;
            spec.chainTargets = 4;
        }
    } else {
        spec.healRatio = 0.38;
        if (hasModule(player, "nano-pod")) {
            spec.name = "纳米修复场";
            spec.description = "纳米修复场：回复 60% 生命，并附加 30% 生命护盾（8 秒）";
            spec.healRatio = 0.6;
            spec.shieldRatio = 0.3;
            spec.shieldSeconds = 8;
        }
    }

    return spec;
}

/** 当前境界进度比例 0..1，供 HUD 画经验条；满境界恒为 1。 */
export function expRatio(player: PlayerState): number {
    const def = realmFor(player.realm);
    if (def.expToNext === null) return 1;
    return Math.min(Math.max(player.exp / def.expToNext, 0), 1);
}

/**
 * 给玩家增加修为，逐级处理突破。
 * 突破时回满生命、清空护盾，并产出金色日志与升级光环事件（表现层消费）。
 */
export function grantExp(world: World, player: PlayerState, amount: number): void {
    let remaining = Math.max(0, Math.floor(amount));
    if (remaining <= 0) return;

    while (remaining > 0) {
        const current = realmFor(player.realm);
        if (current.expToNext === null) {
            // 当前版本最高境界：不再累计进度。
            player.exp = 0;
            return;
        }

        const need = current.expToNext - player.exp;
        if (remaining < need) {
            player.exp += remaining;
            return;
        }

        remaining -= need;
        player.realm = Math.min(player.realm + 1, REALMS.length - 1);
        player.exp = 0;
        const next = realmFor(player.realm);
        player.hp = next.maxHp;
        player.shield = 0;
        player.shieldTime = 0;

        world.events.push({
            type: "log",
            playerId: player.id,
            tone: "gold",
            text: `${player.name} 突破至 ${next.name}！`,
        });
        world.events.push({ type: "ring", x: player.x, z: player.z, kind: "levelup" });
    }
}

/** 给全部在线玩家发讨伐陨星傀的参与奖励；没有贡献的玩家不发（击杀者额外加成）。 */
export function rewardBossContributors(world: World, killerId: string | null): void {
    const contributions = world.tide.contributions;
    for (const player of Object.values(world.players)) {
        const contribution = contributions[player.id];
        const hasContribution = contribution !== undefined && contribution > 0;
        if (!hasContribution && player.id !== killerId) continue;
        const bonus = player.id === killerId ? TIDE.bossKillBonusExp : 0;
        const coreBonus = player.id === killerId ? TIDE.bossKillBonusCores : 0;
        const cores = TIDE.bossRewardCores + coreBonus;
        player.cores += cores;
        grantExp(world, player, TIDE.bossRewardExp + bonus);
        world.events.push({
            type: "log",
            playerId: player.id,
            tone: "gold",
            text: `讨伐陨星傀奖励：修为 +${TIDE.bossRewardExp + bonus}，灵械核心 +${cores}`,
        });
    }
}
