/**
 * render · 3D 场景
 *
 * 定位：五层架构里唯一 import three 的地方（TEMPLATE-SPEC §3）。
 *       职责只有"把 ViewModel 摆到场景里并渲染"，不含任何规则计算：
 *       位置、朝向、相机姿态、血量比例全部由 present 算好。
 *
 * 输入：
 *   createScene(canvas, content)        创建渲染器、地形、静态障碍/NPC 与对象池
 *   scene.render(vm, dt)                每帧应用视图数据
 *   scene.pickGround(clientX, clientY)  屏幕坐标 → 地面 y=0 上的世界点（client 做点击移动/选中用）
 *   scene.project(x, y, z)              世界坐标 → 屏幕像素（HUD 放名字牌与飘字用）
 *   scene.resize(width, height)         画布尺寸变化
 *
 * 副作用：持有 WebGL 上下文与 GPU 资源；dispose() 释放。
 * 对象池：玩家/妖物/掉落物/特效全部按容量池复用，运行期不为每帧新建 Mesh（TEMPLATE-SPEC §4）。
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import type { Content, Vec2 } from "../kernel/index.ts";
import type { ViewEffect, ViewModel } from "../present/presenter.ts";
import {
    MODEL_NAMES,
    MODEL_SCALE,
    disposeModel,
    instantiateModel,
    isModelName,
    loadModel,
    type LoadedModel,
    type ModelInstance,
    type ModelName,
} from "./models.ts";
import { createCampTextures, createGroundTextures, type GroundTextures } from "./groundTexture.ts";
import { GROUND, MAX_PIXEL_RATIO, PALETTE, SHADOW } from "./palette.ts";

/** 场景句柄：client 只依赖这五个成员。 */
export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel, dt: number): void;
    /** 屏幕像素坐标 → 地面上的世界点；射线打不到地面时返回 null。 */
    pickGround(clientX: number, clientY: number): Vec2 | null;
    /** 世界坐标投影到屏幕像素；不可见时 visible 为 false。 */
    project(x: number, y: number, z: number): { x: number; y: number; visible: boolean };
    dispose(): void;
}

/** 人形可视化（玩家 / 妖物 / NPC 共用结构，颜色与缩放不同）。 */
interface HumanoidVisual {
    group: THREE.Group;
    bodyMaterial: THREE.MeshStandardMaterial;
}

/**
 * 动态实体（玩家 / 妖物）持用的可视化：
 * GLB 模型已就绪时走 model 分支；缺失或尚未载入时走 fallback 程序化人形。
 * lastX / lastZ 记录上一帧位置，用来判断是否播放行走动画。
 */
type EntityVisual =
    | { kind: "fallback"; humanoid: HumanoidVisual; lastX: number; lastZ: number; heading: number }
    | { kind: "model"; model: ModelName; instance: ModelInstance; lastX: number; lastZ: number; heading: number };

/** 静态 NPC 占位：GLB 载入后用模型替换程序化人形。 */
interface StaticNpc {
    model: ModelName | null;
    group: THREE.Group;
    upgraded: boolean;
}

/** 障碍物占位：GLB 载入后用 spirit-pine / spirit-rock 替换程序化树石。 */
interface ObstacleSlot {
    group: THREE.Group;
    kind: "tree" | "rock";
    radius: number;
    x: number;
    z: number;
    upgraded: boolean;
}

/** 地形构建结果：障碍占位 + 地面/石台贴图（dispose 时统一释放）。 */
interface TerrainBuild {
    slots: ObstacleSlot[];
    textures: readonly GroundTextures[];
}

/** 特效网格与独立材质（需要逐实例改颜色与透明度）。 */
interface EffectMesh {
    mesh: THREE.Mesh;
    material: THREE.MeshBasicMaterial;
}

/** 共享几何体的集合：在 createScene 内按需创建一次，被所有实例复用。 */
interface SharedGeometries {
    body: RoundedBoxGeometry;
    head: THREE.SphereGeometry;
    hair: THREE.SphereGeometry;
    sword: THREE.BoxGeometry;
}

/** 创建渲染器、地形与对象池。所有几何体一次性建好，运行期只改 transform。 */
export function createScene(canvas: HTMLCanvasElement, content: Content): SceneHandle {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // 纯色风格不发灰：不做色调映射（TEMPLATE-SPEC §7 默认美术风格）。
    renderer.toneMapping = THREE.NoToneMapping;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(PALETTE.background);
    scene.fog = new THREE.Fog(PALETTE.fog, 48, 105);

    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 260);
    camera.layers.enableAll();

    const zone = content.zone;
    const width = zone.bounds.maxX - zone.bounds.minX;
    const depth = zone.bounds.maxZ - zone.bounds.minZ;
    const centerX = (zone.bounds.minX + zone.bounds.maxX) / 2;
    const centerZ = (zone.bounds.minZ + zone.bounds.maxZ) / 2;

    addLights(scene);
    const terrain = addTerrain(
        scene,
        content,
        width,
        depth,
        centerX,
        centerZ,
        renderer.capabilities.getMaxAnisotropy()
    );
    const obstacleSlots = terrain.slots;

    const shared: SharedGeometries = {
        body: new RoundedBoxGeometry(0.55, 0.95, 0.4, 2, 0.09),
        head: new THREE.SphereGeometry(0.23, 16, 12),
        hair: new THREE.SphereGeometry(0.16, 12, 10),
        sword: new THREE.BoxGeometry(0.07, 0.9, 0.03),
    };
    const skinMaterial = new THREE.MeshStandardMaterial({ color: 0xf2d5b5, roughness: 0.9, metalness: 0 });
    const hairMaterial = new THREE.MeshStandardMaterial({ color: 0x1b1f2a, roughness: 0.95, metalness: 0 });
    const swordMaterial = new THREE.MeshStandardMaterial({ color: 0xbfd7e6, roughness: 0.5, metalness: 0.3 });

    /** 由共享几何体拼出一个人形；body 材质独立，便于按实体改色。 */
    function createHumanoid(initialColor: number): HumanoidVisual {
        const group = new THREE.Group();

        const bodyMaterial = new THREE.MeshStandardMaterial({
            color: initialColor,
            roughness: 0.82,
            metalness: 0.04,
        });
        const body = new THREE.Mesh(shared.body, bodyMaterial);
        body.position.y = 0.58;
        body.castShadow = true;
        group.add(body);

        const head = new THREE.Mesh(shared.head, skinMaterial);
        head.position.y = 1.26;
        head.castShadow = true;
        group.add(head);

        const hair = new THREE.Mesh(shared.hair, hairMaterial);
        hair.position.set(0, 1.47, -0.04);
        hair.castShadow = true;
        group.add(hair);

        const sword = new THREE.Mesh(shared.sword, swordMaterial);
        sword.position.set(0.26, 0.86, -0.26);
        sword.rotation.z = 0.35;
        sword.castShadow = true;
        group.add(sword);

        return { group, bodyMaterial };
    }

    /** 从池里取一个人形，池空则新建。 */
    function acquireHumanoid(pool: HumanoidVisual[], initialColor: number): HumanoidVisual {
        const visual = pool.pop();
        if (visual) {
            scene.add(visual.group);
            visual.group.visible = true;
            visual.bodyMaterial.color.setHex(initialColor);
            return visual;
        }
        const created = createHumanoid(initialColor);
        scene.add(created.group);
        return created;
    }

    /** 回收人形到池（隐藏并移出场景，不销毁资源）。 */
    function releaseHumanoid(pool: HumanoidVisual[], visual: HumanoidVisual): void {
        visual.group.visible = false;
        scene.remove(visual.group);
        pool.push(visual);
    }

    // ---------- 玩家 / 妖物 / 掉落物池 ----------
    const playerPool: HumanoidVisual[] = [];
    const monsterPool: HumanoidVisual[] = [];
    const playerVisuals = new Map<string, EntityVisual>();
    const monsterVisuals = new Map<number, EntityVisual>();

    // ---------- GLB 模型模板与实例池 ----------
    const loadedModels = new Map<ModelName, LoadedModel>();
    const modelPools = new Map<ModelName, ModelInstance[]>();
    let disposed = false;

    /** 取一个 GLB 实例（已用从池里恢复，否则从模板克隆）；模型未载入返回 null。 */
    function acquireModelInstance(model: ModelName): ModelInstance | null {
        const loaded = loadedModels.get(model);
        if (!loaded) return null;
        let pool = modelPools.get(model);
        if (!pool) {
            pool = [];
            modelPools.set(model, pool);
        }
        const pooled = pool.pop();
        if (pooled) {
            pooled.setMoving(false);
            pooled.root.visible = true;
            pooled.root.scale.setScalar(MODEL_SCALE[model]);
            scene.add(pooled.root);
            return pooled;
        }
        const instance = instantiateModel(loaded);
        instance.root.scale.setScalar(MODEL_SCALE[model]);
        scene.add(instance.root);
        return instance;
    }

    /** 回收 GLB 实例到池（隐藏并移出场景，不销毁共享资源）。 */
    function releaseModelInstance(instance: ModelInstance): void {
        instance.root.visible = false;
        scene.remove(instance.root);
        modelPools.get(instance.model)?.push(instance);
    }

    /** 取实体视觉：优先已载入的 GLB 模型，否则程序化人形回退。 */
    function acquireEntityVisual(
        fallbackPool: HumanoidVisual[],
        preferred: ModelName | null,
        initialColor: number,
        x: number,
        z: number
    ): EntityVisual {
        if (preferred) {
            const instance = acquireModelInstance(preferred);
            if (instance) {
                instance.root.position.set(x, 0, z);
                return { kind: "model", model: preferred, instance, lastX: x, lastZ: z, heading: 0 };
            }
        }
        return { kind: "fallback", humanoid: acquireHumanoid(fallbackPool, initialColor), lastX: x, lastZ: z, heading: 0 };
    }

    /** 归还实体视觉到对应池。 */
    function releaseEntityVisual(fallbackPool: HumanoidVisual[], visual: EntityVisual): void {
        if (visual.kind === "fallback") releaseHumanoid(fallbackPool, visual.humanoid);
        else releaseModelInstance(visual.instance);
    }

    /** 判断已有视觉是否需要换成刚载入的 GLB 模型。 */
    function needsModelSwap(visual: EntityVisual, preferred: ModelName | null): boolean {
        if (!preferred || !loadedModels.has(preferred)) return false;
        return visual.kind !== "model" || visual.model !== preferred;
    }

    /** GLB 模型就绪后替换某个静态 NPC 的程序化占位。 */
    function upgradeNpc(entry: StaticNpc): void {
        if (entry.upgraded || !entry.model) return;
        const loaded = loadedModels.get(entry.model);
        if (!loaded) return;
        entry.group.clear();
        entry.group.scale.setScalar(1);
        const instance = instantiateModel(loaded);
        instance.root.scale.setScalar(MODEL_SCALE[entry.model]);
        entry.group.add(instance.root);
        entry.upgraded = true;
    }

    /** GLB 模型就绪后替换某个障碍物的程序化树/石。 */
    function upgradeObstacle(slot: ObstacleSlot): void {
        if (slot.upgraded) return;
        const model: ModelName = slot.kind === "tree" ? "spirit-pine" : "spirit-rock";
        const loaded = loadedModels.get(model);
        if (!loaded) return;
        slot.group.clear();
        slot.upgraded = true;
        const instance = instantiateModel(loaded);
        const scale = slot.kind === "tree" ? slot.radius * 2.8 : slot.radius * 2.0;
        instance.root.scale.setScalar(scale);
        // 由坐标推出稳定朝向，让同款岩石/树丛朝向略有变化。
        instance.root.rotation.y = (Math.abs(slot.x * 13.37 + slot.z * 7.91) % Math.PI) * 0.5;
        slot.group.add(instance.root);
    }

    const dropGeometry = new THREE.OctahedronGeometry(0.28, 0);
    const dropPool: { mesh: THREE.Mesh; material: THREE.MeshStandardMaterial }[] = [];
    const dropVisuals = new Map<number, { mesh: THREE.Mesh; material: THREE.MeshStandardMaterial }>();

    function acquireDrop(color: number): { mesh: THREE.Mesh; material: THREE.MeshStandardMaterial } {
        const pooled = dropPool.pop();
        if (pooled) {
            pooled.material.color.setHex(color);
            pooled.material.emissive.setHex(color);
            pooled.mesh.visible = true;
            scene.add(pooled.mesh);
            return pooled;
        }
        const material = new THREE.MeshStandardMaterial({
            color,
            emissive: color,
            emissiveIntensity: 0.85,
            roughness: 0.25,
            metalness: 0.1,
        });
        const mesh = new THREE.Mesh(dropGeometry, material);
        mesh.castShadow = true;
        scene.add(mesh);
        return { mesh, material };
    }

    // ---------- 静态 NPC（先摆程序化人形，GLB 就绪后自动升级） ----------
    const staticNpcs: StaticNpc[] = [];
    for (const npc of zone.npcs) {
        const visual = createHumanoid(new THREE.Color(npc.color).getHex());
        visual.group.position.set(npc.x, 0, npc.z);
        visual.group.scale.setScalar(1.05);
        scene.add(visual.group);
        staticNpcs.push({ model: isModelName(npc.id) ? npc.id : null, group: visual.group, upgraded: false });
    }

    // ---------- 选中目标环 ----------
    const targetRing = new THREE.Mesh(
        new THREE.RingGeometry(0.55, 0.72, 28),
        new THREE.MeshBasicMaterial({
            color: PALETTE.targetRing,
            transparent: true,
            opacity: 0.85,
            side: THREE.DoubleSide,
            depthWrite: false,
        })
    );
    targetRing.rotation.x = -Math.PI / 2;
    targetRing.position.y = 0.06;
    targetRing.visible = false;
    scene.add(targetRing);

    // ---------- 特效池（剑气弧 / 回春环 / 受击 / 死亡） ----------
    const effectPools: Record<ViewEffect["kind"], EffectMesh[]> = {
        slash: createRingPool(10, 0.35, 1.15, 24, Math.PI * 0.9, true),
        heal: createRingPool(8, 0.35, 0.55, 28, Math.PI * 2, false),
        hit: createBurstPool(8, 0.22),
        death: createBurstPool(8, 0.35),
    };

    /** 环形特效池：lieFlat 的网格默认躺在 XZ 平面；slash 用部分圆弧并预置 YXZ 旋转顺序。 */
    function createRingPool(
        count: number,
        inner: number,
        outer: number,
        segments: number,
        arc: number,
        isSlash: boolean
    ): EffectMesh[] {
        const geometry = new THREE.RingGeometry(inner, outer, segments, 1, -Math.PI / 2 - arc / 2, arc);
        const pool: EffectMesh[] = [];
        for (let i = 0; i < count; i += 1) {
            const material = new THREE.MeshBasicMaterial({
                color: 0xffffff,
                transparent: true,
                opacity: 1,
                side: THREE.DoubleSide,
                depthWrite: false,
                blending: THREE.AdditiveBlending,
            });
            const mesh = new THREE.Mesh(geometry, material);
            if (isSlash) {
                mesh.rotation.order = "YXZ";
                mesh.rotation.x = -Math.PI / 2;
            } else {
                mesh.rotation.x = -Math.PI / 2;
            }
            mesh.visible = false;
            mesh.renderOrder = 2;
            scene.add(mesh);
            pool.push({ mesh, material });
        }
        return pool;
    }

    /** 爆点特效池（二十面体）。 */
    function createBurstPool(count: number, radius: number): EffectMesh[] {
        const geometry = new THREE.IcosahedronGeometry(radius, 0);
        const pool: EffectMesh[] = [];
        for (let i = 0; i < count; i += 1) {
            const material = new THREE.MeshBasicMaterial({
                color: 0xffffff,
                transparent: true,
                opacity: 1,
                depthWrite: false,
                blending: THREE.AdditiveBlending,
            });
            const mesh = new THREE.Mesh(geometry, material);
            mesh.visible = false;
            mesh.renderOrder = 2;
            scene.add(mesh);
            pool.push({ mesh, material });
        }
        return pool;
    }

    // ---------- 投影 / 拾取复用对象 ----------
    const raycaster = new THREE.Raycaster();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const ndc = new THREE.Vector2();
    const groundHit = new THREE.Vector3();
    const projectVector = new THREE.Vector3();

    let viewWidth = 1;
    let viewHeight = 1;
    let visualClock = 0;

    function resize(newWidth: number, newHeight: number): void {
        viewWidth = Math.max(newWidth, 1);
        viewHeight = Math.max(newHeight, 1);
        renderer.setSize(viewWidth, viewHeight, false);
        camera.aspect = viewWidth / viewHeight;
        camera.updateProjectionMatrix();
    }

    function render(vm: ViewModel, dt: number): void {
        visualClock += dt;
        applyCamera(camera, vm);
        syncTargetRing(vm);
        syncPlayers(vm, dt);
        syncMonsters(vm, dt);
        syncDrops(vm);
        syncEffects(vm.effects);
        renderer.render(scene, camera);
    }

    function syncTargetRing(vm: ViewModel): void {
        const target = vm.target;
        if (!target) {
            targetRing.visible = false;
            return;
        }
        const monster = vm.monsters.find((entry) => entry.id === target.id);
        if (!monster || !monster.alive) {
            targetRing.visible = false;
            return;
        }
        targetRing.visible = true;
        targetRing.position.set(monster.x, 0.06, monster.z);
        targetRing.rotation.z = visualClock * 0.8;
    }

    function syncPlayers(vm: ViewModel, dt: number): void {
        const seen = new Set<string>();
        const others = PALETTE.otherPlayers;
        for (const player of vm.players) {
            if (!player.alive) continue;
            seen.add(player.id);
            const color = player.isSelf ? PALETTE.self : others[hashIndex(player.id, others.length)];
            let visual = playerVisuals.get(player.id);
            if (visual && needsModelSwap(visual, "cultivator")) {
                releaseEntityVisual(playerPool, visual);
                playerVisuals.delete(player.id);
                visual = undefined;
            }
            if (!visual) {
                visual = acquireEntityVisual(playerPool, "cultivator", color, player.x, player.z);
                playerVisuals.set(player.id, visual);
            }
            const moved = Math.hypot(player.x - visual.lastX, player.z - visual.lastZ) > 0.002;
            visual.lastX = player.x;
            visual.lastZ = player.z;
            visual.heading = player.heading;
            if (visual.kind === "model") {
                const root = visual.instance.root;
                root.visible = true;
                root.position.set(player.x, 0, player.z);
                root.rotation.y = player.heading;
                visual.instance.setMoving(moved);
                visual.instance.update(dt);
            } else {
                const group = visual.humanoid.group;
                group.visible = true;
                group.position.set(player.x, 0, player.z);
                group.rotation.y = player.heading;
                visual.humanoid.bodyMaterial.color.setHex(color);
            }
        }
        for (const [id, visual] of playerVisuals) {
            if (seen.has(id)) continue;
            releaseEntityVisual(playerPool, visual);
            playerVisuals.delete(id);
        }
    }

    function syncMonsters(vm: ViewModel, dt: number): void {
        const seen = new Set<number>();
        for (const monster of vm.monsters) {
            if (!monster.alive) continue;
            seen.add(monster.id);
            const preferred: ModelName | null = isModelName(monster.typeId) ? monster.typeId : null;
            let visual = monsterVisuals.get(monster.id);
            if (visual && needsModelSwap(visual, preferred)) {
                releaseEntityVisual(monsterPool, visual);
                monsterVisuals.delete(monster.id);
                visual = undefined;
            }
            if (!visual) {
                visual = acquireEntityVisual(monsterPool, preferred, new THREE.Color(monster.color).getHex(), monster.x, monster.z);
                monsterVisuals.set(monster.id, visual);
            }
            const moved = Math.hypot(monster.x - visual.lastX, monster.z - visual.lastZ) > 0.002;
            if (moved) visual.heading = Math.atan2(monster.x - visual.lastX, monster.z - visual.lastZ);
            visual.lastX = monster.x;
            visual.lastZ = monster.z;
            if (visual.kind === "model") {
                const root = visual.instance.root;
                root.visible = true;
                root.position.set(monster.x, 0, monster.z);
                root.rotation.y = visual.heading;
                visual.instance.setMoving(moved);
                visual.instance.update(dt);
            } else {
                const group = visual.humanoid.group;
                group.visible = true;
                group.position.set(monster.x, 0, monster.z);
                group.rotation.y = 0;
                const scale = 0.9 + (monster.radius - 0.55) * 1.1;
                group.scale.setScalar(Math.min(Math.max(scale, 0.75), 1.9));
                visual.humanoid.bodyMaterial.color.set(monster.color);
            }
        }
        for (const [id, visual] of monsterVisuals) {
            if (seen.has(id)) continue;
            releaseEntityVisual(monsterPool, visual);
            monsterVisuals.delete(id);
        }
    }

    function syncDrops(vm: ViewModel): void {
        const seen = new Set<number>();
        for (const drop of vm.drops) {
            seen.add(drop.id);
            let visual = dropVisuals.get(drop.id);
            if (!visual) {
                visual = acquireDrop(new THREE.Color(drop.color).getHex());
                dropVisuals.set(drop.id, visual);
            }
            visual.mesh.visible = true;
            visual.mesh.position.set(drop.x, drop.y, drop.z);
            visual.mesh.rotation.y = visualClock * 1.8 + drop.id;
        }
        for (const [id, visual] of dropVisuals) {
            if (seen.has(id)) continue;
            visual.mesh.visible = false;
            scene.remove(visual.mesh);
            dropPool.push(visual);
            dropVisuals.delete(id);
        }
    }

    function syncEffects(effects: ViewEffect[]): void {
        const counts: Record<ViewEffect["kind"], number> = { slash: 0, heal: 0, hit: 0, death: 0 };
        for (const effect of effects) {
            const pool = effectPools[effect.kind];
            const index = counts[effect.kind];
            counts[effect.kind] += 1;
            if (index >= pool.length) continue;
            const item = pool[index];
            const age = 1 - effect.ratio;
            item.mesh.visible = true;
            item.material.color.set(effect.color);
            item.material.opacity = effect.ratio;
            if (effect.kind === "slash") {
                item.mesh.position.set(effect.x, 0.22, effect.z);
                item.mesh.rotation.y = effect.heading;
                item.mesh.scale.setScalar(0.95 + effect.ratio * 0.35);
            } else if (effect.kind === "heal") {
                item.mesh.position.set(effect.x, 0.12, effect.z);
                item.mesh.scale.setScalar(0.7 + age * 2.4);
            } else {
                item.mesh.position.set(effect.x, effect.y, effect.z);
                item.mesh.scale.setScalar(0.6 + age * 1.6);
            }
        }
        for (const kind of Object.keys(effectPools) as ViewEffect["kind"][]) {
            const pool = effectPools[kind];
            for (let i = counts[kind]; i < pool.length; i += 1) pool[i].mesh.visible = false;
        }
    }

    function pickGround(clientX: number, clientY: number): Vec2 | null {
        const rect = canvas.getBoundingClientRect();
        ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
        raycaster.setFromCamera(ndc, camera);
        const hit = raycaster.ray.intersectPlane(groundPlane, groundHit);
        return hit ? { x: groundHit.x, z: groundHit.z } : null;
    }

    function project(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
        projectVector.set(x, y, z);
        projectVector.project(camera);
        const screenX = (projectVector.x * 0.5 + 0.5) * viewWidth;
        const screenY = (-projectVector.y * 0.5 + 0.5) * viewHeight;
        const visible =
            projectVector.z > -1 &&
            projectVector.z < 1 &&
            screenX >= -120 &&
            screenX <= viewWidth + 120 &&
            screenY >= -120 &&
            screenY <= viewHeight + 120;
        return { x: screenX, y: screenY, visible };
    }

    /** 并行载入全部 GLB：成功一个就升级静态占位；动态实体在下一次 sync 时切换。 */
    async function bootstrapModels(): Promise<void> {
        await Promise.all(
            MODEL_NAMES.map(async (name) => {
                const loaded = await loadModel(name);
                if (!loaded) return;
                if (disposed) {
                    disposeModel(loaded);
                    return;
                }
                loadedModels.set(name, loaded);
                for (const entry of staticNpcs) {
                    if (entry.model === name) upgradeNpc(entry);
                }
                for (const slot of obstacleSlots) upgradeObstacle(slot);
            })
        );
    }
    void bootstrapModels();

    function dispose(): void {
        disposed = true;
        shared.body.dispose();
        shared.head.dispose();
        shared.hair.dispose();
        shared.sword.dispose();
        dropGeometry.dispose();
        for (const pool of Object.values(effectPools)) {
            for (const item of pool) item.mesh.geometry.dispose();
        }
        targetRing.geometry.dispose();
        for (const texture of terrain.textures) texture.dispose();
        for (const loaded of loadedModels.values()) disposeModel(loaded);
        loadedModels.clear();
        modelPools.clear();
        renderer.dispose();
    }

    return { resize, render, pickGround, project, dispose };
}

/** 由任意字符串算一个稳定的颜色索引，保证同一玩家颜色不变。 */
function hashIndex(id: string, modulo: number): number {
    let hash = 0;
    for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
    return hash % modulo;
}

/** 半球光打底 + 一盏平行光当主光并投影。 */
function addLights(scene: THREE.Scene): void {
    scene.add(new THREE.HemisphereLight(PALETTE.hemiSky, PALETTE.hemiGround, 1.05));

    const sun = new THREE.DirectionalLight(PALETTE.sun, 2.1);
    sun.position.set(20, 34, 14);
    sun.castShadow = true;
    sun.shadow.mapSize.set(SHADOW.mapSize, SHADOW.mapSize);
    sun.shadow.camera.left = -SHADOW.extent;
    sun.shadow.camera.right = SHADOW.extent;
    sun.shadow.camera.top = SHADOW.extent;
    sun.shadow.camera.bottom = -SHADOW.extent;
    sun.shadow.camera.far = SHADOW.far;
    scene.add(sun);
}

/** 地形：地面、网格、营地石台、边界墙与静态障碍（先摆程序化树石，返回占位供 GLB 升级）。 */
function addTerrain(
    scene: THREE.Scene,
    content: Content,
    width: number,
    depth: number,
    centerX: number,
    centerZ: number,
    anisotropy: number
): TerrainBuild {
    const zone = content.zone;

    // 地面用程序化无缝贴图：明暗草地 + 苔藓/泥土斑块 + 草叶/碎石/裂纹，避免整片纯色。
    const textures = createGroundTextures(width / GROUND.tileSize, depth / GROUND.tileSize, anisotropy);
    const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(width, depth),
        new THREE.MeshStandardMaterial({
            color: 0xffffff,
            map: textures.map,
            bumpMap: textures.bumpMap,
            bumpScale: GROUND.bumpScale,
            roughness: 0.97,
            metalness: 0,
        })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(centerX, 0, centerZ);
    ground.receiveShadow = true;
    scene.add(ground);

    const gridSize = Math.max(width, depth);
    const grid = new THREE.GridHelper(gridSize, 16, PALETTE.gridMajor, PALETTE.gridMinor);
    grid.position.set(centerX, 0.02, centerZ);
    const gridMaterial = grid.material as THREE.LineBasicMaterial;
    gridMaterial.transparent = true;
    gridMaterial.opacity = GROUND.gridOpacity;
    gridMaterial.depthWrite = false;
    scene.add(grid);

    // 营地石台用低对比石板贴图，避免大圆盘在草地上显得像纯色占位。
    const campTextures = createCampTextures(anisotropy);
    const camp = new THREE.Mesh(
        new THREE.CircleGeometry(6, 36),
        new THREE.MeshStandardMaterial({
            color: 0xffffff,
            map: campTextures.map,
            bumpMap: campTextures.bumpMap,
            bumpScale: 0.03,
            roughness: 0.94,
            metalness: 0,
        })
    );
    camp.rotation.x = -Math.PI / 2;
    camp.position.set(zone.spawn.x, 0.03, zone.spawn.z);
    camp.receiveShadow = true;
    scene.add(camp);

    // 边界墙：四面矮墙标出可行走范围，不挡视线。
    const wallMaterial = new THREE.MeshStandardMaterial({ color: PALETTE.border, roughness: 0.9, metalness: 0 });
    const wallHeight = 1.1;
    const thickness = 0.5;
    const walls: { w: number; d: number; x: number; z: number }[] = [
        { w: width, d: thickness, x: centerX, z: zone.bounds.minZ },
        { w: width, d: thickness, x: centerX, z: zone.bounds.maxZ },
        { w: thickness, d: depth, x: zone.bounds.minX, z: centerZ },
        { w: thickness, d: depth, x: zone.bounds.maxX, z: centerZ },
    ];
    for (const wall of walls) {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(wall.w, wallHeight, wall.d), wallMaterial);
        mesh.position.set(wall.x, wallHeight / 2, wall.z);
        mesh.receiveShadow = true;
        mesh.castShadow = true;
        scene.add(mesh);
    }

    const trunkGeometry = new THREE.CylinderGeometry(0.18, 0.26, 1.2, 6);
    const trunkMaterial = new THREE.MeshStandardMaterial({ color: PALETTE.trunk, roughness: 0.95, metalness: 0 });
    const foliageGeometry = new THREE.ConeGeometry(1, 2.2, 8);
    const foliageMaterial = new THREE.MeshStandardMaterial({ color: PALETTE.foliage, roughness: 0.95, metalness: 0 });
    const topMaterial = new THREE.MeshStandardMaterial({ color: PALETTE.foliageTop, roughness: 0.95, metalness: 0 });
    const rockGeometry = new THREE.DodecahedronGeometry(1, 0);
    const rockMaterial = new THREE.MeshStandardMaterial({ color: PALETTE.rock, roughness: 0.92, metalness: 0.05 });

    const slots: ObstacleSlot[] = [];
    for (const obstacle of zone.obstacles) {
        const group = new THREE.Group();
        group.position.set(obstacle.x, 0, obstacle.z);

        if (obstacle.kind === "tree") {
            const trunk = new THREE.Mesh(trunkGeometry, trunkMaterial);
            trunk.position.y = 0.6;
            trunk.castShadow = true;
            trunk.receiveShadow = true;
            group.add(trunk);

            const foliageRadius = obstacle.r * 0.8;
            const lower = new THREE.Mesh(foliageGeometry, foliageMaterial);
            lower.scale.set(foliageRadius, obstacle.r * 0.9, foliageRadius);
            lower.position.y = 1.2 + obstacle.r * 0.9;
            lower.castShadow = true;
            group.add(lower);

            const upper = new THREE.Mesh(foliageGeometry, topMaterial);
            upper.scale.set(foliageRadius * 0.7, obstacle.r * 0.75, foliageRadius * 0.7);
            upper.position.y = 1.2 + obstacle.r * 1.9;
            upper.castShadow = true;
            group.add(upper);
        } else {
            const rock = new THREE.Mesh(rockGeometry, rockMaterial);
            rock.scale.set(obstacle.r, obstacle.r * 0.75, obstacle.r);
            rock.position.y = obstacle.r * 0.55;
            rock.rotation.set(0.3, obstacle.x * 0.7, 0.15);
            rock.castShadow = true;
            rock.receiveShadow = true;
            group.add(rock);
        }

        scene.add(group);
        slots.push({
            group,
            kind: obstacle.kind,
            radius: obstacle.r,
            x: obstacle.x,
            z: obstacle.z,
            upgraded: false,
        });
    }
    return { slots, textures: [textures, campTextures] };
}

/** 把 present 算好的相机姿态搬到 three 的相机上（这里不重算角度）。 */
function applyCamera(camera: THREE.PerspectiveCamera, vm: ViewModel): void {
    camera.position.set(vm.camera.position.x, vm.camera.position.y, vm.camera.position.z);
    camera.lookAt(vm.camera.target.x, vm.camera.target.y, vm.camera.target.z);
}
