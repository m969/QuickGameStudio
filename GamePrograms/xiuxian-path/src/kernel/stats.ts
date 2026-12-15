/**
 * kernel · 属性推导
 *
 * 定位：**唯一**把"境界基础属性 + 装备加成"算成最终属性的地方。
 *       铁律：战斗、修炼、界面显示都只读 world.stats（派生缓存），绝不读 base 参与运算。
 *
 * 为什么不逐步加减：换装、卸装、突破、读档四条路径都会改来源，
 * 逐步 += / -= 迟早漂（island-tycoon 的 rating / homes 就是同一个教训）。
 */
import { REALMS, type Stats } from "./config.ts";
import { equipBonus } from "./items.ts";
import type { World } from "./world.ts";

/** 境界的基础属性（不含装备）。 */
export function baseStats(realmIndex: number): Stats {
    const realm = REALMS[Math.min(Math.max(realmIndex, 0), REALMS.length - 1)];
    return { ...realm.base };
}

/**
 * 重算并写回 world.stats。
 * 突破后气血上限会涨：这里按"上限涨多少，当前血就补多少"处理，
 * 这样突破既能当治疗，也不会出现 hp > maxHp 的非法状态。
 */
export function recomputeStats(world: World): void {
    const base = baseStats(world.player.realmIndex);
    const bonus = equipBonus(world);
    const previousMax = world.stats?.maxHp ?? base.maxHp;

    const stats: Stats = {
        maxHp: base.maxHp + (bonus.maxHp ?? 0),
        atk: base.atk + (bonus.atk ?? 0),
        def: base.def + (bonus.def ?? 0),
        cultSpeed: base.cultSpeed + (bonus.cultSpeed ?? 0),
    };

    const gained = stats.maxHp - previousMax;
    world.stats = stats;

    if (gained > 0) world.player.hp += gained;
    world.player.hp = clamp(world.player.hp, 0, stats.maxHp);
}

/** 伤害计算：攻击减防御，保底 1 点，暴击按 rng 判定（调用方传入）。 */
export function damageAgainst(atk: number, def: number, crit: boolean): number {
    const raw = atk - def * 0.6;
    const base = Math.max(1, Math.round(raw));
    return crit ? Math.round(base * 1.8) : base;
}

/** 属性面板要显示的三列：基础 / 装备加成 / 最终。 */
export interface StatsBreakdown {
    base: Stats;
    bonus: Partial<Stats>;
    final: Stats;
}

/** 生成属性面板数据（纯读数，不改世界）。 */
export function statsBreakdown(world: World): StatsBreakdown {
    return {
        base: baseStats(world.player.realmIndex),
        bonus: equipBonus(world),
        final: { ...world.stats },
    };
}

function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}
