/**
 * kernel · 编辑世界
 *
 * 定位：AssetStudio 的"状态"——资源列表、当前选中、正在编辑的 draft、搜索与筛选、
 *       以及一条状态消息。与游戏内核同构：纯数据 + 纯函数、可 JSON 往返、不碰 IO。
 *
 * 谁改它：只通过 rules 里的 applyIntent（界面把操作翻成意图）。
 * 谁读它：present 的 frame() 生成视图数据。
 */
import { cloneDocument, emptyDocument, type AssetDocument, type AssetKind } from "./model.ts";

/** 列表筛选：全部 / 只看角色 / 只看武器。 */
export type AssetFilter = "all" | AssetKind;

/** 一条提示（成功或错误），由界面显示后清除。 */
export interface StatusMessage {
    kind: "ok" | "error";
    text: string;
}

/** 编辑世界。 */
export interface World {
    /** 全量资源（来自 GET /api/catalog）。 */
    assets: AssetDocument[];
    /** 当前选中的资源 id。 */
    selectedId: string | null;
    /** 正在编辑的副本；保存成功后用它覆盖列表里的项。 */
    draft: AssetDocument | null;
    filter: AssetFilter;
    search: string;
    /** 数据是否已读进来（首次加载完成）。 */
    loaded: boolean;
    /** 是否有未保存改动。 */
    dirty: boolean;
    /** 正在进行的耗时操作（上传 / 保存 / 导出），界面据此禁用按钮。 */
    busy: null | "upload" | "save" | "export";
    status: StatusMessage | null;
    /** 预览用的 GLB 地址（模型变了才换，避免每帧重载）。 */
    modelUrl: string | null;
    /** 表现时钟（只驱动预览旋转之类，不参与编辑逻辑）。 */
    time: number;
    ticks: number;
}

/** 创建空世界。 */
export function createWorld(): World {
    return {
        assets: [],
        selectedId: null,
        draft: null,
        filter: "all",
        search: "",
        loaded: false,
        dirty: false,
        busy: null,
        status: null,
        modelUrl: null,
        time: 0,
        ticks: 0,
    };
}

/** 列表里可见的资源：按筛选与搜索词过滤。 */
export function visibleAssets(world: World): AssetDocument[] {
    const keyword = world.search.trim().toLowerCase();

    return world.assets.filter((asset) => {
        if (world.filter !== "all" && asset.type !== world.filter) return false;
        if (!keyword) return true;
        return (
            asset.name.toLowerCase().includes(keyword) ||
            asset.id.toLowerCase().includes(keyword) ||
            asset.tags.some((tag) => tag.toLowerCase().includes(keyword))
        );
    });
}

/**
 * 选中一份资源：把列表项深拷贝成 draft，避免直接改列表里的对象。
 * 同时根据 model 字段决定预览地址（null 表示用程序化占位）。
 */
export function selectAsset(world: World, id: string | null): void {
    if (id === null) {
        world.selectedId = null;
        world.draft = null;
        world.modelUrl = null;
        world.dirty = false;
        return;
    }

    const asset = world.assets.find((item) => item.id === id);
    if (!asset) return;

    world.selectedId = id;
    world.draft = cloneDocument(asset);
    world.modelUrl = asset.model ? `/api/models/${encodeURIComponent(id)}?v=${Date.now()}` : null;
    world.dirty = false;
}

/** 用服务端返回的资源列表填充世界（首次加载或重读）。 */
export function setCatalog(world: World, assets: AssetDocument[]): void {
    world.assets = assets.map((asset) => ({ ...asset }));
    world.loaded = true;

    // 尽量保持原来的选中；选中的资源没了就清空。
    if (world.selectedId && !world.assets.some((asset) => asset.id === world.selectedId)) {
        selectAsset(world, null);
    }
}

/** 用新文档覆盖列表里的同 id 项。 */
export function replaceAsset(world: World, document: AssetDocument): void {
    const index = world.assets.findIndex((asset) => asset.id === document.id);
    if (index >= 0) world.assets[index] = { ...document };
    else world.assets.push({ ...document });
}

/** 空白资源（占位，供将来新建用）。 */
export function draftEmpty(id: string): AssetDocument {
    return emptyDocument(id);
}
