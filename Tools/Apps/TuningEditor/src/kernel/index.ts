/**
 * kernel · 层入口
 *
 * 定位：下层对上层的唯一出口。上层只 import 本文件，不深入层内模块。
 *
 * 契约（沿用游戏模板的六个入口）：createWorld / applyIntent / step / snapshot /
 * hashState，外加编辑器专用的 toTuning / loadTuning（读写游戏工程的那份 JSON）。
 */
export { createWorld, toTuning, loadTuning, readPath, writePath, type FieldDef, type FieldState, type World } from "./world.ts";
export type { Intent } from "./world.ts";
export { applyIntent, step, snapshot, hashState, quantize } from "./rules.ts";
