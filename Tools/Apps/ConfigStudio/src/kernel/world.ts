/**
 * kernel · 编辑世界
 *
 * 定位：ConfigStudio 的状态——配置、draft、脏标记、当前小节、状态消息。
 *       纯数据 + 纯函数，可 JSON 往返，不碰 IO。
 */
import { cloneConfig, type WorldConfigDocument } from "./model.ts";

/** 一条提示。 */
export interface StatusMessage {
    kind: "ok" | "error";
    text: string;
}

/** 编辑世界。 */
export interface World {
    /** 磁盘上的配置（上次读/存的样子）。 */
    config: WorldConfigDocument | null;
    /** 正在编辑的副本。 */
    draft: WorldConfigDocument | null;
    loaded: boolean;
    dirty: boolean;
    busy: null | "save" | "export";
    status: StatusMessage | null;
    /** 侧栏导航高亮的那个小节。 */
    activeSection: string;
    /** 表现时钟（只驱动地图标记的呼吸感，不参与配置逻辑）。 */
    time: number;
    ticks: number;
}

export function createWorld(): World {
    return {
        config: null,
        draft: null,
        loaded: false,
        dirty: false,
        busy: null,
        status: null,
        activeSection: "world",
        time: 0,
        ticks: 0,
    };
}

/** 读数进来：draft 是副本，改它不影响 config。 */
export function setConfig(world: World, config: WorldConfigDocument): void {
    world.config = config;
    world.draft = cloneConfig(config);
    world.loaded = true;
    world.dirty = false;
}

/** 保存成功后把 draft 提升为基准。 */
export function commit(world: World, config: WorldConfigDocument): void {
    world.config = config;
    world.draft = cloneConfig(config);
    world.dirty = false;
}
