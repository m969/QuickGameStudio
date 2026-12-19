/**
 * render · 低模 GLB 资产
 *
 * 定位：把 `public/models/*.glb`（Dust3D 导出、经 glb_check 体检）载入成可复用的模型实例。
 *       只被 scene.ts 使用；文件缺失或解析失败时返回 null，由 scene.ts 保持程序化几何回退。
 *
 * 输入：
 *   loadModel(name)          异步载入一个 GLB 模板（只解析一次，带 idle / walk 动画片段）
 *   instantiateModel(loaded) 从模板克隆一个独立实例（SkeletonUtils.clone，骨骼动画互不干扰）
 * 输出：
 *   LoadedModel / ModelInstance（根节点 + 独立 AnimationMixer + setMoving / update）
 * 副作用：fetch 解析 GLB；创建 three 对象、纹理与 GPU 材质；disposeModel 释放模板共享资源。
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkeleton } from "three/examples/jsm/utils/SkeletonUtils.js";

/** 本工程可用的 GLB 模型名（对应 `public/models/<name>.glb`，与 Dust3D spec 同名）。 */
export const MODEL_NAMES = [
    "cultivator",
    "elder",
    "herbalist",
    "green-wolf",
    "mountain-spirit",
    "wolf-king",
    "spirit-pine",
    "spirit-rock",
] as const;

export type ModelName = (typeof MODEL_NAMES)[number];

/** 各模型在场景里的统一缩放：GLB 原生最大尺寸约 1，按角色/妖物/环境目标体量放大。 */
export const MODEL_SCALE: Record<ModelName, number> = {
    cultivator: 1.5,
    elder: 1.55,
    herbalist: 1.3,
    "green-wolf": 1.3,
    "mountain-spirit": 1.6,
    "wolf-king": 1.95,
    "spirit-pine": 1,
    "spirit-rock": 1,
};

/** 载入完成的模板：原场景（含骨骼）+ 取出的 idle / walk 片段。 */
export interface LoadedModel {
    name: ModelName;
    template: THREE.Group;
    idle: THREE.AnimationClip | null;
    walk: THREE.AnimationClip | null;
}

/** 单个场景实例：根节点独立、动画状态独立；从池里取放时不重建 three 资源。 */
export interface ModelInstance {
    model: ModelName;
    root: THREE.Group;
    mixer: THREE.AnimationMixer | null;
    idle: THREE.AnimationAction | null;
    walk: THREE.AnimationAction | null;
    moving: boolean;
    /** 切换 idle / walk 片段；无对应片段或状态未变时什么都不做。 */
    setMoving(moving: boolean): void;
    /** 推进本实例的动画时钟（dt 秒）。 */
    update(dt: number): void;
}

/** 按名字判断字符串是否是已注册模型。 */
export function isModelName(value: string): value is ModelName {
    return (MODEL_NAMES as readonly string[]).includes(value);
}

/**
 * 异步载入 `public/models/<name>.glb`；失败返回 null 并打一条警告。
 * 相对路径基于 Vite 的 BASE_URL，部署到子路径也能取到 public 资源。
 */
export async function loadModel(name: ModelName): Promise<LoadedModel | null> {
    const url = `${import.meta.env.BASE_URL}models/${name}.glb`;
    try {
        const gltf = await new GLTFLoader().loadAsync(url);
        const template = gltf.scene;
        template.traverse((object) => {
            if (object instanceof THREE.Mesh) {
                object.castShadow = true;
                object.receiveShadow = false;
                // 蒙皮网格的静态包围球不随骨骼变化，关掉视锥剔除避免靠近边缘时整只消失。
                if (object instanceof THREE.SkinnedMesh) object.frustumCulled = false;
            }
        });
        const findClip = (keyword: string): THREE.AnimationClip | null =>
            gltf.animations.find((clip) => clip.name.toLowerCase().includes(keyword)) ?? null;
        return { name, template, idle: findClip("idle"), walk: findClip("walk") };
    } catch (error) {
        console.warn(`[models] 载入 ${url} 失败，保持程序化几何回退：`, error);
        return null;
    }
}

/** 从模板克隆一个独立实例：共享几何/材质，独立骨骼与 AnimationMixer。 */
export function instantiateModel(loaded: LoadedModel): ModelInstance {
    const root = new THREE.Group();
    const inner = cloneSkeleton(loaded.template);
    root.add(inner);

    let mixer: THREE.AnimationMixer | null = null;
    let idle: THREE.AnimationAction | null = null;
    let walk: THREE.AnimationAction | null = null;
    if (loaded.idle || loaded.walk) {
        mixer = new THREE.AnimationMixer(inner);
        if (loaded.idle) {
            idle = mixer.clipAction(loaded.idle);
            idle.play();
        }
        if (loaded.walk) walk = mixer.clipAction(loaded.walk);
    }

    const instance: ModelInstance = {
        model: loaded.name,
        root,
        mixer,
        idle,
        walk,
        moving: false,
        setMoving(moving: boolean): void {
            if (moving === instance.moving) return;
            instance.moving = moving;
            if (!mixer) return;
            if (moving && walk) {
                walk.reset().fadeIn(0.12).play();
                idle?.fadeOut(0.12);
            } else if (idle) {
                idle.reset().fadeIn(0.12).play();
                walk?.fadeOut(0.12);
            }
        },
        update(dt: number): void {
            mixer?.update(dt);
        },
    };
    return instance;
}

/** 释放模板与所有克隆共享的几何/材质/贴图（在场景 dispose 时调用一次）。 */
export function disposeModel(loaded: LoadedModel): void {
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    loaded.template.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        object.geometry.dispose();
        const list = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of list) {
            materials.add(material);
            for (const value of Object.values(material)) {
                if (value instanceof THREE.Texture) textures.add(value);
            }
        }
    });
    for (const texture of textures) texture.dispose();
    for (const material of materials) material.dispose();
}
