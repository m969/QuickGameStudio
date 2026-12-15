/**
 * kernel · 数值表
 *
 * 定位：仙途副本的全部可调数字。境界、技能、Boss 行为、场地尺寸都在这里。
 * 禁令（TEMPLATE-SPEC §3）：本层不引 three / DOM / Math.random / Date。
 */

/** 内核推进频率（Hz）。联机时服务端也按这个频率跑。 */
export const TICK_HZ = 30;

/** 单个内核步的秒数。 */
export const DT = 1 / TICK_HZ;

/** 单帧时间上限（秒），调用方按它钳住 dt。 */
export const MAX_FRAME_DT = 0.05;

/** 圆形擂台半径（世界单位）。收到 8：角色在竖屏上才够大，同时相机能看全整场。 */
export const ARENA_RADIUS = 8;

/** 一局时限（秒）。超时判失败。 */
export const ROUND_SECONDS = 180;

/** 玩家半径与移动速度。 */
export const PLAYER = { radius: 0.5, speed: 4.6 };

/** Boss 半径、移动速度与贴身伤害（贴身只掉血，不击退）。 */
export const BOSS = { radius: 1.15, speed: 2.4, contactDamage: 6 };

/** 自动普攻：靠得够近就自己挥，0.55s 一次。 */
export const AUTO_ATTACK = { interval: 0.55, range: 2.1, multiplier: 1 };

/** 境界：决定玩家血量与攻击。 */
export interface RealmDef {
    id: string;
    name: string;
    hp: number;
    atk: number;
}

const BASE_REALMS: readonly RealmDef[] = [
    { id: "qi", name: "练气", hp: 300, atk: 20 },
    { id: "zhuji", name: "筑基", hp: 500, atk: 35 },
    { id: "jindan", name: "金丹", hp: 800, atk: 55 },
];

/** 主动技能的形态。 */
export type SkillKind = "line" | "dash" | "circle";

/** 一个主动技能。 */
export interface SkillDef {
    id: string;
    name: string;
    /** 冷却（秒）。 */
    cd: number;
    /** 伤害倍率（× 攻击力）。 */
    multiplier: number;
    kind: SkillKind;
    /** line：前方长度；dash：位移距离；circle：半径。 */
    reach: number;
    /** line / circle 的半角或半径容差。 */
    width?: number;
    /** 冲刺的无敌时间（秒）。 */
    invuln?: number;
}

/**
 * 三个主动技能。
 * 斩 = 稳定输出，御剑 = 位移兼无敌（躲冲撞用），爆发 = 高倍率长 CD。
 */
const BASE_SKILLS: readonly SkillDef[] = [
    { id: "slash", name: "斩", cd: 4, multiplier: 3.5, kind: "line", reach: 3.2, width: 1.1 },
    { id: "dash", name: "御剑", cd: 6, multiplier: 2, kind: "dash", reach: 4, invuln: 0.35 },
    { id: "burst", name: "爆发", cd: 12, multiplier: 8, kind: "circle", reach: 3.2 },
];

/** Boss 的一个技能（第一版只有冲撞）。 */
export interface BossSkillDef {
    id: string;
    /** 冷却（秒）。 */
    cd: number;
    /** 前摇：地面预警亮起的时间（秒）。 */
    warmup: number;
    /** 冲刺持续（秒）。 */
    active: number;
    /** 冲刺距离（世界单位）。 */
    length: number;
    /** 冲刺判定宽度（半宽）。 */
    halfWidth: number;
    damage: number;
    /** 命中后的击退距离。 */
    knockback: number;
    /** 冲刺速度（世界单位/秒），length / active 应大致相等。 */
    speed: number;
}

const BASE_BOSS_SKILLS: readonly BossSkillDef[] = [
    {
        id: "charge",
        cd: 8,
        warmup: 1,
        active: 0.75,
        length: 7,
        halfWidth: 1.1,
        damage: 60,
        knockback: 2.2,
        speed: 12,
    },
];

/** Boss 属性（第一版单机，血量不按人数缩放；联机时由 server 乘系数）。 */
const BASE_BOSS_STATS = { hp: 6000, recover: 0.9 };

/** 一次命中产生的特效火花数量。 */
export const SPARKS_PER_HIT = 4;

/**
 * 可调数值的可变副本。
 *
 * 为什么不直接用上面的默认值：TuningEditor 会把调参结果写成
 * `public/data/tuning.json`，游戏启动时读它并覆盖这里的字段。
 * 用 `let` + 对象拷贝（而不是改 readonly 常量），是因为 `import { SKILLS }` 是 live binding——
 * 重新赋值后 rules/world 里的引用会立刻看到新值，不必改任何调用点。
 */
export let REALMS: readonly RealmDef[] = BASE_REALMS.map((item) => ({ ...item }));
export let SKILLS: SkillDef[] = BASE_SKILLS.map((item) => ({ ...item }));
export let BOSS_SKILLS: BossSkillDef[] = BASE_BOSS_SKILLS.map((item) => ({ ...item }));
export let BOSS_STATS = { ...BASE_BOSS_STATS };

/** 调参文件的结构：只允许覆盖数值，不允许增删条目或改字符串 id。 */
export interface Tuning {
    realms?: Array<Partial<RealmDef>>;
    skills?: Array<Partial<SkillDef>>;
    boss?: Partial<typeof BASE_BOSS_STATS>;
    bossSkill?: Array<Partial<BossSkillDef>>;
}

/**
 * 应用一份调参。只覆盖传进来的字段，缺省保留默认值；
 * 条目数不匹配时按较短的长度截断（防止旧版调参文件把表撑坏）。
 */
export function applyTuning(tuning: Tuning): void {
    if (tuning.realms) {
        REALMS = BASE_REALMS.map((base, index) => ({ ...base, ...(tuning.realms?.[index] ?? {}) }));
    }
    if (tuning.skills) {
        SKILLS = BASE_SKILLS.map((base, index) => ({ ...base, ...(tuning.skills?.[index] ?? {}) }));
    }
    if (tuning.bossSkill) {
        BOSS_SKILLS = BASE_BOSS_SKILLS.map((base, index) => ({ ...base, ...(tuning.bossSkill?.[index] ?? {}) }));
    }
    if (tuning.boss) {
        BOSS_STATS = { ...BASE_BOSS_STATS, ...tuning.boss };
    }
}

/** 导出当前生效的数值（编辑器读它做"初始值"）。 */
export function currentTuning(): Tuning {
    return {
        realms: REALMS.map((item) => ({ ...item })),
        skills: SKILLS.map((item) => ({ ...item })),
        boss: { ...BOSS_STATS },
        bossSkill: BOSS_SKILLS.map((item) => ({ ...item })),
    };
}
