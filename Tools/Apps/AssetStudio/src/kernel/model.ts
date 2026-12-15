/**
 * kernel · 资源数据模型与校验
 *
 * 定位：AssetStudio 编辑的那份 JSON 的**唯一规格**。纯数据 + 纯函数，
 *       不碰 node / DOM / three —— 所以前端表单与服务端写盘可以共用同一份校验，
 *       不会出现"界面允许、写盘被拒"这种两套规则。
 */

/** 资源类型。 */
export type AssetKind = "character" | "weapon";

/** 三维向量（位置/旋转/缩放共用）。 */
export interface Vector3 {
    x: number;
    y: number;
    z: number;
}

/** 一份资源文档。 */
export interface AssetDocument {
    schemaVersion: 1;
    id: string;
    type: AssetKind;
    name: string;
    tags: string[];
    /** GLB 相对路径；null = 使用程序化占位预览。 */
    model: string | null;
    preview: {
        camera: string;
        pose: string;
        displayTransform: {
            position: Vector3;
            rotationDeg: Vector3;
            scale: Vector3;
        };
    };
}

/** 校验失败。服务端据此回 400，前端据此在表单旁提示。 */
export class ValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ValidationError";
    }
}

/** 资源 ID 规则：`character.xxx` / `weapon.xxx`。 */
export const ASSET_ID_PATTERN = /^(character|weapon)\.[a-z0-9][a-z0-9._-]{0,80}$/i;

/** 界面分组的类型标签。 */
export const KIND_LABELS: Record<AssetKind, string> = {
    character: "角色",
    weapon: "武器",
};

/** 一份空白资源文档：新建/占位用。 */
export function emptyDocument(id: string): AssetDocument {
    const type: AssetKind = id.startsWith("weapon.") ? "weapon" : "character";
    return {
        schemaVersion: 1,
        id,
        type,
        name: id,
        tags: [],
        model: null,
        preview: {
            camera: "front",
            pose: "idle",
            displayTransform: {
                position: { x: 0, y: 0, z: 0 },
                rotationDeg: { x: 0, y: 0, z: 0 },
                scale: { x: 1, y: 1, z: 1 },
            },
        },
    };
}

/** 是不是一个普通 JSON 对象（数组与 null 不算）。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 三维向量：有限数、在允许范围内；scale 不允许 0（会把模型压成看不见）。 */
function validateVector(value: unknown, label: string, positive = false): Vector3 {
    if (!isRecord(value)) throw new ValidationError(`${label} 必须是 {x,y,z} 对象`);

    const axes = ["x", "y", "z"] as const;
    const result = { x: 0, y: 0, z: 0 };

    for (const axis of axes) {
        const raw = value[axis];
        if (typeof raw !== "number" || !Number.isFinite(raw)) {
            throw new ValidationError(`${label}.${axis} 必须是有限数字`);
        }
        if (positive ? raw <= 0 || raw > 100 : Math.abs(raw) > 3600) {
            throw new ValidationError(positive ? `${label}.${axis} 必须在 (0, 100] 之间` : `${label}.${axis} 超出允许范围`);
        }
        result[axis] = raw;
    }

    return result;
}

/**
 * 校验并规整一份资源文档。
 * @param value      待校验的原始 JSON
 * @param expectedId 请求路径里的 id（必须与文档内 id 一致，防止改错文件）
 */
export function validateAssetDocument(value: unknown, expectedId: string): AssetDocument {
    if (!isRecord(value)) throw new ValidationError("资源数据必须是 JSON 对象");
    if (!ASSET_ID_PATTERN.test(expectedId) || value.id !== expectedId) {
        throw new ValidationError("资源 ID 无效或与请求路径不一致");
    }

    const expectedType: AssetKind = expectedId.startsWith("character.") ? "character" : "weapon";
    if (value.schemaVersion !== 1 || value.type !== expectedType) {
        throw new ValidationError("资源类型或 schemaVersion 不受支持");
    }

    if (typeof value.name !== "string" || value.name.trim().length === 0 || value.name.length > 80) {
        throw new ValidationError("资源名称必须为 1 到 80 个字符");
    }

    if (
        !Array.isArray(value.tags) ||
        value.tags.length > 20 ||
        value.tags.some((tag) => typeof tag !== "string" || tag.trim().length === 0 || tag.length > 40)
    ) {
        throw new ValidationError("标签必须是最多 20 个非空字符串（每个 ≤ 40 字符）");
    }

    if (value.model !== null && value.model !== `assets/${expectedId}/model.glb`) {
        throw new ValidationError("模型引用路径无效");
    }

    if (!isRecord(value.preview)) throw new ValidationError("preview 配置缺失");
    if (typeof value.preview.camera !== "string" || typeof value.preview.pose !== "string") {
        throw new ValidationError("preview.camera / preview.pose 必须是字符串");
    }

    const transform = value.preview.displayTransform;
    if (!isRecord(transform)) throw new ValidationError("preview.displayTransform 缺失");

    return {
        schemaVersion: 1,
        id: expectedId,
        type: expectedType,
        name: value.name.trim(),
        tags: value.tags.map((tag) => (tag as string).trim()),
        model: value.model,
        preview: {
            camera: value.preview.camera,
            pose: value.preview.pose,
            displayTransform: {
                position: validateVector(transform.position, "position"),
                // 旋转按度存，上限放宽到 ±3600 足够转十圈。
                rotationDeg: validateVector(transform.rotationDeg, "rotationDeg"),
                scale: validateVector(transform.scale, "scale", true),
            },
        },
    };
}

/** 深拷贝（避免界面上的 draft 与列表里的对象共享引用）。 */
export function cloneDocument(document: AssetDocument): AssetDocument {
    return {
        ...document,
        tags: [...document.tags],
        preview: {
            ...document.preview,
            displayTransform: {
                position: { ...document.preview.displayTransform.position },
                rotationDeg: { ...document.preview.displayTransform.rotationDeg },
                scale: { ...document.preview.displayTransform.scale },
            },
        },
    };
}
