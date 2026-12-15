/**
 * present · 表现层
 *
 * 定位：把编辑快照加工成渲染层能直接用的视图数据——列表项、检查器表单结构、
 *       工具栏状态、预览用到的模型地址与展示变换。纯数据变换，不碰 DOM / three。
 *
 * 与 TuningEditor 同构：那边 render 只有 hud；这边 render 有 scene（3D 预览）+ hud（表单），
 * 所以 present 同时产出"3D 预览需要的信息"和"界面需要的信息"。
 */
import { KIND_LABELS, type AssetDocument, type Vector3 } from "../kernel/index.ts";

/** 列表里的一行。 */
export interface ListRowView {
    id: string;
    name: string;
    type: "character" | "weapon";
    typeLabel: string;
    hasModel: boolean;
    selected: boolean;
}

/** 检查器里的一组向量输入（位置 / 旋转 / 缩放）。 */
export interface VectorGroupView {
    field: keyof AssetDocument["preview"]["displayTransform"];
    label: string;
    step: number;
    axes: Array<{ axis: keyof Vector3; label: string; value: number }>;
}

/** 检查器表单（draft 为空时整个为 null）。 */
export interface InspectorView {
    name: string;
    id: string;
    tagsText: string;
    modelPath: string | null;
    pose: string;
    typeLabel: string;
    vectors: VectorGroupView[];
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    loaded: boolean;
    rows: ListRowView[];
    filter: AssetDocument["type"] | "all";
    search: string;
    inspector: InspectorView | null;
    dirty: boolean;
    busy: null | "upload" | "save" | "export";
    status: { kind: "ok" | "error"; text: string } | null;
    /** 3D 预览：模型地址（null = 程序化占位）。 */
    modelUrl: string | null;
    /** 3D 预览：要应用在模型上的展示变换。 */
    transform: AssetDocument["preview"]["displayTransform"] | null;
    /** 预览标题里的资源名。 */
    previewName: string;
}

const VECTOR_LABELS: Array<{ field: VectorGroupView["field"]; label: string; step: number }> = [
    { field: "position", label: "位置", step: 0.1 },
    { field: "rotationDeg", label: "旋转 °", step: 5 },
    { field: "scale", label: "缩放", step: 0.05 },
];

const AXES: Array<{ axis: keyof Vector3; label: string }> = [
    { axis: "x", label: "X" },
    { axis: "y", label: "Y" },
    { axis: "z", label: "Z" },
];

export class Presenter {
    /**
     * 生成视图数据。
     * @param cur 编辑快照
     */
    frame(cur: {
        assets: AssetDocument[];
        selectedId: string | null;
        draft: AssetDocument | null;
        filter: AssetDocument["type"] | "all";
        search: string;
        loaded: boolean;
        dirty: boolean;
        busy: null | "upload" | "save" | "export";
        status: { kind: "ok" | "error"; text: string } | null;
        modelUrl: string | null;
    }): ViewModel {
        const keyword = cur.search.trim().toLowerCase();

        const rows: ListRowView[] = cur.assets
            .filter((asset) => {
                if (cur.filter !== "all" && asset.type !== cur.filter) return false;
                if (!keyword) return true;
                return (
                    asset.name.toLowerCase().includes(keyword) ||
                    asset.id.toLowerCase().includes(keyword) ||
                    asset.tags.some((tag) => tag.toLowerCase().includes(keyword))
                );
            })
            .map((asset) => ({
                id: asset.id,
                name: asset.name,
                type: asset.type,
                typeLabel: KIND_LABELS[asset.type],
                hasModel: asset.model !== null,
                selected: asset.id === cur.selectedId,
            }));

        const draft = cur.draft;

        return {
            loaded: cur.loaded,
            rows,
            filter: cur.filter,
            search: cur.search,
            inspector: draft
                ? {
                      name: draft.name,
                      id: draft.id,
                      tagsText: draft.tags.join(", "),
                      modelPath: draft.model,
                      pose: draft.preview.pose,
                      typeLabel: KIND_LABELS[draft.type],
                      vectors: VECTOR_LABELS.map(({ field, label, step }) => ({
                          field,
                          label,
                          step,
                          axes: AXES.map(({ axis, label: axisLabel }) => ({
                              axis,
                              label: axisLabel,
                              value: draft.preview.displayTransform[field][axis],
                          })),
                      })),
                  }
                : null,
            dirty: cur.dirty,
            busy: cur.busy,
            status: cur.status,
            modelUrl: cur.modelUrl,
            transform: draft ? draft.preview.displayTransform : null,
            previewName: draft?.name ?? "未选择资源",
        };
    }
}
