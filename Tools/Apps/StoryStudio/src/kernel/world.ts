/**
 * kernel · 编辑器状态
 *
 * 定位：剧本编辑器自己的状态——草稿剧本、选中的节点、脏标记、校验报告、试玩世界。
 *       纯数据 + 纯函数；试玩世界直接复用**游戏工程的内核**（@game-kernel），
 *       所以预览里跑出来的结果和游戏里一模一样。
 */
import { createWorld, type Story, type StoryReport, type World as GameWorld } from "@game-kernel/index.ts";

/** 一条提示。 */
export interface StatusMessage {
    kind: "ok" | "error";
    text: string;
}

/** 编辑器状态。 */
export interface EditorState {
    /** 草稿剧本（编辑中；保存前游戏工程里的文件不变）。 */
    story: Story | null;
    selectedId: string | null;
    dirty: boolean;
    busy: null | "load" | "save";
    status: StatusMessage | null;
    /** 草稿的校验报告（空 = 通过）。 */
    report: StoryReport;
    /** 试玩世界：由游戏内核驱动。 */
    preview: GameWorld;
    /** 试玩世界是否已注入剧本。 */
    previewReady: boolean;
    /** 表现时钟（驱动的只有动画类的东西）。 */
    time: number;
}

export function createEditorState(): EditorState {
    return {
        story: null,
        selectedId: null,
        dirty: false,
        busy: null,
        status: null,
        report: { errors: [], warnings: [] },
        preview: createWorld(),
        previewReady: false,
        time: 0,
    };
}
