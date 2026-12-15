/**
 * present · 表现层
 *
 * 定位：把编辑快照加工成渲染层能直接用的视图数据。
 *       表单结构直接来自 kernel 的字段表——present 只负责把当前值填进去，
 *       所以"界面上有哪些字段"不需要在渲染层再抄一遍。
 */
import { SECTIONS, readPath, type WorldConfigDocument } from "../kernel/index.ts";

/** 一个输入框的视图数据。 */
export interface FieldView {
    path: string;
    label: string;
    kind: "number" | "text" | "code";
    step: number;
    min: number;
    max: number;
    /** 当前值（数字或字符串）。 */
    value: number | string;
    /** 值超出了 schema 区间（只用于立刻染色，真正拦截仍靠保存时的校验）。 */
    invalid: boolean;
}

/** 一个配置小节。 */
export interface SectionView {
    id: string;
    title: string;
    fields: FieldView[];
}

/** 地图预览需要的几何。 */
export interface MapView {
    mapWidth: number;
    mapDepth: number;
    respawnX: number;
    respawnZ: number;
    monsterX: number;
    monsterZ: number;
    /** 几何是否可用（尺寸/坐标都是有限正数）。 */
    valid: boolean;
}

/** 交给渲染层的完整视图数据。 */
export interface ViewModel {
    loaded: boolean;
    sections: SectionView[];
    map: MapView | null;
    /** 顶栏/头部显示用的配置名与 id。 */
    name: string;
    id: string;
    /** 地图预览标题（跟随 draft 名字）。 */
    previewName: string;
    activeSection: string;
    dirty: boolean;
    busy: null | "save" | "export";
    status: { kind: "ok" | "error"; text: string } | null;
    /** 底部说明里的尺寸文案。 */
    sizeText: string;
}

export class Presenter {
    /**
     * 生成视图数据。
     * @param cur 编辑快照
     */
    frame(cur: {
        draft: WorldConfigDocument | null;
        loaded: boolean;
        dirty: boolean;
        busy: null | "save" | "export";
        status: { kind: "ok" | "error"; text: string } | null;
        activeSection: string;
    }): ViewModel {
        const draft = cur.draft;

        if (!draft) {
            return {
                loaded: cur.loaded,
                sections: [],
                map: null,
                name: "",
                id: "",
                previewName: "",
                activeSection: cur.activeSection,
                dirty: cur.dirty,
                busy: cur.busy,
                status: cur.status,
                sizeText: "",
            };
        }

        const sections: SectionView[] = SECTIONS.map((section) => ({
            id: section.id,
            title: section.title,
            fields: section.fields.map((field) => {
                const value = readPath(draft, field.path);
                const invalid =
                    field.kind === "number" &&
                    (typeof value !== "number" ||
                        !Number.isFinite(value) ||
                        value < (field.min ?? -Infinity) ||
                        value > (field.max ?? Infinity));

                return {
                    path: field.path,
                    label: field.label,
                    kind: field.kind,
                    step: field.step ?? 1,
                    min: field.min ?? 0,
                    max: field.max ?? 0,
                    value,
                    invalid,
                };
            }),
        }));

        const map = buildMap(draft);

        return {
            loaded: cur.loaded,
            sections,
            map,
            name: draft.name,
            id: draft.id,
            previewName: draft.name,
            activeSection: cur.activeSection,
            dirty: cur.dirty,
            busy: cur.busy,
            status: cur.status,
            sizeText: `${draft.world.mapWidth} × ${draft.world.mapDepth} 米`,
        };
    }
}

/**
 * 地图几何：尺寸与两个坐标点。
 * 任一不是有限数（比如输入框被清空）就标为不可用——3D 层据此显示提示而不是画一张坏地图。
 */
function buildMap(draft: WorldConfigDocument): MapView {
    const { mapWidth, mapDepth, respawnPoint } = draft.world;
    const { position } = draft.monster;
    const numbers = [mapWidth, mapDepth, respawnPoint.x, respawnPoint.z, position.x, position.z];

    return {
        mapWidth,
        mapDepth,
        respawnX: respawnPoint.x,
        respawnZ: respawnPoint.z,
        monsterX: position.x,
        monsterZ: position.z,
        valid: numbers.every((value) => Number.isFinite(value)) && mapWidth > 0 && mapDepth > 0,
    };
}
