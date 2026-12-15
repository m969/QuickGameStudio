/**
 * render · 3D 场景
 *
 * 定位：五层架构里唯一 import three 的地方（TEMPLATE-SPEC §3）。
 *       只把 ViewModel 摆进场景并渲染：擂台、玩家、Boss、地面预警、命中火花。
 *
 * 对象池策略（TEMPLATE-SPEC 对象池条款）：
 *   火花用固定容量 InstancedMesh；预警条最多同时 1 条（Boss 单技能），用一个可复用的长条；
 *   玩家与 Boss 各一个 Mesh，运行期只改 transform。
 *
 * 输入：createScene(canvas) → { resize, render, dispose }
 * 副作用：持有 WebGL 上下文与 GPU 资源；dispose() 释放。
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { ARENA } from "../kernel/index.ts";
import { MAX_SPARKS, SPARK_LIFE, SPARK_SIZE, type ViewModel } from "../present/presenter.ts";
import { MAX_PIXEL_RATIO, PALETTE, SHADOW } from "./palette.ts";

export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel): void;
    dispose(): void;
}

/** 预警条池容量：Boss 第一版只有一个冲撞技能，留 3 条余量给以后的 AOE。 */
const MAX_HAZARDS = 3;

export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.NoToneMapping;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(PALETTE.background);
    scene.fog = new THREE.Fog(PALETTE.fog, 34, 70);

    const camera = new THREE.PerspectiveCamera(52, 1, 0.1, 200);

    addLights(scene);
    addArena(scene);

    const players = createPlayerPool(scene);
    const bossRoot = new THREE.Group();
    const bossFallback = createBossMesh();
    bossRoot.add(bossFallback);
    scene.add(bossRoot);

    // ---- GLB 模型：加载成功后替换程序化几何，失败就继续用几何（不黑屏）----
    const loader = new GLTFLoader();
    const base = import.meta.env.BASE_URL;
    let bossModel: THREE.Group | null = null;

    void Promise.all([
        loader.loadAsync(`${base}models/cultivator.glb`).catch(() => null),
        loader.loadAsync(`${base}models/demon.glb`).catch(() => null),
    ]).then(([cultivator, demon]) => {
        if (cultivator) {
            for (let i = 0; i < players.length; i += 1) {
                const model = cultivator.scene.clone(true);
                // 每位玩家一份独立材质并染上队伍色，否则四个人会是一模一样的颜色。
                tintGroup(model, PALETTE.party[i % PALETTE.party.length]);
                model.traverse((child) => {
                    if ((child as THREE.Mesh).isMesh) {
                        (child as THREE.Mesh).castShadow = true;
                    }
                });
                entryAddModel(players[i], model);
            }
        }
        if (demon) {
            bossModel = demon.scene.clone(true);
            bossModel.traverse((child) => {
                if ((child as THREE.Mesh).isMesh) {
                    const mesh = child as THREE.Mesh;
                    mesh.material = (mesh.material as THREE.MeshStandardMaterial).clone();
                    mesh.castShadow = true;
                }
            });
            bossFallback.visible = false;
            bossRoot.add(bossModel);
        }
    });

    const hazards = createHazardPool(scene);
    const sparkMesh = createSparkPool(scene);
    const effectMeshes = createEffectMeshes(scene);

    const dummy = new THREE.Object3D();

    function resize(width: number, height: number): void {
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
    }

    function render(vm: ViewModel): void {
        camera.position.set(vm.camera.position.x, vm.camera.position.y, vm.camera.position.z);
        camera.lookAt(vm.camera.target.x, vm.camera.target.y, vm.camera.target.z);

        updatePlayers(players, vm);

        bossRoot.position.set(vm.boss.x, BOSS_Y, vm.boss.z);
        bossRoot.rotation.y = vm.boss.facing;
        // 前摇发光 + 受击闪白：两个信号都加到自发光上。
        const warn = vm.boss.action === "warmup" ? 1 - vm.boss.actionRatio : 0;
        bossRoot.scale.setScalar(1 + warn * 0.08);
        applyBossGlow(warn, vm.bossFlash);

        updateHazards(hazards, vm);
        updateEffects(effectMeshes, vm);
        updateSparks(sparkMesh, vm, dummy);

        renderer.render(scene, camera);
    }

    /** 把前摇/受击的发光加到 Boss 的所有材质上（模型有多块、回退只有一块）。 */
    function applyBossGlow(warn: number, flash: number): void {
        const intensity = 0.35 + warn * 1.6 + flash * 2.2;
        const targets: THREE.Object3D[] = bossModel ? [bossModel] : [bossFallback];
        for (const target of targets) {
            target.traverse((child) => {
                const mesh = child as THREE.Mesh;
                if (!mesh.isMesh) return;
                const material = mesh.material as THREE.MeshStandardMaterial;
                if (material && "emissiveIntensity" in material) material.emissiveIntensity = intensity;
            });
        }
    }

    function dispose(): void {
        for (const entry of players) entry.fallback.geometry.dispose();
        bossFallback.geometry.dispose();
        sparkMesh.geometry.dispose();
        for (const hazard of hazards) hazard.mesh.geometry.dispose();
        renderer.dispose();
    }

    return { resize, render, dispose };
}

/** Boss 的悬浮高度（球心抬起来，看起来像飘着的）。 */
const BOSS_Y = ARENA.bossRadius + 0.45;

/** 半球光打底 + 一盏冷色主光投影；再加一盏暖色补光让金色符文有反光。 */
function addLights(scene: THREE.Scene): void {
    scene.add(new THREE.HemisphereLight(PALETTE.hemiSky, PALETTE.hemiGround, 0.9));

    const key = new THREE.DirectionalLight(PALETTE.keyLight, 2.2);
    key.position.set(8, 16, 6);
    key.castShadow = true;
    key.shadow.mapSize.set(SHADOW.mapSize, SHADOW.mapSize);
    key.shadow.camera.left = -SHADOW.extent;
    key.shadow.camera.right = SHADOW.extent;
    key.shadow.camera.top = SHADOW.extent;
    key.shadow.camera.bottom = -SHADOW.extent;
    key.shadow.camera.far = 60;
    scene.add(key);

    const rim = new THREE.DirectionalLight(PALETTE.rimLight, 0.7);
    rim.position.set(-7, 6, -8);
    scene.add(rim);
}

/** 擂台：深色圆台 + 外圈金色法阵环 + 地面网格。 */
function addArena(scene: THREE.Scene): void {
    const floor = new THREE.Mesh(
        new THREE.CircleGeometry(ARENA.radius, 96),
        // Lambert 纯漫反射：避免 Standard 的弥散高光在中心留一块亮斑。
        new THREE.MeshLambertMaterial({ color: PALETTE.floor })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    const ring = new THREE.Mesh(
        new THREE.RingGeometry(ARENA.radius - 0.18, ARENA.radius, 96),
        new THREE.MeshBasicMaterial({ color: PALETTE.ring, transparent: true, opacity: 0.85 })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.02;
    scene.add(ring);

    // 内圈法阵：两条细环，给暗色地面一点层次。
    for (const radius of [ARENA.radius * 0.62, ARENA.radius * 0.3]) {
        const circle = new THREE.Mesh(
            new THREE.RingGeometry(radius - 0.05, radius, 96),
            new THREE.MeshBasicMaterial({ color: PALETTE.ring, transparent: true, opacity: 0.22 })
        );
        circle.rotation.x = -Math.PI / 2;
        circle.position.y = 0.02;
        scene.add(circle);
    }
}

/** 玩家槽：root 承载位置/旋转，fallback 是程序化胶囊，model 是加载后的 GLB 克隆。 */
interface PlayerSlot {
    root: THREE.Group;
    fallback: THREE.Mesh;
    marker: THREE.Mesh;
    model: THREE.Group | null;
}

/** 玩家池：最多 4 位参战者；自己青色，队友按序号换色。 */
function createPlayerPool(scene: THREE.Scene): PlayerSlot[] {
    const pool: PlayerSlot[] = [];

    for (let i = 0; i < 4; i += 1) {
        const mesh = new THREE.Mesh(
            new THREE.CapsuleGeometry(ARENA.playerRadius, 0.55, 6, 14),
            new THREE.MeshStandardMaterial({
                color: PALETTE.party[i % PALETTE.party.length],
                emissive: PALETTE.playerEmissive,
                emissiveIntensity: 0.9,
                roughness: 0.5,
                metalness: 0.1,
                transparent: true,
                opacity: 1,
            })
        );
        mesh.castShadow = true;
        mesh.visible = false;

        // 朝向剑：插在身上，看得出朝哪边出招。
        const marker = new THREE.Mesh(
            new THREE.BoxGeometry(0.09, 0.09, 0.5),
            new THREE.MeshBasicMaterial({ color: PALETTE.blade })
        );
        marker.position.set(0, 0.35, -ARENA.playerRadius - 0.18);

        const root = new THREE.Group();
        root.visible = false;
        root.add(mesh, marker);
        scene.add(root);

        pool.push({ root, fallback: mesh, marker, model: null });
    }

    return pool;
}

/**
 * 按 vm.players 摆玩家池：自己永远占 0 号槽（青色），队友依次往后排。
 * 阵亡后压扁变暗；无敌时闪一下。
 */
function updatePlayers(pool: PlayerSlot[], vm: ViewModel): void {
    // 自己排最前，保证颜色稳定（不会因为别人进出而换色）。
    const ordered = [...vm.players].sort((a, b) => Number(b.isSelf) - Number(a.isSelf));

    for (let i = 0; i < pool.length; i += 1) {
        const entry = pool[i];
        const player = ordered[i];

        if (!player) {
            entry.root.visible = false;
            continue;
        }

        entry.root.visible = player.invuln <= 0 || Math.sin(player.invuln * 60) > -0.2;
        entry.root.position.set(player.x, 0, player.z);
        entry.root.rotation.y = player.facing;
        // 阵亡后压扁：程序化胶囊与 GLB 模型都吃这个缩放。
        entry.root.scale.set(1, player.alive ? 1 : 0.15, 1);

        if (entry.model) {
            entry.fallback.visible = false;
        } else {
            (entry.fallback.material as THREE.MeshStandardMaterial).opacity = player.alive ? 1 : 0.45;
        }
        // 自己的剑更亮，队友偏暗——一眼能认出自己在哪。
        (entry.marker.material as THREE.MeshBasicMaterial).opacity = player.isSelf ? 1 : 0.5;
    }
}

/** Boss：赤红的悬浮魔胎（二十面体 + 自发光）。 */
function createBossMesh(): THREE.Mesh {
    const geometry = new THREE.IcosahedronGeometry(ARENA.bossRadius, 1);
    const material = new THREE.MeshStandardMaterial({
        color: PALETTE.boss,
        emissive: PALETTE.bossEmissive,
        emissiveIntensity: 0.35,
        roughness: 0.35,
        metalness: 0.2,
        flatShading: true,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    return mesh;
}

/** 预警条池：每条是一个贴地的长条平面，沿 Boss 朝向铺开。 */
function createHazardPool(scene: THREE.Scene): { mesh: THREE.Mesh }[] {
    const pool: { mesh: THREE.Mesh }[] = [];

    for (let i = 0; i < MAX_HAZARDS; i += 1) {
        const mesh = new THREE.Mesh(
            new THREE.PlaneGeometry(1, 1),
            new THREE.MeshBasicMaterial({
                color: PALETTE.hazard,
                transparent: true,
                opacity: 0.35,
                depthWrite: false,
                side: THREE.DoubleSide,
            })
        );
        mesh.rotation.x = -Math.PI / 2;
        mesh.visible = false;
        scene.add(mesh);
        pool.push({ mesh });
    }

    return pool;
}

/**
 * 预警条：从 Boss 脚下沿朝向铺出去，宽度 = 2×halfWidth，长度 = length。
 * progress 从 0 到 1 时颜色变亮、边缘收缩——视觉上"充满即发车"。
 */
function updateHazards(pool: { mesh: THREE.Mesh }[], vm: ViewModel): void {
    for (let i = 0; i < pool.length; i += 1) {
        const hazard = vm.hazards[i];
        const { mesh } = pool[i];

        if (!hazard) {
            mesh.visible = false;
            continue;
        }

        mesh.visible = true;
        // 长条中心放在"起点 + 半个长度"处，再按角度旋转。
        const halfLength = hazard.length / 2;
        mesh.position.set(
            hazard.x + Math.sin(hazard.angle) * halfLength,
            0.03,
            hazard.z + Math.cos(hazard.angle) * halfLength
        );
        mesh.rotation.set(-Math.PI / 2, 0, -hazard.angle);
        mesh.scale.set(hazard.halfWidth * 2, hazard.length, 1);

        const material = mesh.material as THREE.MeshBasicMaterial;
        // progress 越大越红越亮：给玩家一个明确的读秒。
        material.opacity = 0.22 + hazard.progress * 0.45;
        material.color.setHex(hazard.progress > 0.75 ? PALETTE.hazardHot : PALETTE.hazard);
    }
}

/** 火花池：固定容量 InstancedMesh。 */
function createSparkPool(scene: THREE.Scene): THREE.InstancedMesh {
    const geometry = new THREE.IcosahedronGeometry(SPARK_SIZE, 0);
    const material = new THREE.MeshBasicMaterial({ color: PALETTE.spark });
    const mesh = new THREE.InstancedMesh(geometry, material, MAX_SPARKS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.frustumCulled = false;
    scene.add(mesh);
    return mesh;
}

/** 把 vm.sparks 写进实例矩阵；寿命越短缩得越小。 */
function updateSparks(mesh: THREE.InstancedMesh, vm: ViewModel, dummy: THREE.Object3D): void {
    const count = Math.min(vm.sparks.length, MAX_SPARKS);

    for (let i = 0; i < count; i += 1) {
        const spark = vm.sparks[i];
        const fade = Math.max(spark.life / SPARK_LIFE, 0);
        dummy.position.set(spark.x, spark.y, spark.z);
        dummy.scale.setScalar(0.4 + fade * 1.2);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
    }

    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
}

/** 把模型整体偏向某个队伍色：保留原色比例，但一眼能分清谁是谁。 */
function tintGroup(group: THREE.Group, color: number): void {
    const target = new THREE.Color(color);
    group.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh) return;
        const material = (mesh.material as THREE.MeshStandardMaterial).clone();
        material.color.lerp(target, 0.55);
        mesh.material = material;
    });
}

/** 把加载好的模型挂进玩家槽，并隐藏程序化回退。 */
function entryAddModel(entry: PlayerSlot, model: THREE.Group): void {
    entry.fallback.visible = false;
    entry.model = model;
    entry.root.add(model);
}

/** 三种技能特效各一个可复用 Mesh：斩=剑气条、御剑=残影条、爆发=冲击环。 */
interface EffectMeshes {
    slash: THREE.Mesh;
    dash: THREE.Mesh;
    burst: THREE.Mesh;
}

function createEffectMeshes(scene: THREE.Scene): EffectMeshes {
    const make = (geometry: THREE.BufferGeometry, color: number, opacity: number): THREE.Mesh => {
        const mesh = new THREE.Mesh(
            geometry,
            new THREE.MeshBasicMaterial({
                color,
                transparent: true,
                opacity,
                depthWrite: false,
                side: THREE.DoubleSide,
            })
        );
        mesh.visible = false;
        scene.add(mesh);
        return mesh;
    };

    return {
        // 剑气：一条窄长的刀光，沿朝向铺 3.2 格。
        slash: make(new THREE.BoxGeometry(0.12, 0.05, 3.2), PALETTE.slash, 0.85),
        // 残影：比剑气宽一点、颜色偏青，代表御剑冲刺的轨迹。
        dash: make(new THREE.BoxGeometry(0.7, 0.05, 4), PALETTE.dash, 0.45),
        // 冲击环：爆发的地面冲击波。
        burst: make(new THREE.RingGeometry(0.55, 0.85, 48), PALETTE.burst, 0.7),
    };
}

/**
 * 按 vm.effects 摆特效：life 从 1 衰减到 0，同时放大并淡出。
 * 同 kind 多次出现时后者覆盖前者——池只有 3 条，够三种技能各一条。
 */
function updateEffects(meshes: EffectMeshes, vm: ViewModel): void {
    meshes.slash.visible = false;
    meshes.dash.visible = false;
    meshes.burst.visible = false;

    for (let i = 0; i < vm.effectCount; i += 1) {
        const effect = vm.effects[i];
        if (effect.life <= 0) continue;

        const mesh = meshes[effect.kind];
        const age = 1 - effect.life;
        mesh.visible = true;

        if (effect.kind === "burst") {
            // 冲击环：平铺在地面，从中心向外扩。
            mesh.position.set(effect.x, 0.06, effect.z);
            mesh.rotation.set(-Math.PI / 2, 0, 0);
            const scale = 0.6 + age * 3.2;
            mesh.scale.set(scale, scale, 1);
        } else {
            // 剑气/残影：沿朝向铺开，中点放在"起点 + 半长"处。
            const length = effect.kind === "dash" ? 4 : 3.2;
            const half = length / 2;
            mesh.position.set(
                effect.x + Math.sin(effect.angle) * half,
                0.35,
                effect.z + Math.cos(effect.angle) * half
            );
            mesh.rotation.set(0, effect.angle, 0);
            const scale = 0.7 + age * 0.5;
            mesh.scale.set(scale, scale, scale);
        }

        (mesh.material as THREE.MeshBasicMaterial).opacity = effect.life * (effect.kind === "dash" ? 0.45 : 0.85);
    }
}
