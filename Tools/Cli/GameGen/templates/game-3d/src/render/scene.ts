/**
 * render · 3D 场景
 *
 * 定位：五层架构里唯一 import three 的地方（TEMPLATE-SPEC §3）。
 *       职责只有"把 ViewModel 摆到场景里并渲染"，不含任何规则计算：
 *       位置、朝向、相机姿态全部由 present 算好。
 *
 * 输入：
 *   createScene(canvas)               创建渲染器与场景，加一次灯光/地面/实体
 *   scene.render(vm, dt)              每帧应用视图数据
 *   scene.pickGround(clientX, clientY) 屏幕坐标 → 地面 y=0 上的世界点（client 做拾取用）
 *   scene.resize(width, height)       画布尺寸变化
 *
 * 副作用：持有 WebGL 上下文与 GPU 资源；dispose() 释放。
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { ARENA_RADIUS, PICKUP, PLAYER } from "../kernel/index.ts";
import { MAX_SPARKS, SPARK_LIFE, SPARK_SIZE, type ViewModel } from "../present/presenter.ts";
import { MAX_PIXEL_RATIO, PALETTE, SHADOW } from "./palette.ts";

/** 场景句柄：client 只依赖这五个成员。 */
export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel, dt: number): void;
    /** 屏幕像素坐标 → 地面上的世界点；射线打不到地面时返回 null。 */
    pickGround(clientX: number, clientY: number): { x: number; z: number } | null;
    dispose(): void;
}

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
    scene.fog = new THREE.Fog(PALETTE.fog, 24, 48);

    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);

    addLights(scene);
    addGround(scene);

    const playerMesh = createPlayer();
    scene.add(playerMesh);

    const pickupMesh = createPickup();
    scene.add(pickupMesh);

    const sparkMesh = createSparkPool();
    scene.add(sparkMesh);

    // 拾取用的一次性对象，避免每次点击都新建。
    const raycaster = new THREE.Raycaster();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const ndc = new THREE.Vector2();
    const groundHit = new THREE.Vector3();
    const scratch = new THREE.Object3D();

    function resize(width: number, height: number): void {
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
    }

    function render(vm: ViewModel, _dt: number): void {
        applyCamera(camera, vm);

        playerMesh.position.set(vm.player.x, vm.player.y, vm.player.z);
        playerMesh.rotation.y = vm.player.heading;

        pickupMesh.position.set(vm.pickup.x, vm.pickup.y, vm.pickup.z);
        pickupMesh.rotation.y = vm.pickup.spin;

        updateSparks(sparkMesh, vm, scratch);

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
        playerMesh.geometry.dispose();
        pickupMesh.geometry.dispose();
        sparkMesh.geometry.dispose();
        renderer.dispose();
    }

    return { resize, render, pickGround, dispose };
}

/** 半球光打底 + 一盏平行光当主光并投影。 */
function addLights(scene: THREE.Scene): void {
    scene.add(new THREE.HemisphereLight(PALETTE.hemiSky, PALETTE.hemiGround, 1.1));

    const sun = new THREE.DirectionalLight(PALETTE.sun, 2.2);
    sun.position.set(9, 16, 7);
    sun.castShadow = true;
    sun.shadow.mapSize.set(SHADOW.mapSize, SHADOW.mapSize);
    sun.shadow.camera.left = -SHADOW.extent;
    sun.shadow.camera.right = SHADOW.extent;
    sun.shadow.camera.top = SHADOW.extent;
    sun.shadow.camera.bottom = -SHADOW.extent;
    sun.shadow.camera.far = SHADOW.far;
    scene.add(sun);
}

/** 圆形场地 + 极坐标网格：圆形边界比方形更不容易"撞墙"。 */
function addGround(scene: THREE.Scene): void {
    const ground = new THREE.Mesh(
        new THREE.CircleGeometry(ARENA_RADIUS, 64),
        new THREE.MeshStandardMaterial({ color: PALETTE.ground, roughness: 0.95, metalness: 0 })
    );
    // CircleGeometry 默认躺在 XY 平面，绕 X 轴转 -90° 铺到 y=0。
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    const grid = new THREE.PolarGridHelper(ARENA_RADIUS, 12, 6, 64, PALETTE.gridMajor, PALETTE.gridMinor);
    grid.position.y = 0.01;
    scene.add(grid);
}

/** 主角：圆角方块（规范默认风格），投影让它"站在"地面上。 */
function createPlayer(): THREE.Mesh {
    const mesh = new THREE.Mesh(
        new RoundedBoxGeometry(PLAYER.size, PLAYER.size, PLAYER.size, 2, 0.08),
        new THREE.MeshStandardMaterial({
            color: PALETTE.player,
            emissive: PALETTE.playerEmissive,
            roughness: 0.35,
            metalness: 0.15,
        })
    );
    mesh.castShadow = true;
    return mesh;
}

/** 目标：自发光小球，靠 emissive 在暗场景里显眼；点光由 scene 统一挂，避免每帧新建。 */
function createPickup(): THREE.Mesh {
    const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(PICKUP.radius, 24, 16),
        new THREE.MeshStandardMaterial({
            color: PALETTE.pickup,
            emissive: PALETTE.pickupEmissive,
            emissiveIntensity: 0.9,
            roughness: 0.25,
        })
    );
    mesh.castShadow = true;

    const glow = new THREE.PointLight(PALETTE.pickup, 10, 7, 2);
    glow.position.set(0, 0, 0);
    mesh.add(glow);

    return mesh;
}

/**
 * 火花池：固定容量的 InstancedMesh，一次分配、运行期只改矩阵。
 * 容量与 present 的 MAX_SPARKS 对齐，超出部分直接丢弃。
 */
function createSparkPool(): THREE.InstancedMesh {
    const geometry = new THREE.IcosahedronGeometry(SPARK_SIZE, 0);
    const material = new THREE.MeshBasicMaterial({ color: PALETTE.spark });
    const mesh = new THREE.InstancedMesh(geometry, material, MAX_SPARKS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.frustumCulled = false;
    return mesh;
}

/** 把 vm.sparks 写进实例矩阵；寿命越短缩得越小，代替逐物体透明度（实例化不支持每实例 opacity）。 */
function updateSparks(mesh: THREE.InstancedMesh, vm: ViewModel, scratch: THREE.Object3D): void {
    const count = Math.min(vm.sparks.length, MAX_SPARKS);

    for (let i = 0; i < count; i += 1) {
        const spark = vm.sparks[i];
        const fade = Math.max(spark.life / SPARK_LIFE, 0);
        scratch.position.set(spark.x, spark.y, spark.z);
        scratch.scale.setScalar(0.35 + fade * 0.9);
        scratch.updateMatrix();
        mesh.setMatrixAt(i, scratch.matrix);
    }

    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
}

/** 把 present 算好的相机姿态搬到 three 的相机上（这里不重算角度）。 */
function applyCamera(camera: THREE.PerspectiveCamera, vm: ViewModel): void {
    camera.position.set(vm.camera.position.x, vm.camera.position.y, vm.camera.position.z);
    camera.lookAt(vm.camera.target.x, vm.camera.target.y, vm.camera.target.z);
}
