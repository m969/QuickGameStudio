/**
 * kernel · 数值表
 *
 * 定位：不属于剧本本身的常量（节奏、存档）。剧本内容在 `public/data/story.json`，
 *       由剧本编辑器写、游戏读（G-005：工具产物落回游戏工程）。
 * 禁令（TEMPLATE-SPEC §3）：本层不引 three / DOM / Math.random / Date。
 */

/** 内核推进频率（Hz）。client 必须按这个频率喂 step。 */
export const TICK_HZ = 30;

/** 单个内核步的秒数。 */
export const DT = 1 / TICK_HZ;

/** 单帧时间上限（秒）。切标签页回来时 dt 会非常大，调用方需按它钳住。 */
export const MAX_FRAME_DT = 0.05;

/** 打字机速度（字/秒）。到满就停，remaining 为 0 表示整句已显示完。 */
export const TYPE_SPEED = 34;

/** 历史记录保留条数。 */
export const HISTORY_MAX = 60;

/** 存档格式版本。剧本/状态结构改了要加一，旧档会被拒绝而不是崩。 */
export const SAVE_VERSION = 1;

/** 剧本文件的运行时地址（由剧本编辑器写入 public/data/story.json）。 */
export const STORY_URL = "/data/story.json";
