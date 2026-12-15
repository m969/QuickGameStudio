/**
 * kernel · 数值表
 *
 * 定位：玩法骨架里与内容数据无关的常量统一落在这里。具体内容（妖物、任务、物品、技能）
 *       全部来自 public/data/*.json，不在本文件写死（README 的数据驱动决定）。
 *
 * 禁令（TEMPLATE-SPEC §3）：本层不引 three / DOM / Math.random / Date。
 */

/** 内核推进频率（Hz）。client 与 server 都必须按这个频率喂 step。 */
export const TICK_HZ = 30;

/** 单个内核步的秒数，等于 1 / TICK_HZ。 */
export const DT = 1 / TICK_HZ;

/** 单帧时间上限（秒）。切标签页回来时 dt 会非常大，调用方需按它钳住。 */
export const MAX_FRAME_DT = 0.05;

/** 每推进多少 tick 服务端广播一次快照：30 Hz 模拟 → 15 Hz 快照。 */
export const SNAPSHOT_EVERY = 2;

/** 玩家移动速度（世界单位/秒）。 */
export const PLAYER_SPEED = 6.5;

/** 玩家碰撞半径（世界单位）。 */
export const PLAYER_RADIUS = 0.45;

/** 自动普攻间隔（秒）与射程（世界单位）。 */
export const PLAYER_ATTACK_INTERVAL = 1.1;
export const PLAYER_ATTACK_RANGE = 2.4;

/** 与 NPC 交谈 / 交付任务的最大距离。 */
export const INTERACT_RANGE = 4.2;

/** 走到掉落物多近会自动拾取。 */
export const PICKUP_RADIUS = 1.4;

/** 掉落物保留时间（秒），到期自动消失，避免地面无限堆积。 */
export const DROP_LIFETIME = 120;

/** 玩家陨落后的复活等待时间（秒）。 */
export const RESPAWN_DELAY = 3;

/** 脱战多久后开始回复生命（秒）。 */
export const PLAYER_REGEN_DELAY = 4;

/** 脱战回复速度：每秒回复最大生命的比例。 */
export const PLAYER_REGEN_RATE = 0.05;

/** 服务端下发快照的观察半径（世界单位）：超出该半径的实体不下发给该玩家（AOI 裁剪）。 */
export const AOI_RADIUS = 38;

/** 事件广播的额外距离余量：比 AOI 稍大，避免刚进视野看不到技能飘字。 */
export const EVENT_RADIUS_MARGIN = 12;

/** 玩家名最大长度。 */
export const MAX_NAME_LENGTH = 12;

/** 每个连接每秒允许的意图 POST 上限，超出返回 429。 */
export const MAX_INPUTS_PER_SECOND = 50;

/** 校验玩家 id 合法（同时用于存档文件名，禁止路径分隔符等字符）。 */
export const PLAYER_ID_PATTERN = /^[a-zA-Z0-9_-]{4,40}$/;
