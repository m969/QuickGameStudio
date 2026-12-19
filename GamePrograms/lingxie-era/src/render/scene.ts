/**
 * render · 3D 场景
 *
 * 定位：五层架构里唯一 import three 的地方（TEMPLATE-SPEC §3）。
 *       职责只有"把 ViewModel 摆到场景里并渲染"，不含任何规则计算：
 *       位置、朝向、相机姿态全部由 present 算好。
 * 视觉：墨青仙山 + 青铜机关天工城 + 紫色坠星残境 + 青蓝灵能光带。
 *
 * 输入：
 *   createScene(canvas)                 创建渲染器与静态场景（地面 / 天工城 / 残境 / 灯光）
 *   scene.render(vm, dt)                每帧应用视图数据（实体池与特效池复用，不每帧新建）
 *   scene.pickGround(clientX, clientY)  屏幕坐标 → 地面 y=0 世界点（client 做点击拾取用）
 *   scene.resize(width, height)         画布尺寸变化
 *
 * 副作用：持有 WebGL 上下文与 GPU 资源；dispose() 释放。
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { HUB, RIFT, WORLD_BOUNDS } from "../kernel/index.ts";
import { CAMERA_FOV } from "../present/camera.ts";
import {
    MAX_RINGS,
    MAX_SPARKS,
    SPARK_LIFE,
    SPARK_SIZE,
    type ViewModel,
} from "../present/presenter.ts";
import { createModelLibrary, type ModelKey, type ModelLibrary } from "./models.ts";
import { MAX_PIXEL_RATIO, MAX_PROJECTILES, PALETTE, RING_COLORS, SHADOW, SPARK_COLORS } from "./palette.ts";

/** 场景句柄：client 只依赖这四个成员。 */
export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel, dt: number): void;
    /** 世界坐标 → 屏幕像素（视口坐标）；在相机背后或视口外返回 null。 */
    project(x: number, y: number, z: number): { x: number; y: number } | null;
    /** 屏幕像素坐标 → 地面上的世界点；射线打不到地面时返回 null。 */
    pickGround(clientX: number, clientY: number): { x: number; z: number } | null;
    dispose(): void;
}

interface MonsterVisual {
    group: THREE.Group;
    rings: THREE.Mesh[];
}

interface NodeVisual {
    group: THREE.Group;
    crystal: THREE.Object3D;
}

interface PlayerVisual {
    group: THREE.Group;
}

/** 由字符串算一个稳定的 0..n-1 下标（多人配色用，不依赖随机数）。 */
function hashIndex(text: string, count: number): number {
    let sum = 0;
    for (let i = 0; i < text.length; i += 1) sum = (sum * 31 + text.charCodeAt(i)) >>> 0;
    return sum % count;
}

/** 把颜色压暗作为自发光底色（RGB 各自乘系数，返回十六进制整数）。 */
function darkenColor(hex: number, factor: number): number {
    const color = new THREE.Color(hex);
    return color.multiplyScalar(factor).getHex();
}

/** 创建渲染器与场景。静态地形与灯光只在创建时搭一次；实体 / 特效按快照增量复用。 */
export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.NoToneMapping;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(PALETTE.background);
    scene.fog = new THREE.Fog(PALETTE.fog, 44, 96);

    const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.1, 220);

    const lights = addLights(scene);
    addStaticWorld(scene);

    // ---- GLB 模型库：异步加载完成后整体替换程序化实体模型（失败则继续用程序化回退） ----
    const models = createModelLibrary();
    void models.loadAll();
    let visualsModelVersion = 0;

    // ---- 动态实体容器 ----
    const playerVisuals = new Map<string, PlayerVisual>();
    const monsterVisuals = new Map<number, MonsterVisual>();
    const nodeVisuals = new Map<string, NodeVisual>();
    const targetRing = createTargetRing();
    scene.add(targetRing);

    const projectilePool = createProjectilePool();
    scene.add(projectilePool);
    const sparkPool = createSparkPool();
    scene.add(sparkPool);
    const ringPool = createRingPool();
    scene.add(ringPool);

    // 预建颜色对象，避免每帧 new。
    const sparkColors: Record<string, THREE.Color> = {};
    for (const [key, value] of Object.entries(SPARK_COLORS)) sparkColors[key] = new THREE.Color(value);
    const ringColors: Record<string, THREE.Color> = {};
    for (const [key, value] of Object.entries(RING_COLORS)) ringColors[key] = new THREE.Color(value);
    const swordColor = new THREE.Color(PALETTE.sword);
    const swarmColor = new THREE.Color(PALETTE.swarm);

    const raycaster = new THREE.Raycaster();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const ndc = new THREE.Vector2();
    const groundHit = new THREE.Vector3();
    const projectPoint = new THREE.Vector3();
    const scratch = new THREE.Object3D();
    const scratchColor = new THREE.Color();

    function resize(width: number, height: number): void {
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
    }

    /** 模型库版本变化时清空实体缓存，下一帧按当前可用模板重建（GLB 或程序化回退）。 */
    function clearVisuals(): void {
        for (const visual of playerVisuals.values()) scene.remove(visual.group);
        playerVisuals.clear();
        for (const visual of monsterVisuals.values()) scene.remove(visual.group);
        monsterVisuals.clear();
        for (const visual of nodeVisuals.values()) scene.remove(visual.group);
        nodeVisuals.clear();
    }

    function render(vm: ViewModel, _dt: number): void {
        if (models.version !== visualsModelVersion) {
            visualsModelVersion = models.version;
            clearVisuals();
        }
        applyCamera(camera, vm);

        syncPlayers(scene, playerVisuals, vm, models);
        syncMonsters(scene, monsterVisuals, vm, models);
        syncNodes(scene, nodeVisuals, vm, models);
        syncProjectiles(projectilePool, vm, scratch, swordColor, swarmColor);
        syncTargetRing(targetRing, vm);
        syncEffects(sparkPool, ringPool, vm, scratch, sparkColors, ringColors, scratchColor);
        syncRift(lights.riftLight, lights.beacon, vm);

        renderer.render(scene, camera);
    }

    function project(x: number, y: number, z: number): { x: number; y: number } | null {
        projectPoint.set(x, y, z).project(camera);
        if (projectPoint.z < -1 || projectPoint.z > 1) return null;
        if (projectPoint.x < -1.1 || projectPoint.x > 1.1 || projectPoint.y < -1.1 || projectPoint.y > 1.1) return null;
        const rect = canvas.getBoundingClientRect();
        return {
            x: rect.left + (projectPoint.x * 0.5 + 0.5) * rect.width,
            y: rect.top + (-projectPoint.y * 0.5 + 0.5) * rect.height,
        };
    }

    function pickGround(clientX: number, clientY: number): { x: number; z: number } | null {
        const rect = canvas.getBoundingClientRect();
        ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
        raycaster.setFromCamera(ndc, camera);
        const hit = raycaster.ray.intersectPlane(groundPlane, groundHit);
        return hit ? { x: groundHit.x, z: groundHit.z } : null;
    }

    function dispose(): void {
        scene.traverse((object) => {
            const mesh = object as THREE.Mesh;
            if (mesh.geometry) mesh.geometry.dispose();
            const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
            if (Array.isArray(material)) {
                for (const item of material) item.dispose();
            } else if (material) {
                material.dispose();
            }
        });
        models.dispose();
        renderer.dispose();
    }

    return { resize, render, project, pickGround, dispose };
}

/* ============================================================
 * 灯光与静态世界
 * ============================================================ */

function addLights(scene: THREE.Scene): { riftLight: THREE.PointLight; beacon: THREE.Mesh } {
    scene.add(new THREE.HemisphereLight(PALETTE.hemiSky, PALETTE.hemiGround, 1.05));

    const sun = new THREE.DirectionalLight(PALETTE.sun, 2.05);
    sun.position.set(22, 38, 14);
    sun.castShadow = true;
    sun.shadow.mapSize.set(SHADOW.mapSize, SHADOW.mapSize);
    sun.shadow.camera.left = -SHADOW.extent;
    sun.shadow.camera.right = SHADOW.extent;
    sun.shadow.camera.top = SHADOW.extent;
    sun.shadow.camera.bottom = -SHADOW.extent;
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = SHADOW.far;
    sun.shadow.bias = -0.0004;
    scene.add(sun);

    const hubLight = new THREE.PointLight(PALETTE.hubGlow, 18, 22, 2);
    hubLight.position.set(HUB.x, 4.2, HUB.z);
    scene.add(hubLight);

    const riftLight = new THREE.PointLight(PALETTE.beacon, 6, 30, 2);
    riftLight.position.set(RIFT.x, 5.5, RIFT.z);
    scene.add(riftLight);

    // 潮汐激活时出现在残境上空的光柱
    const beacon = new THREE.Mesh(
        new THREE.CylinderGeometry(0.16, 0.5, 12, 10, 1, true),
        new THREE.MeshBasicMaterial({
            color: PALETTE.beacon,
            transparent: true,
            opacity: 0.32,
            depthWrite: false,
            side: THREE.DoubleSide,
        })
    );
    beacon.position.set(RIFT.x, 6.2, RIFT.z);
    beacon.visible = false;
    scene.add(beacon);

    return { riftLight, beacon };
}

/** 静态世界：地面、网格、边界墙、灵能路径、天工城平台与牌坊、坠星残境坑与水晶。 */
function addStaticWorld(scene: THREE.Scene): void {
    const width = WORLD_BOUNDS.maxX - WORLD_BOUNDS.minX;
    const depth = WORLD_BOUNDS.maxZ - WORLD_BOUNDS.minZ;

    // 地面
    const ground = new THREE.Mesh(
        new THREE.BoxGeometry(width + 6, 0.4, depth + 6),
        new THREE.MeshStandardMaterial({ color: PALETTE.ground, roughness: 0.95, metalness: 0 })
    );
    ground.position.y = -0.2;
    ground.receiveShadow = true;
    scene.add(ground);

    const grid = new THREE.GridHelper(width, width / 2, PALETTE.gridMajor, PALETTE.gridMinor);
    grid.position.y = 0.015;
    const gridMaterial = grid.material as THREE.Material;
    gridMaterial.transparent = true;
    gridMaterial.opacity = 0.34;
    gridMaterial.depthWrite = false;
    scene.add(grid);

    // 边界矮墙：视觉上的地图边界（规则层另外用 clampToBounds 兜底）
    const wallMaterial = new THREE.MeshStandardMaterial({ color: PALETTE.border, roughness: 0.75, metalness: 0.25 });
    const walls: Array<[number, number, number, number, number]> = [
        [width + 1, 0.7, 0.6, 0, WORLD_BOUNDS.maxZ],
        [width + 1, 0.7, 0.6, 0, WORLD_BOUNDS.minZ],
        [0.6, 0.7, depth + 1, WORLD_BOUNDS.maxX, 0],
        [0.6, 0.7, depth + 1, WORLD_BOUNDS.minX, 0],
    ];
    for (const [w, h, d, x, z] of walls) {
        const wall = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMaterial);
        wall.position.set(x, h / 2, z);
        wall.castShadow = true;
        wall.receiveShadow = true;
        scene.add(wall);
    }

    // 灵能路径：天工城 → 青冥岭 → 坠星残境（纯视觉引导）
    addPathStrip(scene, HUB.x, HUB.z, 0, 4, 2.2, PALETTE.path);
    addPathStrip(scene, 0, 4, RIFT.x - 4, RIFT.z - 4, 2.2, PALETTE.path);

    addHub(scene);
    addRift(scene);
    addEdgeCrystals(scene);
}

/** 一条贴地的矩形光带。 */
function addPathStrip(scene: THREE.Scene, ax: number, az: number, bx: number, bz: number, width: number, color: number): void {
    const dx = bx - ax;
    const dz = bz - az;
    const length = Math.hypot(dx, dz);
    const material = new THREE.MeshStandardMaterial({
        color,
        roughness: 0.85,
        metalness: 0.1,
        emissive: 0x06151c,
        emissiveIntensity: 0.6,
    });
    const strip = new THREE.Mesh(new THREE.BoxGeometry(width, 0.03, length), material);
    strip.position.set((ax + bx) / 2, 0.022, (az + bz) / 2);
    strip.rotation.y = Math.atan2(dx, dz);
    strip.receiveShadow = true;
    scene.add(strip);
}

/** 天工城：圆形平台 + 金边 + 灵能环 + 四根青铜柱 + 东侧牌坊。 */
function addHub(scene: THREE.Scene): void {
    const platform = new THREE.Mesh(
        new THREE.CylinderGeometry(HUB.radius, HUB.radius + 0.25, 0.28, 64),
        new THREE.MeshStandardMaterial({ color: PALETTE.hubPlatform, roughness: 0.8, metalness: 0.2 })
    );
    platform.position.set(HUB.x, 0.14, HUB.z);
    platform.receiveShadow = true;
    scene.add(platform);

    const outerRing = new THREE.Mesh(
        new THREE.TorusGeometry(HUB.radius - 0.35, 0.08, 8, 80),
        new THREE.MeshStandardMaterial({
            color: PALETTE.hubGold,
            emissive: PALETTE.hubGold,
            emissiveIntensity: 0.45,
            metalness: 0.65,
            roughness: 0.35,
        })
    );
    outerRing.rotation.x = -Math.PI / 2;
    outerRing.position.set(HUB.x, 0.32, HUB.z);
    scene.add(outerRing);

    for (const radius of [6, 2.6]) {
        const ring = new THREE.Mesh(
            new THREE.TorusGeometry(radius, 0.04, 8, 64),
            new THREE.MeshStandardMaterial({
                color: PALETTE.hubGlow,
                emissive: PALETTE.hubGlow,
                emissiveIntensity: 1.1,
                roughness: 0.3,
            })
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(HUB.x, 0.33, HUB.z);
        scene.add(ring);
    }

    // 中心灵能圆盘（纯贴地，不挡出生点）
    const coreDisc = new THREE.Mesh(
        new THREE.CylinderGeometry(2.3, 2.3, 0.04, 48),
        new THREE.MeshBasicMaterial({ color: PALETTE.hubGlow, transparent: true, opacity: 0.12, depthWrite: false })
    );
    coreDisc.position.set(HUB.x, 0.3, HUB.z);
    scene.add(coreDisc);

    // 四根青铜柱
    const pillarMaterial = new THREE.MeshStandardMaterial({
        color: PALETTE.hubPillar,
        roughness: 0.45,
        metalness: 0.55,
    });
    const gemMaterial = new THREE.MeshStandardMaterial({
        color: PALETTE.hubGlow,
        emissive: PALETTE.hubGlow,
        emissiveIntensity: 1.4,
        roughness: 0.25,
    });
    for (let i = 0; i < 4; i += 1) {
        const angle = (i / 4) * Math.PI * 2 + Math.PI / 4;
        const px = HUB.x + Math.cos(angle) * 7.4;
        const pz = HUB.z + Math.sin(angle) * 7.4;
        const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.7, 2.3, 0.7), pillarMaterial);
        pillar.position.set(px, 1.3, pz);
        pillar.castShadow = true;
        scene.add(pillar);

        const cap = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.16, 0.95), pillarMaterial);
        cap.position.set(px, 2.55, pz);
        cap.castShadow = true;
        scene.add(cap);

        const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.26, 0), gemMaterial);
        gem.position.set(px, 2.95, pz);
        scene.add(gem);
    }

    // 东侧牌坊（朝向青冥岭）
    const gateX = HUB.x + 8.6;
    for (const side of [-1, 1]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.55, 3.3, 0.55), pillarMaterial);
        post.position.set(gateX, 1.85, HUB.z + side * 1.65);
        post.castShadow = true;
        scene.add(post);
    }
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.5, 4.3), pillarMaterial);
    lintel.position.set(gateX, 3.55, HUB.z);
    lintel.castShadow = true;
    scene.add(lintel);
    const glowBar = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 0.14, 3.2),
        new THREE.MeshStandardMaterial({
            color: PALETTE.hubGlow,
            emissive: PALETTE.hubGlow,
            emissiveIntensity: 1.6,
            roughness: 0.3,
        })
    );
    glowBar.position.set(gateX - 0.38, 3.42, HUB.z);
    scene.add(glowBar);
}

/** 坠星残境：暗色圆形裂谷 + 紫环 + 内圈 + 中央光柱占位（光柱显隐由潮汐控制）。 */
function addRift(scene: THREE.Scene): void {
    const dish = new THREE.Mesh(
        new THREE.CylinderGeometry(RIFT.radius, RIFT.radius, 0.12, 64),
        new THREE.MeshStandardMaterial({ color: PALETTE.riftGround, roughness: 0.92, metalness: 0.12 })
    );
    dish.position.set(RIFT.x, 0.06, RIFT.z);
    dish.receiveShadow = true;
    scene.add(dish);

    const outerRing = new THREE.Mesh(
        new THREE.TorusGeometry(RIFT.radius - 0.5, 0.09, 8, 80),
        new THREE.MeshStandardMaterial({
            color: PALETTE.riftRing,
            emissive: PALETTE.riftRing,
            emissiveIntensity: 0.55,
            roughness: 0.35,
        })
    );
    outerRing.rotation.x = -Math.PI / 2;
    outerRing.position.set(RIFT.x, 0.13, RIFT.z);
    scene.add(outerRing);

    const midRing = new THREE.Mesh(
        new THREE.TorusGeometry(6, 0.04, 8, 64),
        new THREE.MeshStandardMaterial({
            color: PALETTE.riftRing,
            emissive: PALETTE.riftRing,
            emissiveIntensity: 0.65,
            roughness: 0.35,
        })
    );
    midRing.rotation.x = -Math.PI / 2;
    midRing.position.set(RIFT.x, 0.14, RIFT.z);
    scene.add(midRing);

    const crater = new THREE.Mesh(
        new THREE.CylinderGeometry(3.1, 3.4, 0.06, 32),
        new THREE.MeshStandardMaterial({ color: 0x141a29, roughness: 0.9, metalness: 0.25 })
    );
    crater.position.set(RIFT.x, 0.15, RIFT.z);
    scene.add(crater);

    // 残境边缘的紫水晶簇（装饰，不参与采集）
    const crystalMaterial = new THREE.MeshStandardMaterial({
        color: PALETTE.riftCrystal,
        emissive: PALETTE.riftCrystal,
        emissiveIntensity: 0.55,
        roughness: 0.3,
        metalness: 0.15,
    });
    for (let i = 0; i < 9; i += 1) {
        const angle = (i / 9) * Math.PI * 2 + 0.4;
        const radius = RIFT.radius + 1.1;
        const height = 1.1 + (i % 3) * 0.55;
        const crystal = new THREE.Mesh(new THREE.ConeGeometry(0.42, height, 5), crystalMaterial);
        crystal.position.set(RIFT.x + Math.cos(angle) * radius, height / 2, RIFT.z + Math.sin(angle) * radius);
        crystal.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.12;
        crystal.castShadow = true;
        scene.add(crystal);
    }
}

/** 地图边缘的装饰岩石与水晶簇，避免大片场地只有网格。 */
function addEdgeCrystals(scene: THREE.Scene): void {
    const rockMaterial = new THREE.MeshStandardMaterial({ color: 0x232d3c, roughness: 0.95, metalness: 0.05 });
    const crystalMaterial = new THREE.MeshStandardMaterial({
        color: 0x31506a,
        emissive: 0x123244,
        emissiveIntensity: 0.7,
        roughness: 0.4,
        metalness: 0.1,
    });
    const spots: Array<[number, number, number, number]> = [
        [-27, -18, 1.8, 1],
        [26, -22, 2.2, 0],
        [-28, 28, 2.0, 0],
        [29, 2, 1.6, 1],
        [-2, 30, 1.9, 1],
        [-30, -28, 2.4, 0],
        [0, -28, 1.5, 1],
    ];
    spots.forEach(([x, z, size, kind], index) => {
        const rock = new THREE.Mesh(new RoundedBoxGeometry(size, size * 0.7, size, 2, 0.18), rockMaterial);
        rock.position.set(x, size * 0.35, z);
        rock.rotation.y = index * 0.8;
        rock.castShadow = true;
        rock.receiveShadow = true;
        scene.add(rock);
        if (kind === 1) {
            const gem = new THREE.Mesh(new THREE.OctahedronGeometry(size * 0.32, 0), crystalMaterial);
            gem.position.set(x + size * 0.35, size * 0.95, z - size * 0.25);
            gem.rotation.y = index;
            scene.add(gem);
        }
    });
}

/* ============================================================
 * 实体同步
 * ============================================================ */

/** 玩家模型：锥台道袍身体 + 头 + 斗篷环 + 脚底光环 + 悬浮灵械核心。 */
/** 把远端玩家 GLB 模型里的 PlayerBody / PlayerGlow 材质染成该玩家的专属色。 */
function tintPlayerModel(root: THREE.Object3D, colorHex: number): void {
    const color = new THREE.Color(colorHex);
    const darkEmissive = color.clone().multiplyScalar(0.22);
    const replace = (material: THREE.Material): THREE.Material => {
        const standard = material as THREE.MeshStandardMaterial;
        if (standard.name !== "PlayerBody" && standard.name !== "PlayerGlow") return material;
        const next = standard.clone() as THREE.MeshStandardMaterial;
        if (standard.name === "PlayerBody") {
            next.color.copy(color);
            next.emissive.copy(darkEmissive);
            next.emissiveIntensity = 0.6;
        } else {
            next.color.copy(color);
            next.emissive.copy(color);
            next.emissiveIntensity = 1.9;
        }
        return next;
    };
    root.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(material)) mesh.material = material.map(replace);
        else if (material) mesh.material = replace(material);
    });
}

function createPlayerGroup(id: string, isSelf: boolean, models: ModelLibrary): THREE.Group {
    const template = models.get("player");
    if (template) {
        const group = template.clone(true) as THREE.Group;
        if (!isSelf) tintPlayerModel(group, PALETTE.remoteColors[hashIndex(id, PALETTE.remoteColors.length)]);
        return group;
    }

    const group = new THREE.Group();
    const color = isSelf ? PALETTE.player : PALETTE.remoteColors[hashIndex(id, PALETTE.remoteColors.length)];
    const bodyMaterial = new THREE.MeshStandardMaterial({
        color,
        emissive: darkenColor(color, 0.22),
        emissiveIntensity: 0.55,
        roughness: 0.42,
        metalness: 0.18,
    });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.52, 1.05, 8), bodyMaterial);
    body.position.y = 0.82;
    body.castShadow = true;
    group.add(body);

    const head = new THREE.Mesh(
        new THREE.SphereGeometry(0.25, 14, 10),
        new THREE.MeshStandardMaterial({ color: PALETTE.skin, roughness: 0.7, metalness: 0.02 })
    );
    head.position.y = 1.56;
    head.castShadow = true;
    group.add(head);

    const mantle = new THREE.Mesh(
        new THREE.TorusGeometry(0.44, 0.07, 8, 20),
        new THREE.MeshStandardMaterial({
            color: PALETTE.hubGold,
            emissive: PALETTE.hubGold,
            emissiveIntensity: 0.35,
            roughness: 0.35,
            metalness: 0.6,
        })
    );
    mantle.rotation.x = -Math.PI / 2;
    mantle.position.y = 1.16;
    group.add(mantle);

    const baseRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.58, 0.045, 6, 28),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, depthWrite: false })
    );
    baseRing.rotation.x = -Math.PI / 2;
    baseRing.position.y = 0.06;
    group.add(baseRing);

    const core = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.14, 0),
        new THREE.MeshStandardMaterial({
            color: PALETTE.hubGold,
            emissive: PALETTE.hubGold,
            emissiveIntensity: 1.5,
            roughness: 0.3,
        })
    );
    core.position.set(0.58, 1.88, 0);
    group.add(core);

    return group;
}

function syncPlayers(scene: THREE.Scene, visuals: Map<string, PlayerVisual>, vm: ViewModel, models: ModelLibrary): void {
    for (const visual of visuals.values()) visual.group.visible = false;

    for (const player of vm.players) {
        let visual = visuals.get(player.id);
        if (!visual) {
            const group = createPlayerGroup(player.id, player.isSelf, models);
            scene.add(group);
            visual = { group };
            visuals.set(player.id, visual);
        }
        visual.group.visible = true;
        visual.group.position.set(player.x, 0, player.z);
        visual.group.rotation.y = player.heading;
    }
}

/** 优先用 GLB 模型模板；文件未加载 / 加载失败时回退程序化几何。 */
function createMonsterVisual(typeId: string, models: ModelLibrary): MonsterVisual {
    const template = models.get(`monster-${typeId}` as ModelKey);
    if (template) {
        const group = template.clone(true) as THREE.Group;
        const rings: THREE.Mesh[] = [];
        for (const name of ["RingA", "RingB"]) {
            const found = group.getObjectByName(name);
            if (found) rings.push(found as THREE.Mesh);
        }
        return { group, rings };
    }
    return createMonsterGroup(typeId);
}

/** 按怪物类型搭程序化回退模型（所有位置都以脚底 y=0 为基准，缩放由 def.scale 统一控制）。 */
function createMonsterGroup(typeId: string): MonsterVisual {
    const group = new THREE.Group();
    const rings: THREE.Mesh[] = [];
    const eyeMaterial = new THREE.MeshStandardMaterial({
        color: PALETTE.monsterEyeRed,
        emissive: PALETTE.monsterEyeRed,
        emissiveIntensity: 1.9,
        roughness: 0.2,
    });

    if (typeId === "wolf") {
        const material = new THREE.MeshStandardMaterial({ color: PALETTE.monsterNeutral, roughness: 0.55, metalness: 0.45, flatShading: true });
        const body = new THREE.Mesh(new RoundedBoxGeometry(0.95, 0.48, 0.52, 2, 0.1), material);
        body.position.y = 0.62;
        body.castShadow = true;
        group.add(body);

        const head = new THREE.Mesh(new RoundedBoxGeometry(0.44, 0.38, 0.42, 2, 0.08), material);
        head.position.set(0, 0.84, 0.42);
        head.castShadow = true;
        group.add(head);

        for (const side of [-1, 1]) {
            const ear = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.22, 4), material);
            ear.position.set(side * 0.16, 1.08, 0.38);
            group.add(ear);
            const eye = new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 6), eyeMaterial);
            eye.position.set(side * 0.14, 0.88, 0.64);
            group.add(eye);
            for (const legX of [-0.28, 0.28]) {
                const leg = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.42, 0.16), material);
                leg.position.set(legX, 0.22, side * 0.18);
                leg.castShadow = true;
                group.add(leg);
            }
        }
        return { group, rings };
    }

    if (typeId === "golem") {
        const material = new THREE.MeshStandardMaterial({ color: PALETTE.monsterGolem, roughness: 0.5, metalness: 0.55, flatShading: true });
        const body = new THREE.Mesh(new RoundedBoxGeometry(0.8, 0.95, 0.66, 2, 0.12), material);
        body.position.y = 0.78;
        body.castShadow = true;
        group.add(body);

        const head = new THREE.Mesh(new RoundedBoxGeometry(0.42, 0.36, 0.4, 2, 0.08), material);
        head.position.y = 1.42;
        head.castShadow = true;
        group.add(head);

        for (const side of [-1, 1]) {
            const shoulder = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, 0.4), material);
            shoulder.position.set(side * 0.55, 1.12, 0);
            shoulder.castShadow = true;
            group.add(shoulder);
            const arm = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.62, 0.24), material);
            arm.position.set(side * 0.58, 0.66, 0.05);
            arm.castShadow = true;
            group.add(arm);
            const leg = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.44, 0.28), material);
            leg.position.set(side * 0.22, 0.22, 0);
            leg.castShadow = true;
            group.add(leg);
            const eye = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 6), eyeMaterial);
            eye.position.set(side * 0.12, 1.44, 0.21);
            group.add(eye);
        }
        const core = new THREE.Mesh(
            new THREE.SphereGeometry(0.15, 10, 8),
            new THREE.MeshStandardMaterial({
                color: PALETTE.monsterCoreGold,
                emissive: PALETTE.monsterCoreGold,
                emissiveIntensity: 1.6,
                roughness: 0.25,
            })
        );
        core.position.set(0, 0.9, 0.34);
        group.add(core);
        return { group, rings };
    }

    if (typeId === "wraith") {
        const material = new THREE.MeshStandardMaterial({
            color: PALETTE.monsterWraith,
            emissive: darkenColor(PALETTE.monsterWraith, 0.4),
            emissiveIntensity: 0.8,
            roughness: 0.35,
            metalness: 0.25,
            flatShading: true,
        });
        const body = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), material);
        body.position.y = 1.1;
        body.castShadow = true;
        group.add(body);

        const core = new THREE.Mesh(
            new THREE.SphereGeometry(0.18, 10, 8),
            new THREE.MeshStandardMaterial({
                color: PALETTE.monsterEyeCyan,
                emissive: PALETTE.monsterEyeCyan,
                emissiveIntensity: 1.8,
                roughness: 0.2,
            })
        );
        core.position.y = 1.1;
        group.add(core);

        const ring = new THREE.Mesh(
            new THREE.TorusGeometry(0.72, 0.045, 6, 24),
            new THREE.MeshStandardMaterial({
                color: PALETTE.monsterEyeCyan,
                emissive: PALETTE.monsterEyeCyan,
                emissiveIntensity: 1.2,
                roughness: 0.3,
            })
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.55;
        group.add(ring);
        rings.push(ring);
        return { group, rings };
    }

    // boss：陨星傀
    const bodyMaterial = new THREE.MeshStandardMaterial({
        color: PALETTE.bossBody,
        roughness: 0.42,
        metalness: 0.6,
        flatShading: true,
    });
    const body = new THREE.Mesh(new RoundedBoxGeometry(1.5, 1.25, 1.35, 2, 0.16), bodyMaterial);
    body.position.y = 1.02;
    body.castShadow = true;
    group.add(body);

    const head = new THREE.Mesh(new RoundedBoxGeometry(0.64, 0.5, 0.56, 2, 0.1), bodyMaterial);
    head.position.y = 1.96;
    head.castShadow = true;
    group.add(head);

    const core = new THREE.Mesh(
        new THREE.SphereGeometry(0.32, 16, 12),
        new THREE.MeshStandardMaterial({
            color: PALETTE.bossCore,
            emissive: PALETTE.bossCore,
            emissiveIntensity: 2.1,
            roughness: 0.25,
        })
    );
    core.position.set(0, 1.12, 0.74);
    group.add(core);

    for (const side of [-1, 1]) {
        const horn = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.55, 4), bodyMaterial);
        horn.position.set(side * 0.34, 2.35, 0);
        horn.rotation.z = side * -0.25;
        horn.castShadow = true;
        group.add(horn);
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), eyeMaterial);
        eye.position.set(side * 0.19, 2.0, 0.3);
        group.add(eye);
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.68, 0.52), bodyMaterial);
        leg.position.set(side * 0.48, 0.34, 0);
        leg.castShadow = true;
        group.add(leg);
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.92, 0.42), bodyMaterial);
        arm.position.set(side * 0.96, 1.12, 0.05);
        arm.castShadow = true;
        group.add(arm);
    }

    const ringMaterial = new THREE.MeshStandardMaterial({
        color: PALETTE.monsterCoreGold,
        emissive: PALETTE.monsterCoreGold,
        emissiveIntensity: 1.3,
        roughness: 0.3,
        metalness: 0.4,
    });
    for (const radius of [1.18, 1.52]) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.055, 6, 40), ringMaterial);
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 1.22;
        group.add(ring);
        rings.push(ring);
    }

    return { group, rings };
}

function syncMonsters(scene: THREE.Scene, visuals: Map<number, MonsterVisual>, vm: ViewModel, models: ModelLibrary): void {
    for (const visual of visuals.values()) visual.group.visible = false;

    for (const monster of vm.monsters) {
        let visual = visuals.get(monster.id);
        if (!visual) {
            visual = createMonsterVisual(monster.typeId, models);
            scene.add(visual.group);
            visuals.set(monster.id, visual);
        }
        const group = visual.group;
        group.visible = monster.alive;
        if (!monster.alive) continue;

        const hover = monster.typeId === "wraith" ? 0.38 + Math.sin(vm.time * 2.2 + monster.id * 0.8) * 0.12 : 0;
        group.position.set(monster.x, hover, monster.z);
        group.rotation.y = monster.heading;
        const scale = monster.scale * (monster.hp > 0 ? 1 : 0.01);
        group.scale.setScalar(scale);

        if (monster.isBoss) {
            const pulse = 1 + Math.sin(vm.time * 3.2) * 0.05;
            visual.rings.forEach((ring, index) => {
                ring.scale.setScalar(index === 0 ? pulse : 1 / pulse);
            });
        }
    }
}

function createNodeVisual(kind: "spirit" | "rich", models: ModelLibrary): NodeVisual {
    const group = new THREE.Group();
    const base = new THREE.Mesh(
        new THREE.CylinderGeometry(0.48, 0.62, 0.12, 6),
        new THREE.MeshStandardMaterial({ color: 0x2a3443, roughness: 0.9, metalness: 0.1 })
    );
    base.position.y = 0.06;
    base.receiveShadow = true;
    group.add(base);

    const template = models.get(kind === "rich" ? "node-rich" : "node-spirit");
    let crystal: THREE.Object3D;
    if (template) {
        crystal = template.clone(true);
        crystal.position.y = 1.02;
    } else {
        const color = kind === "rich" ? PALETTE.richNode : PALETTE.spiritNode;
        const fallback = new THREE.Mesh(
            new THREE.OctahedronGeometry(kind === "rich" ? 0.6 : 0.5, 0),
            new THREE.MeshStandardMaterial({
                color,
                emissive: color,
                emissiveIntensity: 1.35,
                roughness: 0.22,
                metalness: 0.15,
            })
        );
        fallback.position.y = 1.02;
        fallback.castShadow = true;
        crystal = fallback;
    }
    group.add(crystal);

    return { group, crystal };
}

function syncNodes(scene: THREE.Scene, visuals: Map<string, NodeVisual>, vm: ViewModel, models: ModelLibrary): void {
    for (const visual of visuals.values()) visual.group.visible = false;

    vm.nodes.forEach((node, index) => {
        let visual = visuals.get(node.id);
        if (!visual) {
            visual = createNodeVisual(node.kind, models);
            scene.add(visual.group);
            visuals.set(node.id, visual);
        }
        const group = visual.group;
        group.visible = node.active;
        if (!node.active) return;
        group.position.set(node.x, 0, node.z);
        visual.crystal.rotation.y = vm.time * (node.kind === "rich" ? 1.5 : 1.0) + index;
        visual.crystal.position.y = 1.02 + Math.sin(vm.time * 2.4 + index * 0.7) * 0.14;
    });
}

function createProjectilePool(): THREE.InstancedMesh {
    const geometry = new THREE.BoxGeometry(0.09, 0.09, 0.85);
    const material = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const mesh = new THREE.InstancedMesh(geometry, material, MAX_PROJECTILES);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    return mesh;
}

function syncProjectiles(
    mesh: THREE.InstancedMesh,
    vm: ViewModel,
    scratch: THREE.Object3D,
    swordColor: THREE.Color,
    swarmColor: THREE.Color
): void {
    const count = Math.min(vm.projectiles.length, MAX_PROJECTILES);
    for (let i = 0; i < count; i += 1) {
        const projectile = vm.projectiles[i];
        scratch.position.set(projectile.x, projectile.y, projectile.z);
        scratch.rotation.set(0, projectile.heading, 0);
        scratch.scale.set(1, 1, 1);
        scratch.updateMatrix();
        mesh.setMatrixAt(i, scratch.matrix);
        mesh.setColorAt(i, projectile.kind === "swarm" ? swarmColor : swordColor);
    }
    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}

function createTargetRing(): THREE.Mesh {
    const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.9, 0.055, 8, 40),
        new THREE.MeshBasicMaterial({ color: PALETTE.targetRing, transparent: true, opacity: 0.85, depthWrite: false })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.visible = false;
    return ring;
}

function syncTargetRing(ring: THREE.Mesh, vm: ViewModel): void {
    const target = vm.hud.target;
    if (!target) {
        ring.visible = false;
        return;
    }
    const monster = vm.monsters.find((entry) => entry.id === target.id);
    if (!monster || !monster.alive) {
        ring.visible = false;
        return;
    }
    ring.visible = true;
    ring.position.set(monster.x, 0.13, monster.z);
    const scale = (monster.radius + 0.55) / 0.9;
    ring.scale.setScalar(scale);
}

function createSparkPool(): THREE.InstancedMesh {
    const geometry = new THREE.IcosahedronGeometry(SPARK_SIZE, 0);
    const material = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const mesh = new THREE.InstancedMesh(geometry, material, MAX_SPARKS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    return mesh;
}

function createRingPool(): THREE.InstancedMesh {
    const geometry = new THREE.RingGeometry(0.86, 1, 48);
    const material = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.7,
        side: THREE.DoubleSide,
        depthWrite: false,
    });
    const mesh = new THREE.InstancedMesh(geometry, material, MAX_RINGS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    return mesh;
}

function syncEffects(
    sparkMesh: THREE.InstancedMesh,
    ringMesh: THREE.InstancedMesh,
    vm: ViewModel,
    scratch: THREE.Object3D,
    sparkColors: Record<string, THREE.Color>,
    ringColors: Record<string, THREE.Color>,
    scratchColor: THREE.Color
): void {
    // 火花
    const sparkCount = Math.min(vm.sparks.length, MAX_SPARKS);
    for (let i = 0; i < sparkCount; i += 1) {
        const spark = vm.sparks[i];
        const fade = Math.max(spark.life / SPARK_LIFE, 0);
        scratch.position.set(spark.x, spark.y, spark.z);
        scratch.rotation.set(0, 0, 0);
        scratch.scale.setScalar(0.35 + fade * 0.9);
        scratch.updateMatrix();
        sparkMesh.setMatrixAt(i, scratch.matrix);
        const color = sparkColors[spark.tone] ?? scratchColor.set("#4dd0e1");
        sparkMesh.setColorAt(i, color);
    }
    sparkMesh.count = sparkCount;
    sparkMesh.instanceMatrix.needsUpdate = true;
    if (sparkMesh.instanceColor) sparkMesh.instanceColor.needsUpdate = true;

    // 光环（平铺地面的扩散环）
    const ringCount = Math.min(vm.rings.length, MAX_RINGS);
    for (let i = 0; i < ringCount; i += 1) {
        const ring = vm.rings[i];
        scratch.position.set(ring.x, ring.y, ring.z);
        scratch.rotation.set(-Math.PI / 2, 0, 0);
        scratch.scale.setScalar(ring.radius);
        scratch.updateMatrix();
        ringMesh.setMatrixAt(i, scratch.matrix);
        const color = ringColors[ring.kind] ?? scratchColor.set("#4dd0e1");
        ringMesh.setColorAt(i, color);
    }
    ringMesh.count = ringCount;
    ringMesh.instanceMatrix.needsUpdate = true;
    if (ringMesh.instanceColor) ringMesh.instanceColor.needsUpdate = true;
}

/** 潮汐阶段控制残境光柱与灯光强度（视觉提示）。 */
function syncRift(riftLight: THREE.PointLight, beacon: THREE.Mesh, vm: ViewModel): void {
    const active = vm.hud.tide.phase === "tide";
    beacon.visible = active;
    if (active) {
        const pulse = 0.9 + Math.sin(vm.time * 2.6) * 0.12;
        beacon.scale.set(pulse, 1, pulse);
        riftLight.intensity = 26 + Math.sin(vm.time * 3) * 6;
    } else {
        riftLight.intensity = 6;
    }
}

/** 把 present 算好的相机姿态搬到 three 的相机上（这里不重算角度）。 */
function applyCamera(camera: THREE.PerspectiveCamera, vm: ViewModel): void {
    camera.position.set(vm.camera.position.x, vm.camera.position.y, vm.camera.position.z);
    camera.lookAt(vm.camera.target.x, vm.camera.target.y, vm.camera.target.z);
}
