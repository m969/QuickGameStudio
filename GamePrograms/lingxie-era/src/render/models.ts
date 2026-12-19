/**
 * render · GLB 模型库
 *
 * 定位：渲染层的模型目录与异步加载器。把「实体类型 → public/models/*.glb」的映射收在一处，
 *       内核只保留逻辑 id 与尺寸，不存 URL（TEMPLATE-SPEC §7）。
 *
 * 输入：createModelLibrary() 后调用 loadAll()
 * 输出：get(key) 返回已加载的模板（gltf.scene）；version 在整批加载结束后 +1，场景据此把实体从程序化几何换成 GLB
 * 副作用：网络加载 public/models/*.glb；任一文件缺失 / 解析失败只打警告，该实体继续使用程序化回退几何
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

/** 可替换为 GLB 的实体模型键。 */
export type ModelKey =
    | "player"
    | "monster-wolf"
    | "monster-golem"
    | "monster-wraith"
    | "monster-boss"
    | "node-spirit"
    | "node-rich";

/** 模型文件目录（相对 public/ 下的 models/；路径由 Vite BASE_URL 拼出，兼容子路径部署）。 */
export const MODEL_FILES: Record<ModelKey, string> = {
    player: "player.glb",
    "monster-wolf": "monster-wolf.glb",
    "monster-golem": "monster-golem.glb",
    "monster-wraith": "monster-wraith.glb",
    "monster-boss": "monster-boss.glb",
    "node-spirit": "node-spirit.glb",
    "node-rich": "node-rich.glb",
};

/** 模型库句柄。 */
export interface ModelLibrary {
    /** 每次整批加载结束（至少成功一个）后递增，供场景判断是否需要重建实体。 */
    readonly version: number;
    /** 已加载的模型模板；尚未加载完成或加载失败返回 null（调用方回退程序化几何）。 */
    get(key: ModelKey): THREE.Object3D | null;
    /** 并发加载全部模型；全部 settled 后只递增一次 version，避免逐帧重建。 */
    loadAll(): Promise<void>;
    dispose(): void;
}

/** 给模板场景里的所有网格打开投影，并记录材质（不在这里改颜色）。 */
function prepareTemplate(root: THREE.Object3D): void {
    root.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.isMesh) {
            mesh.castShadow = true;
            mesh.receiveShadow = false;
        }
    });
}

/** 创建模型库（构造时不发起加载，避免 createScene 阶段直接打网络）。 */
export function createModelLibrary(): ModelLibrary {
    const templates = new Map<ModelKey, THREE.Object3D>();
    const loader = new GLTFLoader();
    let version = 0;
    let loadStarted = false;

    function resolveUrl(file: string): string {
        const base = import.meta.env.BASE_URL ?? "/";
        return `${base}models/${file}`;
    }

    async function loadAll(): Promise<void> {
        if (loadStarted) return;
        loadStarted = true;
        const keys = Object.keys(MODEL_FILES) as ModelKey[];
        const results = await Promise.allSettled(keys.map((key) => loader.loadAsync(resolveUrl(MODEL_FILES[key]))));
        let loadedCount = 0;
        results.forEach((result, index) => {
            const key = keys[index];
            if (result.status === "fulfilled") {
                prepareTemplate(result.value.scene);
                templates.set(key, result.value.scene);
                loadedCount += 1;
            } else {
                console.warn(`[models] ${MODEL_FILES[key]} 加载失败，回退程序化模型`, result.reason);
            }
        });
        if (loadedCount > 0) version += 1;
    }

    function dispose(): void {
        for (const root of templates.values()) {
            root.traverse((object) => {
                const mesh = object as THREE.Mesh;
                if (!mesh.isMesh) return;
                mesh.geometry.dispose();
                const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
                if (Array.isArray(material)) {
                    for (const item of material) item.dispose();
                } else if (material) {
                    material.dispose();
                }
            });
        }
        templates.clear();
    }

    return {
        get version() {
            return version;
        },
        get(key) {
            return templates.get(key) ?? null;
        },
        loadAll,
        dispose,
    };
}
