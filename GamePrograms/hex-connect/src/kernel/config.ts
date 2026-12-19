/**
 * kernel · 常量与配置
 *
 * 定位：棋盘尺寸、棋子颜色、AI 难度等静态配置的唯一落点。
 * 禁令（TEMPLATE-SPEC §3）：本层不引 three / DOM / Math.random / Date / async。
 */

/** 内核推进频率（Hz）。回合制游戏不靠它驱动逻辑，但保留模板固定步长契约。 */
export const TICK_HZ = 30;

/** 单个内核步的秒数。 */
export const DT = 1 / TICK_HZ;

/** 单帧时间上限（秒），调用方钳住切标签页回来的大 dt。 */
export const MAX_FRAME_DT = 0.05;

/** 格子状态：0 空、1 黑、2 白。 */
export const EMPTY = 0;
export const BLACK = 1;
export const WHITE = 2;

/** 棋子颜色。 */
export type PlayerColor = 1 | 2;

/** 可选棋盘尺寸（菱形 n×n 六边形棋盘）。 */
export const BOARD_SIZES = [7, 9, 11, 13] as const;

/** 默认棋盘尺寸（经典标准 11×11）。 */
export const DEFAULT_BOARD_SIZE = 11;

/** 玩家显示名最大长度。 */
export const MAX_NAME_LENGTH = 12;

/** 房间码允许的字符：字母数字，长度 3~12（服务端校验前统一转大写）。 */
export const ROOM_CODE_PATTERN = /^[A-Z0-9]{3,12}$/;

/** 玩家会话 id 允许的字符（浏览器 localStorage 里生成的 16 位十六进制）。 */
export const PLAYER_ID_PATTERN = /^[a-z0-9_-]{4,32}$/i;

/** AI 难度。 */
export const AI_DIFFICULTIES = ["easy", "normal", "hard"] as const;
export type AiDifficulty = (typeof AI_DIFFICULTIES)[number];

/** 把任意数字收敛成允许的棋盘尺寸；非法值回退默认 11×11。 */
export function normalizeBoardSize(value: number): number {
    const rounded = Math.floor(value);
    return (BOARD_SIZES as readonly number[]).includes(rounded) ? rounded : DEFAULT_BOARD_SIZE;
}

/** 取反色：黑 ↔ 白。 */
export function oppositeColor(color: PlayerColor): PlayerColor {
    return color === BLACK ? WHITE : BLACK;
}

/** 颜色中文名。 */
export function colorName(color: PlayerColor): string {
    return color === BLACK ? "黑方" : "白方";
}
