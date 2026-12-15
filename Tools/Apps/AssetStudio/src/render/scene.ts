/**
 * render · 3D 预览
 *
 * 定位：五层架构里唯一 import three 的地方之一（另一半是 hud 写 DOM）。
 *       把资源模型（或程序化占位）按展示变换摆进预览场景，带轨道相机。
 *
 * 与游戏工程的差别：那边 scene 画的是游戏世界，这边是**编辑器里的预览视口**——
 * 不参与玩法，只负责"看得见、能转、能缩放"。
 *
 * 输入：createScene(canvas) → { resize, render(vm), dispose }
 * 副作用：持有 WebGL 上下文与 GPU 资源。
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { ViewModel } from "../present/presenter.ts";

export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel): void;
    dispose(): void;
}

/** 当前预览的主体（GLB 或占位拼装）。 */
interface Subject {
    object: THREE.Object3D;
    /** 来源 url；null = 程序化占位。 */
    source: string | null;
    /** 资源 id：换资源时要重建占位。 */
    assetId: string | null;
}

export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#11141c");

    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
    camera.position.set(2.6, 1.9, 3.2);

    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 1.4;
    controls.maxDistance = 9;
    controls.target.set(0, 0.85, 0);

    addLights(scene);
    addStudio(scene);

    const loader = new GLTFLoader();

    /** 预览主体（每次换模型重建）。 */
    const holder = new THREE.Group();
    scene.add(holder);
    let subject: Subject | null = null;
    /** 已请求过的地址，避免每帧重复触发加载。 */
    let requested: string | null = null;
    /** 骨骼动画：当前混音器与播放中的姿势标识。 */
    let mixer: THREE.AnimationMixer | null = null;
    let clips: THREE.AnimationClip[] = [];
    let playingPose = "";
    const clock = new THREE.Clock();

    function resize(width: number, height: number): void {
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
    }

    function render(vm: ViewModel): void {
        // 切换资源或模型时重建主体。
        const source = vm.modelUrl;
        if (source !== requested || subject?.assetId !== currentAssetId(vm)) {
            requested = source;
            rebuild(vm);
        }

        // 姿势标识变了就换 clip（大小写不敏感，找不到回退第一个）。
        const pose = vm.inspector?.pose ?? "";
        if (mixer && pose !== playingPose) playPose(pose);

        // 动画推进：编辑器预览里也要能看出待机/出拳的区别。
        const dt = clock.getDelta();
        if (mixer) mixer.update(dt);

        // 展示变换：编辑器里改的就是这三个值，实时应用。
        if (vm.transform) {
            holder.position.set(vm.transform.position.x, vm.transform.position.y, vm.transform.position.z);
            holder.rotation.set(
                (vm.transform.rotationDeg.x * Math.PI) / 180,
                (vm.transform.rotationDeg.y * Math.PI) / 180,
                (vm.transform.rotationDeg.z * Math.PI) / 180
            );
            holder.scale.set(vm.transform.scale.x, vm.transform.scale.y, vm.transform.scale.z);
        } else {
            // 没选中资源：藏起来，避免留着上一个模型的残影。
            holder.visible = false;
        }

        controls.update();
        renderer.render(scene, camera);
    }

    /** 当前资源 id（预览标题不足以识别，用 modelUrl + 名字拼一个稳定键）。 */
    function currentAssetId(vm: ViewModel): string | null {
        return vm.inspector?.id ?? null;
    }

    /** 播放与姿势标识同名的 clip；对不上就放第一个（资源里通常只有一个待机）。 */
    function playPose(pose: string): void {
        if (!mixer || clips.length === 0) return;
        const wanted = pose.trim().toLowerCase();
        const clip = clips.find((item) => item.name.toLowerCase() === wanted) ?? clips[0];
        mixer.stopAllAction();
        mixer.clipAction(clip).reset().play();
        playingPose = pose;
    }

    /** 重建预览主体：有 GLB 就加载，失败或没有就退回程序化占位。 */
    function rebuild(vm: ViewModel): void {
        disposeChildren(holder);
        holder.visible = vm.transform !== null;
        // 换主体时旧动画必须断开，否则 mixer 会继续驱动已释放的骨骼。
        mixer = null;
        clips = [];
        playingPose = "";

        const id = currentAssetId(vm);
        if (!id) {
            subject = null;
            return;
        }

        // 先放占位：GLB 加载是异步的，这样切换资源不会出现空屏。
        const placeholder = vm.inspector?.typeLabel === "武器" ? buildWeaponPlaceholder() : buildCharacterPlaceholder();
        holder.add(placeholder);
        subject = { object: placeholder, source: null, assetId: id };

        if (!vm.modelUrl) return;

        // 有 GLB 时异步替换；加载失败保留占位（与规范里"缺资产回退程序化"一致）。
        loader.load(
            vm.modelUrl,
            (gltf) => {
                // 期间可能已经切到别的资源了，过期的结果直接丢弃。
                if (subject?.assetId !== id) return;
                disposeChildren(holder);
                const loaded = gltf.scene;
                loaded.traverse((child) => {
                    if ((child as THREE.Mesh).isMesh) {
                        (child as THREE.Mesh).castShadow = true;
                        (child as THREE.Mesh).receiveShadow = true;
                    }
                });
                holder.add(loaded);
                subject = { object: loaded, source: vm.modelUrl, assetId: id };

                if (gltf.animations.length > 0) {
                    mixer = new THREE.AnimationMixer(loaded);
                    clips = gltf.animations;
                    playPose(vm.inspector?.pose ?? "");
                }
            },
            undefined,
            () => {
                // 静默失败：占位模型已经在了。
            }
        );
    }

    function dispose(): void {
        disposeChildren(holder);
        mixer = null;
        controls.dispose();
        renderer.dispose();
    }

    return { resize, render, dispose };
}

/** 三点光：暖主光 + 冷补光 + 环境。 */
function addLights(scene: THREE.Scene): void {
    scene.add(new THREE.HemisphereLight(0xbfd0ff, 0x2a2530, 1.0));

    const key = new THREE.DirectionalLight(0xfff0dd, 2.2);
    key.position.set(4, 7, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -4;
    key.shadow.camera.right = 4;
    key.shadow.camera.top = 4;
    key.shadow.camera.bottom = -4;
    scene.add(key);

    const rim = new THREE.DirectionalLight(0x8fb6ff, 0.8);
    rim.position.set(-5, 3, -4);
    scene.add(rim);
}

/** 展台：地面 + 网格 + 一圈淡淡的边。 */
function addStudio(scene: THREE.Scene): void {
    const floor = new THREE.Mesh(
        new THREE.CircleGeometry(3.2, 64),
        new THREE.MeshStandardMaterial({ color: 0x1a1f2b, roughness: 1, metalness: 0 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    const grid = new THREE.GridHelper(6, 12, 0x2c3547, 0x232a38);
    grid.position.y = 0.005;
    scene.add(grid);

    const ring = new THREE.Mesh(
        new THREE.RingGeometry(3.1, 3.2, 64),
        new THREE.MeshBasicMaterial({ color: 0x3a4a63, transparent: true, opacity: 0.7 })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.01;
    scene.add(ring);
}

/**
 * 程序化角色占位（低多边形拼装）。
 * 有意做得简单：它的作用是在没导入 GLB 时给出"大致体型"，不是最终美术。
 */
function buildCharacterPlaceholder(): THREE.Object3D {
    const group = new THREE.Group();
    const coat = 0x506ed0;
    const coatLight = 0x7894eb;
    const trim = 0xf0b858;
    const skin = 0xe9ad83;
    const hair = 0x493c57;

    const add = (geometry: THREE.BufferGeometry, color: number, position: [number, number, number]): void => {
        const mesh = new THREE.Mesh(
            geometry,
            new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.05, flatShading: true })
        );
        mesh.position.set(...position);
        mesh.castShadow = true;
        group.add(mesh);
    };

    add(new THREE.CylinderGeometry(0.3, 0.43, 0.82, 5), coat, [0, 0.39, 0]);
    add(new THREE.CylinderGeometry(0.1, 0.11, 0.16, 5), skin, [0, 0.89, 0]);
    add(new THREE.IcosahedronGeometry(0.3, 0), skin, [0, 1.26, 0]);
    add(new THREE.ConeGeometry(0.31, 0.32, 5), hair, [0, 1.48, -0.02]);
    add(new THREE.CylinderGeometry(0.14, 0.17, 0.61, 5), coatLight, [-0.19, -0.39, 0]);
    add(new THREE.CylinderGeometry(0.14, 0.17, 0.61, 5), coatLight, [0.19, -0.39, 0]);
    add(new THREE.BoxGeometry(0.31, 0.16, 0.42), 0x29334c, [-0.2, -0.79, 0.05]);
    add(new THREE.BoxGeometry(0.31, 0.16, 0.42), 0x29334c, [0.2, -0.79, 0.05]);
    add(new THREE.BoxGeometry(0.65, 0.12, 0.45), trim, [0, 0.72, 0]);

    return group;
}

/** 程序化武器占位：剑身 + 护手 + 剑柄。 */
function buildWeaponPlaceholder(): THREE.Object3D {
    const group = new THREE.Group();

    const add = (geometry: THREE.BufferGeometry, color: number, position: [number, number, number]): void => {
        const mesh = new THREE.Mesh(
            geometry,
            new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.35, flatShading: true })
        );
        mesh.position.set(...position);
        mesh.castShadow = true;
        group.add(mesh);
    };

    add(new THREE.BoxGeometry(0.19, 1.1, 0.075), 0xb8d5ea, [0, 0.55, 0]);
    add(new THREE.ConeGeometry(0.135, 0.32, 4), 0xb8d5ea, [0, 1.26, 0]);
    add(new THREE.BoxGeometry(0.66, 0.12, 0.14), 0xf0bb58, [0, -0.06, 0]);
    add(new THREE.CylinderGeometry(0.07, 0.08, 0.42, 8), 0x79513d, [0, -0.34, 0]);
    add(new THREE.SphereGeometry(0.11, 12, 10), 0xf0bb58, [0, -0.6, 0]);

    return group;
}

/** 递归释放一组对象的几何与材质（three 不会自动回收 GPU 资源）。 */
function disposeChildren(group: THREE.Object3D): void {
    for (const child of [...group.children]) {
        group.remove(child);
        child.traverse((node) => {
            if (!(node as THREE.Mesh).isMesh) return;
            const mesh = node as THREE.Mesh;
            mesh.geometry.dispose();
            const material = mesh.material;
            if (Array.isArray(material)) material.forEach((item) => item.dispose());
            else material.dispose();
        });
    }
}
