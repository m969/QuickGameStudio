/**
 * render · 3D 场景
 *
 * 定位：五层架构里唯一 import three 的地方（TEMPLATE-SPEC §3）。
 *       职责只有"把 ViewModel 摆到场景里并渲染"，不含任何规则计算：
 *       位置、朝向、相机姿态全部由 present 算好。
 *
 * 输入：
 *   createScene(canvas)                创建渲染器与场景，一次性建好全部几何与对象池
 *   scene.render(vm, dt)               每帧应用视图数据（dt 只用于瞬态动画：灯光呼吸）
 *   scene.pickGround(clientX, clientY) 屏幕坐标 → 地面 y=0 上的世界点（client 做拾取用）
 *   scene.resize(width, height)        画布尺寸变化
 *
 * 对象池条款（TEMPLATE-SPEC §3）：几何体与材质全部在创建时分配，运行期只改
 *       transform / 颜色 / 可见性；塔、敌人、曳光按类型分池，超出容量直接丢弃
 *       （容量按金币上限估算，正常对局不会触顶）。
 *
 * 副作用：持有 WebGL 上下文与 GPU 资源；dispose() 释放。
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import {
    GRID_SIZE,
    LEVEL_RANGE_BONUS,
    MAX_SHOTS,
    PATH_POINTS,
    cellCenter,
    towerDef,
    type EnemyId,
    type TowerId,
} from "../kernel/index.ts";
import { MAX_SPARKS, SHOT_LIFE, SPARK_LIFE, type ViewModel } from "../present/presenter.ts";
import { FOG, MAX_PIXEL_RATIO, PALETTE, SHADOW, SIZE } from "./palette.ts";

/** 场景句柄：client 只依赖这四个成员。 */
export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel, dt: number): void;
    /** 屏幕像素坐标 → 地面上的世界点；射线打不到地面时返回 null。 */
    pickGround(clientX: number, clientY: number): { x: number; z: number } | null;
    dispose(): void;
}

/** 塔类型（与 kernel config 的 TOWERS 同序）；渲染池按它建。 */
const TOWER_TYPES: readonly TowerId[] = ["arrow", "cannon", "frost"];

/** 敌人类型（与 kernel config 的 ENEMIES 同序）。 */
const ENEMY_TYPES: readonly EnemyId[] = ["walker", "runner", "tank", "colossus"];

/** 塔池容量：可建格约 115，但金币上限决定实际塔数 ≤ 30 上下，40 足够。 */
const TOWER_POOL = 40;

/** 敌人池容量：按波次表的最大同种怪数留余量（终波走卒/快卒各 10，同屏不会超）。 */
const ENEMY_POOL: Record<EnemyId, number> = { walker: 20, runner: 20, tank: 8, colossus: 3 };

/** 敌人体型倍率（乘 SIZE.enemyBase）：重甲与巨卒要一眼就能分辨。 */
const ENEMY_SCALE: Record<EnemyId, number> = { walker: 1, runner: 0.8, tank: 1.35, colossus: 1.9 };

/** 塔底座高度（宽 = SIZE.towerBase，高按类型微调，让三种塔 silhouette 不同）。 */
const TOWER_HEIGHT: Record<TowerId, number> = { arrow: 0.95, cannon: 0.62, frost: 0.8 };

/** 每级塔的高度增量（与 kernel 的等级收益呼应：升级 = 更高）。 */
const TOWER_LEVEL_SCALE = 0.18;

/** 火花 tint 语义色键 → 颜色：敌人类型取敌色，其余键取警示色。 */
const SPARK_TINTS: Record<string, THREE.Color> = {
    walker: new THREE.Color(PALETTE.enemy.walker),
    runner: new THREE.Color(PALETTE.enemy.runner),
    tank: new THREE.Color(PALETTE.enemy.tank),
    colossus: new THREE.Color(PALETTE.enemy.colossus),
    leak: new THREE.Color(PALETTE.leak),
};

/** 创建渲染器与场景。所有几何体一次性建好，运行期只改 transform（TEMPLATE-SPEC 对象池条款）。 */
export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    // 纯色风格不发灰：不做色调映射（TEMPLATE-SPEC §7 默认美术风格）。
    renderer.toneMapping = THREE.NoToneMapping;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(PALETTE.background);
    scene.fog = new THREE.Fog(PALETTE.fog, FOG.near, FOG.far);

    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 240);

    addLights(scene);
    addGround(scene);
    addPath(scene);
    const { portalLight, coreLight } = addEndpoints(scene);

    // ---- 对象池：塔（按类型分池，材质共享；等级体现为高度放大）----
    const towerMats: Record<TowerId, THREE.MeshStandardMaterial> = {
        arrow: new THREE.MeshStandardMaterial({
            color: PALETTE.tower.arrow,
            emissive: PALETTE.towerEmissive.arrow,
            roughness: 0.4,
            metalness: 0.1,
        }),
        cannon: new THREE.MeshStandardMaterial({
            color: PALETTE.tower.cannon,
            emissive: PALETTE.towerEmissive.cannon,
            roughness: 0.45,
            metalness: 0.1,
        }),
        frost: new THREE.MeshStandardMaterial({
            color: PALETTE.tower.frost,
            emissive: PALETTE.towerEmissive.frost,
            roughness: 0.3,
            metalness: 0.05,
        }),
    };
    const towerGeos: Record<TowerId, THREE.BufferGeometry> = {
        arrow: new RoundedBoxGeometry(SIZE.towerBase, TOWER_HEIGHT.arrow, SIZE.towerBase, 2, 0.07),
        cannon: new RoundedBoxGeometry(SIZE.towerBase * 1.14, TOWER_HEIGHT.cannon, SIZE.towerBase * 1.14, 2, 0.07),
        frost: new RoundedBoxGeometry(SIZE.towerBase, TOWER_HEIGHT.frost, SIZE.towerBase, 2, 0.07),
    };
    const towerSlots: Record<TowerId, THREE.Mesh[]> = { arrow: [], cannon: [], frost: [] };
    for (const type of TOWER_TYPES) {
        for (let i = 0; i < TOWER_POOL; i += 1) {
            const mesh = new THREE.Mesh(towerGeos[type], towerMats[type]);
            mesh.castShadow = true;
            mesh.visible = false;
            towerSlots[type].push(mesh);
            scene.add(mesh);
        }
    }

    // ---- 对象池：敌人（按类型分池；每实例独立材质，用于受伤/冰速染色）----
    const enemySlots: Record<EnemyId, THREE.Mesh[]> = { walker: [], runner: [], tank: [], colossus: [] };
    const enemyBaseColors: Record<EnemyId, THREE.Color> = {
        walker: new THREE.Color(PALETTE.enemy.walker),
        runner: new THREE.Color(PALETTE.enemy.runner),
        tank: new THREE.Color(PALETTE.enemy.tank),
        colossus: new THREE.Color(PALETTE.enemy.colossus),
    };
    const frozenColor = new THREE.Color(PALETTE.frozen);
    const hurtColor = new THREE.Color(PALETTE.hurt);
    for (const type of ENEMY_TYPES) {
        const size = SIZE.enemyBase * ENEMY_SCALE[type];
        const geometry = new RoundedBoxGeometry(size, size, size, 2, size * 0.16);
        for (let i = 0; i < ENEMY_POOL[type]; i += 1) {
            const material = new THREE.MeshStandardMaterial({ color: enemyBaseColors[type], roughness: 0.6, metalness: 0 });
            const mesh = new THREE.Mesh(geometry, material);
            mesh.castShadow = true;
            mesh.visible = false;
            enemySlots[type].push(mesh);
            scene.add(mesh);
        }
    }

    // ---- 对象池：曳光（单位盒 + 按塔类型换材质，运行期零分配）----
    const shotGeometry = new THREE.BoxGeometry(1, 1, 1);
    const shotMats: Record<TowerId, THREE.MeshBasicMaterial> = {
        arrow: new THREE.MeshBasicMaterial({ color: PALETTE.tower.arrow }),
        cannon: new THREE.MeshBasicMaterial({ color: PALETTE.tower.cannon }),
        frost: new THREE.MeshBasicMaterial({ color: PALETTE.tower.frost }),
    };
    const shotSlots: THREE.Mesh[] = [];
    for (let i = 0; i < MAX_SHOTS; i += 1) {
        const mesh = new THREE.Mesh(shotGeometry, shotMats.arrow);
        mesh.visible = false;
        shotSlots.push(mesh);
        scene.add(mesh);
    }

    // ---- 火花池：固定容量 InstancedMesh，一次分配、运行期只改矩阵与实例色 ----
    const sparkGeometry = new THREE.IcosahedronGeometry(SIZE.spark, 0);
    const sparkMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const sparkMesh = new THREE.InstancedMesh(sparkGeometry, sparkMaterial, MAX_SPARKS);
    sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    sparkMesh.count = 0;
    sparkMesh.frustumCulled = false;
    scene.add(sparkMesh);

    // ---- 放置预览：单个方块，合法绿 / 非法红 ----
    const previewMesh = new THREE.Mesh(
        new RoundedBoxGeometry(0.9, 0.26, 0.9, 2, 0.06),
        new THREE.MeshStandardMaterial({ color: PALETTE.previewOk, roughness: 0.5, metalness: 0 })
    );
    previewMesh.visible = false;
    scene.add(previewMesh);

    // ---- 射程环：选中塔时显示（RingGeometry 平躺，缩放 = 射程）----
    const rangeRing = new THREE.Mesh(
        new THREE.RingGeometry(0.82, 1, 48),
        new THREE.MeshBasicMaterial({ color: PALETTE.range, transparent: true, opacity: 0.4, side: THREE.DoubleSide })
    );
    rangeRing.rotation.x = -Math.PI / 2;
    rangeRing.visible = false;
    scene.add(rangeRing);

    // 拾取用的一次性对象，避免每次点击都新建。
    const raycaster = new THREE.Raycaster();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const ndc = new THREE.Vector2();
    const groundHit = new THREE.Vector3();
    const scratch = new THREE.Object3D();

    /** 场景本地时钟（秒）：只驱动灯光呼吸，与对局时间无关。 */
    let clock = 0;

    /** 塔：按类型取池槽位，等级体现为高度放大（底面贴地，中心随高度抬）。 */
    function updateTowers(vm: ViewModel): void {
        const used: Record<TowerId, number> = { arrow: 0, cannon: 0, frost: 0 };

        for (const tower of vm.towers) {
            const slot = towerSlots[tower.type][used[tower.type]];
            used[tower.type] += 1;

            const scaleY = 1 + (tower.level - 1) * TOWER_LEVEL_SCALE;
            const center = cellCenter(tower.x, tower.z);
            slot.position.set(center.x, (TOWER_HEIGHT[tower.type] * scaleY) / 2, center.z);
            slot.scale.set(1, scaleY, 1);
            slot.visible = true;
        }

        // 池里没用到的槽位全部隐藏。
        for (const type of TOWER_TYPES) {
            for (let i = used[type]; i < TOWER_POOL; i += 1) towerSlots[type][i].visible = false;
        }
    }

    /**
     * 敌人：按类型取池槽位；染色规则——
     *   被冰塔罩住 → 往冰蓝拉 0.5；血量低于 45% → 再往深红拉 0.35。
     * 用 copy + lerp 原地改，不新建 Color（每帧最多几十只怪，分配不起）。
     */
    function updateEnemies(vm: ViewModel): void {
        const used: Record<EnemyId, number> = { walker: 0, runner: 0, tank: 0, colossus: 0 };

        for (const enemy of vm.enemies) {
            const slot = enemySlots[enemy.type][used[enemy.type]];
            used[enemy.type] += 1;

            const size = SIZE.enemyBase * ENEMY_SCALE[enemy.type];
            slot.position.set(enemy.x, size / 2, enemy.z);
            slot.rotation.y = enemy.heading;

            const material = slot.material as THREE.MeshStandardMaterial;
            material.color.copy(enemyBaseColors[enemy.type]);
            if (enemy.slowed) material.color.lerp(frozenColor, 0.5);
            if (enemy.hpRatio < 0.45) material.color.lerp(hurtColor, 0.35);
            slot.visible = true;
        }

        for (const type of ENEMY_TYPES) {
            for (let i = used[type]; i < ENEMY_POOL[type]; i += 1) enemySlots[type][i].visible = false;
        }
    }

    /** 曳光：塔中心 → 命中点的细条；寿命越短越细，颜色按塔类型。 */
    function updateShots(vm: ViewModel): void {
        const count = Math.min(vm.shots.length, MAX_SHOTS);

        for (let i = 0; i < count; i += 1) {
            const shot = vm.shots[i];
            const mesh = shotSlots[i];

            const dx = shot.x2 - shot.x1;
            const dz = shot.z2 - shot.z1;
            const length = Math.hypot(dx, dz);
            const fade = Math.max(shot.life / SHOT_LIFE, 0);
            const width = SIZE.tracer * (0.4 + fade * 0.6);

            mesh.position.set((shot.x1 + shot.x2) / 2, 0.42, (shot.z1 + shot.z2) / 2);
            mesh.rotation.y = Math.atan2(dx, dz);
            mesh.scale.set(width, width, Math.max(length, 0.001));
            mesh.material = shotMats[shot.towerId];
            mesh.visible = true;
        }

        for (let i = count; i < shotSlots.length; i += 1) shotSlots[i].visible = false;
    }

    /** 火花：实例矩阵 + 实例色；tint 是语义色键（敌人类型 id / "leak"），按 SPARK_TINTS 映射。 */
    function updateSparks(vm: ViewModel): void {
        const count = Math.min(vm.sparks.length, MAX_SPARKS);

        for (let i = 0; i < count; i += 1) {
            const spark = vm.sparks[i];
            const fade = Math.max(spark.life / SPARK_LIFE, 0);

            scratch.position.set(spark.x, spark.y, spark.z);
            scratch.scale.setScalar(0.35 + fade * 0.9);
            scratch.updateMatrix();
            sparkMesh.setMatrixAt(i, scratch.matrix);

            sparkMesh.setColorAt(i, SPARK_TINTS[spark.tint] ?? SPARK_TINTS.leak);
        }

        sparkMesh.count = count;
        sparkMesh.instanceMatrix.needsUpdate = true;
        if (sparkMesh.instanceColor) sparkMesh.instanceColor.needsUpdate = true;
    }

    /** 放置预览：合法绿 / 非法红，跟着指针所在格走。 */
    function updatePreview(vm: ViewModel): void {
        if (vm.preview === null) {
            previewMesh.visible = false;
            return;
        }

        previewMesh.visible = true;
        previewMesh.position.set(vm.preview.x + 0.5, 0.13, vm.preview.z + 0.5);
        (previewMesh.material as THREE.MeshStandardMaterial).color.set(vm.preview.valid ? PALETTE.previewOk : PALETTE.previewBad);
    }

    /** 射程环：选中塔时按"基础射程 + 每级加成"摆出来；没选中就隐藏。 */
    function updateRangeRing(vm: ViewModel): void {
        const selected = vm.towers.find((tower) => tower.selected);
        if (selected === undefined) {
            rangeRing.visible = false;
            return;
        }

        const def = towerDef(selected.type);
        if (def === undefined) {
            rangeRing.visible = false;
            return;
        }

        const range = def.range + LEVEL_RANGE_BONUS * (selected.level - 1);
        const center = cellCenter(selected.x, selected.z);
        rangeRing.position.set(center.x, 0.05, center.z);
        rangeRing.scale.setScalar(range);
        rangeRing.visible = true;
    }

    function resize(width: number, height: number): void {
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
    }

    function render(vm: ViewModel, dt: number): void {
        clock += dt;
        applyCamera(camera, vm);

        updateTowers(vm);
        updateEnemies(vm);
        updateShots(vm);
        updateSparks(vm);
        updatePreview(vm);
        updateRangeRing(vm);

        // 传送门与核心的呼吸感：点光强度随场景时钟轻微起伏。
        portalLight.intensity = 3.2 + Math.sin(clock * 2.2) * 1.1;
        coreLight.intensity = 4.6 + Math.sin(clock * 2.2 + 1.6) * 1.5;

        renderer.render(scene, camera);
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
            if (Array.isArray(material)) material.forEach((m) => m.dispose());
            else if (material) material.dispose();
        });
        renderer.dispose();
    }

    return { resize, render, pickGround, dispose };
}

/** 半球光打底 + 一盏平行光当主光并投影（阴影范围罩住整张 12×12 地图）。 */
function addLights(scene: THREE.Scene): void {
    scene.add(new THREE.HemisphereLight(PALETTE.hemiSky, PALETTE.hemiGround, 1.1));

    const sun = new THREE.DirectionalLight(PALETTE.sun, 2.2);
    sun.position.set(GRID_SIZE / 2 + 9, 18, GRID_SIZE / 2 + 7);
    sun.castShadow = true;
    sun.shadow.mapSize.set(SHADOW.mapSize, SHADOW.mapSize);
    sun.shadow.camera.left = -SHADOW.extent;
    sun.shadow.camera.right = SHADOW.extent;
    sun.shadow.camera.top = SHADOW.extent;
    sun.shadow.camera.bottom = -SHADOW.extent;
    sun.shadow.camera.far = SHADOW.far;
    scene.add(sun);
}

/** 方形场地 + 网格：12×12 格，网格线提示"可建塔"的落点。 */
function addGround(scene: THREE.Scene): void {
    const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(GRID_SIZE, GRID_SIZE),
        new THREE.MeshStandardMaterial({ color: PALETTE.ground, roughness: 0.95, metalness: 0 })
    );
    // PlaneGeometry 默认躺在 XY 平面，绕 X 轴转 -90° 铺到 y=0，再平移到地图中心。
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(GRID_SIZE / 2, 0, GRID_SIZE / 2);
    ground.receiveShadow = true;
    scene.add(ground);

    const grid = new THREE.GridHelper(GRID_SIZE, GRID_SIZE, PALETTE.gridMajor, PALETTE.gridMinor);
    grid.position.set(GRID_SIZE / 2, 0.015, GRID_SIZE / 2);
    scene.add(grid);
}

/**
 * 路径路带：逐段铺扁盒（拐点保证轴对齐，所以每段要么沿 x 要么沿 z）。
 * 路带比地面稍亮 + 微自发光，玩家一眼能看出怪往哪走、哪里不能建塔。
 */
function addPath(scene: THREE.Scene): void {
    const material = new THREE.MeshStandardMaterial({
        color: PALETTE.path,
        emissive: PALETTE.pathEmissive,
        roughness: 0.85,
        metalness: 0,
    });

    for (let i = 1; i < PATH_POINTS.length; i += 1) {
        const a = PATH_POINTS[i - 1];
        const b = PATH_POINTS[i];
        const alongX = a.z === b.z;
        const length = Math.abs(alongX ? b.x - a.x : b.z - a.z);
        const geometry = alongX
            ? new THREE.BoxGeometry(length, 0.06, SIZE.pathWidth)
            : new THREE.BoxGeometry(SIZE.pathWidth, 0.06, length);
        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.set((a.x + b.x) / 2, 0.03, (a.z + b.z) / 2);
        mesh.receiveShadow = true;
        scene.add(mesh);
    }
}

/**
 * 两端点：入口传送门（紫，出怪处）与终点核心（金，要守的东西）。
 * 各挂一盏点光，render 里按场景时钟做呼吸——这是"场景在运行"的最弱提示。
 */
function addEndpoints(scene: THREE.Scene): { portalLight: THREE.PointLight; coreLight: THREE.PointLight } {
    const portal = new THREE.Mesh(
        new THREE.CylinderGeometry(SIZE.portalRadius * 0.8, SIZE.portalRadius, 1, 24),
        new THREE.MeshStandardMaterial({
            color: PALETTE.portal,
            emissive: PALETTE.portalEmissive,
            emissiveIntensity: 0.8,
            roughness: 0.4,
            metalness: 0.1,
        })
    );
    portal.position.set(PATH_POINTS[0].x, 0.5, PATH_POINTS[0].z);
    portal.castShadow = true;
    scene.add(portal);

    const portalLight = new THREE.PointLight(PALETTE.portal, 3.2, 6, 2);
    portalLight.position.set(PATH_POINTS[0].x, 1.1, PATH_POINTS[0].z);
    scene.add(portalLight);

    const core = new THREE.Mesh(
        new THREE.CylinderGeometry(SIZE.coreRadius * 0.72, SIZE.coreRadius, 1.25, 24),
        new THREE.MeshStandardMaterial({
            color: PALETTE.core,
            emissive: PALETTE.coreEmissive,
            emissiveIntensity: 0.9,
            roughness: 0.35,
            metalness: 0.15,
        })
    );
    const last = PATH_POINTS[PATH_POINTS.length - 1];
    core.position.set(last.x, 0.62, last.z);
    core.castShadow = true;
    scene.add(core);

    const coreLight = new THREE.PointLight(PALETTE.core, 4.6, 7, 2);
    coreLight.position.set(last.x, 1.5, last.z);
    scene.add(coreLight);

    return { portalLight, coreLight };
}

/** 把 present 算好的相机姿态搬到 three 的相机上（这里不重算角度）。 */
function applyCamera(camera: THREE.PerspectiveCamera, vm: ViewModel): void {
    camera.position.set(vm.camera.position.x, vm.camera.position.y, vm.camera.position.z);
    camera.lookAt(vm.camera.target.x, vm.camera.target.y, vm.camera.target.z);
}
