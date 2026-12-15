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
import { MAX_PIXEL_RATIO, PALETTE, SHADOW } from "./palette.ts";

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
    addTerrain(scene, content, width, depth, centerX, centerZ);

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
    const playerVisuals = new Map<string, HumanoidVisual>();
    const monsterVisuals = new Map<number, HumanoidVisual>();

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

    // ---------- 静态 NPC ----------
    for (const npc of zone.npcs) {
        const visual = createHumanoid(new THREE.Color(npc.color).getHex());
        visual.group.position.set(npc.x, 0, npc.z);
        visual.group.scale.setScalar(1.05);
        scene.add(visual.group);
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
        syncPlayers(vm);
        syncMonsters(vm);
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

    function syncPlayers(vm: ViewModel): void {
        const seen = new Set<string>();
        const others = PALETTE.otherPlayers;
        for (const player of vm.players) {
            if (!player.alive) continue;
            seen.add(player.id);
            let visual = playerVisuals.get(player.id);
            if (!visual) {
                visual = acquireHumanoid(playerPool, PALETTE.self);
                playerVisuals.set(player.id, visual);
            }
            visual.group.visible = true;
            visual.group.position.set(player.x, 0, player.z);
            visual.group.rotation.y = player.heading;
            const color = player.isSelf ? PALETTE.self : others[hashIndex(player.id, others.length)];
            visual.bodyMaterial.color.setHex(color);
        }
        for (const [id, visual] of playerVisuals) {
            if (seen.has(id)) continue;
            releaseHumanoid(playerPool, visual);
            playerVisuals.delete(id);
        }
    }

    function syncMonsters(vm: ViewModel): void {
        const seen = new Set<number>();
        for (const monster of vm.monsters) {
            if (!monster.alive) continue;
            seen.add(monster.id);
            let visual = monsterVisuals.get(monster.id);
            if (!visual) {
                visual = acquireHumanoid(monsterPool, new THREE.Color(monster.color).getHex());
                monsterVisuals.set(monster.id, visual);
            }
            visual.group.visible = true;
            visual.group.position.set(monster.x, 0, monster.z);
            visual.group.rotation.y = 0;
            const scale = 0.9 + (monster.radius - 0.55) * 1.1;
            visual.group.scale.setScalar(Math.min(Math.max(scale, 0.75), 1.9));
            visual.bodyMaterial.color.set(monster.color);
        }
        for (const [id, visual] of monsterVisuals) {
            if (seen.has(id)) continue;
            releaseHumanoid(monsterPool, visual);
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

    function dispose(): void {
        shared.body.dispose();
        shared.head.dispose();
        shared.hair.dispose();
        shared.sword.dispose();
        dropGeometry.dispose();
        for (const pool of Object.values(effectPools)) {
            for (const item of pool) item.mesh.geometry.dispose();
        }
        targetRing.geometry.dispose();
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

/** 地形：地面、网格、营地石台、边界墙与静态障碍。只在初始化时创建一次。 */
function addTerrain(
    scene: THREE.Scene,
    content: Content,
    width: number,
    depth: number,
    centerX: number,
    centerZ: number
): void {
    const zone = content.zone;

    const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(width, depth),
        new THREE.MeshStandardMaterial({ color: PALETTE.ground, roughness: 0.98, metalness: 0 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(centerX, 0, centerZ);
    ground.receiveShadow = true;
    scene.add(ground);

    const gridSize = Math.max(width, depth);
    const grid = new THREE.GridHelper(gridSize, 16, PALETTE.gridMajor, PALETTE.gridMinor);
    grid.position.set(centerX, 0.02, centerZ);
    scene.add(grid);

    const camp = new THREE.Mesh(
        new THREE.CircleGeometry(6, 36),
        new THREE.MeshStandardMaterial({ color: PALETTE.camp, roughness: 0.95, metalness: 0 })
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
    }
}

/** 把 present 算好的相机姿态搬到 three 的相机上（这里不重算角度）。 */
function applyCamera(camera: THREE.PerspectiveCamera, vm: ViewModel): void {
    camera.position.set(vm.camera.position.x, vm.camera.position.y, vm.camera.position.z);
    camera.lookAt(vm.camera.target.x, vm.camera.target.y, vm.camera.target.z);
}
