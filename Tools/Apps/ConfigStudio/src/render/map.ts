/**
 * render · 世界地图预览
 *
 * 定位：五层里碰 three 的那一半。画一块按真实尺寸的地面、网格、金色边框，
 *       以及复活点（绿）和魔魂刷新点（红）两个标记，带轨道相机。
 *
 * 与 AssetStudio 的预览差别：那边换的是资源模型，这边换的是**几何尺寸**——
 * 所以只有在宽/深变化时才重建地面，坐标变化只移动标记（便宜得多）。
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { ViewModel } from "../present/presenter.ts";

export interface MapSceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel): void;
    dispose(): void;
}

/** 当前画面上已经建好的地图（尺寸变了才重建）。 */
interface BuiltMap {
    width: number;
    depth: number;
    ground: THREE.Mesh;
    grid: THREE.GridHelper;
    borders: THREE.Mesh[];
    respawn: THREE.Mesh;
    monster: THREE.Mesh;
    /** 标记基础半径，供脉动动画使用。 */
    markerRadius: number;
}

export function createMapScene(canvas: HTMLCanvasElement): MapSceneHandle {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#151b27");

    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 50000);
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;

    scene.add(new THREE.AmbientLight("#dce8ff", 1.7));
    const keyLight = new THREE.DirectionalLight("#fff1d2", 2.6);
    scene.add(keyLight);

    let built: BuiltMap | null = null;

    function resize(width: number, height: number): void {
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
    }

    function render(vm: ViewModel): void {
        const map = vm.map;
        // 几何不合法（输入框被清空等）时保留上一帧画面，提示交给界面层显示。
        if (!map || !map.valid) {
            renderer.render(scene, camera);
            return;
        }

        if (!built || built.width !== map.mapWidth || built.depth !== map.mapDepth) {
            rebuild(map.mapWidth, map.mapDepth);
        }

        // 坐标变化：只挪标记，不动地面。
        if (built) {
            built.respawn.position.set(map.respawnX, built.markerRadius, map.respawnZ);
            built.monster.position.set(map.monsterX, built.markerRadius * 1.15, map.monsterZ);

            // 轻微脉动：让人一眼看出这是"活点"而不是贴图。两个标记错相位。
            const t = performance.now() / 520;
            built.respawn.scale.setScalar(1 + Math.sin(t) * 0.06);
            built.monster.scale.setScalar(1 + Math.sin(t + Math.PI) * 0.06);
        }

        controls.update();
        renderer.render(scene, camera);
    }

    /** 整块地图重建：地面、网格、边框、相机取景。 */
    function rebuild(width: number, depth: number): void {
        if (built) disposeBuilt(built, scene);

        const mapSize = Math.max(width, depth);
        const center = new THREE.Vector3(width / 2, 0, depth / 2);

        const ground = new THREE.Mesh(
            new THREE.PlaneGeometry(width, depth),
            new THREE.MeshStandardMaterial({ color: "#26303e", roughness: 0.92 })
        );
        ground.rotation.x = -Math.PI / 2;
        ground.position.set(center.x, -0.08, center.z);
        scene.add(ground);

        const gridSize = Math.min(width, depth);
        const gridDivisions = Math.min(80, Math.max(10, Math.round(gridSize / 4)));
        const grid = new THREE.GridHelper(gridSize, gridDivisions, "#65738a", "#394555");
        grid.position.set(center.x, -0.04, center.z);
        scene.add(grid);

        // 四条金色边：把"地图边界"画出来，改尺寸时最直观。
        const borderHeight = 0.12;
        const borderThickness = Math.max(0.15, mapSize * 0.003);
        const borderMat = new THREE.MeshStandardMaterial({ color: "#d0a956" });
        const borders: THREE.Mesh[] = [];
        const specs: Array<{ geometry: THREE.BoxGeometry; position: [number, number, number] }> = [
            { geometry: new THREE.BoxGeometry(width, borderHeight, borderThickness), position: [center.x, borderHeight / 2, 0] },
            { geometry: new THREE.BoxGeometry(width, borderHeight, borderThickness), position: [center.x, borderHeight / 2, depth] },
            { geometry: new THREE.BoxGeometry(borderThickness, borderHeight, depth), position: [0, borderHeight / 2, center.z] },
            { geometry: new THREE.BoxGeometry(borderThickness, borderHeight, depth), position: [width, borderHeight / 2, center.z] },
        ];
        for (const spec of specs) {
            const mesh = new THREE.Mesh(spec.geometry, borderMat);
            mesh.position.set(...spec.position);
            scene.add(mesh);
            borders.push(mesh);
        }

        const markerRadius = Math.max(0.45, mapSize * 0.012);
        const respawn = marker("#65d6a5", markerRadius);
        const monster = marker("#f1787d", markerRadius * 1.15);
        scene.add(respawn, monster);

        // 相机只在重建时取景，之后交给用户拖；target 跟着地图中心走。
        camera.position.set(center.x + mapSize * 0.82, mapSize * 1.05, center.z + mapSize * 0.82);
        controls.target.copy(center);
        controls.minDistance = Math.max(2, mapSize * 0.2);
        controls.maxDistance = Math.max(20, mapSize * 3);

        keyLight.position.set(width * 0.35, mapSize, depth * 0.45);

        built = { width, depth, ground, grid, borders, respawn, monster, markerRadius };
    }

    function dispose(): void {
        if (built) disposeBuilt(built, scene);
        controls.dispose();
        renderer.dispose();
    }

    return { resize, render, dispose };
}

/** 一个发光小球标记。 */
function marker(color: string, radius: number): THREE.Mesh {
    return new THREE.Mesh(
        new THREE.SphereGeometry(radius, 18, 12),
        new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.18 })
    );
}

/** 释放一块地图占用的 GPU 资源，并把它从场景里摘掉。 */
function disposeBuilt(built: BuiltMap, scene: THREE.Scene): void {
    for (const object of [built.ground, built.grid, built.respawn, built.monster, ...built.borders]) {
        scene.remove(object);
    }

    for (const mesh of [built.ground, built.respawn, built.monster, ...built.borders]) {
        mesh.geometry.dispose();
        const material = mesh.material;
        if (Array.isArray(material)) material.forEach((item) => item.dispose());
        else material.dispose();
    }

    built.grid.geometry.dispose();
    const gridMaterial = built.grid.material;
    if (Array.isArray(gridMaterial)) gridMaterial.forEach((item) => item.dispose());
    else gridMaterial.dispose();
}
