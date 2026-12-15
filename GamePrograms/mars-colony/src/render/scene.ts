/**
 * render · 3D 场景
 *
 * 定位：五层架构里唯一 import three 的地方（TEMPLATE-SPEC §3）。
 *       只把 ViewModel 摆进场景并渲染，不含任何规则计算。
 *
 * 对象池策略（TEMPLATE-SPEC 对象池条款）：
 *   同种建筑最多 64 座，因此每种建筑（每种材质）一个固定容量 InstancedMesh，运行期只改实例矩阵；
 *   选中线框、放置预览、火花各一个对象（或固定容量池），不随建筑数量增长。
 *
 * 建筑外观的两条路：
 *   ① Blender 导出的 GLB（public/models/<type>.glb）—— 加载后按材质合并几何，再实例化；
 *   ② 程序化圆角方块 —— 始终先建好，GLB 到位前/失败时顶上（规范要求加载失败必须回退）。
 * 两条路共用同一套实例矩阵，所以切换时画面不会闪。
 *
 * 输入：
 *   createScene(canvas)                建渲染器、灯光、地块、回退几何、四类建筑池
 *   scene.render(vm)                   每帧应用视图数据
 *   scene.pickGround(clientX, clientY) 屏幕坐标 → 地面世界点（点击放置用）
 *   scene.resize(width, height)
 *
 * 副作用：持有 WebGL 上下文、GPU 资源与一次异步模型加载；dispose() 释放。
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { BUILDINGS, GRID_SIZE, GROUND_SIZE, MAX_TOURIST_SPRITES, type BuildingId } from "../kernel/index.ts";
import { BUILDING_HEIGHT, MAX_SPARKS, SPARK_LIFE, SPARK_SIZE, type ViewModel } from "../present/presenter.ts";
import { BUILDING_LOOK, MAX_PIXEL_RATIO, PALETTE, SHADOW } from "./palette.ts";

export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel): void;
    pickGround(clientX: number, clientY: number): { x: number; z: number } | null;
    dispose(): void;
}

/** 每种建筑的最大实例数：地块总共 64 格，全铺同一种也不会超。 */
const MAX_PER_TYPE = GRID_SIZE * GRID_SIZE;

/** 四类建筑的 id，顺序固定（与 BUILDINGS 一致）。 */
const TYPES: BuildingId[] = BUILDINGS.map((def) => def.id);

/** 一个建筑模型按材质拆出来的合并几何（GLB 里每种颜色一个材质）。 */
interface ModelGroup {
    type: BuildingId;
    geometry: THREE.BufferGeometry;
    material: THREE.Material;
}

/** 已加载的模型组（每种建筑每种材质一个 InstancedMesh）。 */
interface ModelPool {
    mesh: THREE.InstancedMesh;
    type: BuildingId;
}

export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    // 纯色风格不发灰：不做色调映射（TEMPLATE-SPEC §7 默认美术风格）。
    renderer.toneMapping = THREE.NoToneMapping;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(PALETTE.background);
    // 地面铺满整屏后，雾负责把远处的地面渐隐成天空色——没有它，地面上边缘会是一条硬边。
    const fog = new THREE.Fog(PALETTE.fog, 48, 130);
    scene.fog = fog;

    // 沙尘天的天色插值：预分配三个 Color，避免每帧新建对象。
    const sky = new THREE.Color(PALETTE.background);
    const CLEAR_SKY = new THREE.Color(PALETTE.background);
    const DUST_SKY = new THREE.Color("#8a3a1e");

    /**
     * 沙尘暴天色：把天空与雾往暗红推，并让雾往前压，远处提前糊掉。
     * 不做屏幕后处理（那要额外 RenderPass），只动 background / fog，便宜且足够表现能见度骤降。
     */
    function applyDust(intensity: number): void {
        sky.lerpColors(CLEAR_SKY, DUST_SKY, intensity);
        scene.background = sky;
        // 这里用的一定是 THREE.Fog（构造时就定了），不是 FogExp2。
        fog.color.copy(sky);
        fog.near = 48 - 30 * intensity;
        fog.far = 130 - 70 * intensity;
    }

    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);

    addLights(scene);
    addGround(scene);

    // 回退几何：始终先建好，GLB 到位前先渲染它。
    const fallbackMeshes = createFallbackMeshes(scene);
    const highlight = createHighlight(scene);
    const preview = createPreview(scene);
    const sparkMesh = createSparkPool(scene);
    const touristPools = createTouristPools(scene);

    /** GLB 加载完成后填充；为 null 时用回退几何。 */
    let modelPools: ModelPool[] | null = null;
    /** 模型里的几何需要单独释放，与 InstancedMesh 分开记。 */
    const modelGeometries: THREE.BufferGeometry[] = [];

    void loadModels().then((groups) => {
        if (groups.length === 0) return;

        modelPools = groups.map((group) => {
            const mesh = new THREE.InstancedMesh(group.geometry, group.material, MAX_PER_TYPE);
            mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            mesh.count = 0;
            mesh.frustumCulled = false;
            scene.add(mesh);
            modelGeometries.push(group.geometry);
            return { mesh, type: group.type };
        });
    });

    // 拾取用的一次性对象，避免每次点击都新建。
    const raycaster = new THREE.Raycaster();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const ndc = new THREE.Vector2();
    const groundHit = new THREE.Vector3();
    const dummy = new THREE.Object3D();

    function resize(width: number, height: number): void {
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
    }

    function render(vm: ViewModel): void {
        applyDust(vm.dust);

        camera.position.set(vm.camera.position.x, vm.camera.position.y, vm.camera.position.z);
        camera.lookAt(vm.camera.target.x, vm.camera.target.y, vm.camera.target.z);

        if (modelPools) {
            // GLB 到位：回退几何归零，改用模型实例。
            for (const type of TYPES) fallbackMeshes[type].count = 0;
            updateModelInstances(modelPools, vm, dummy);
        } else {
            updateFallbackInstances(fallbackMeshes, vm, dummy);
        }

        updateHighlight(highlight, vm);
        updatePreview(preview, vm);
        updateSparks(sparkMesh, vm, dummy);
        updateTourists(touristPools, vm, dummy);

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
        highlight.geometry.dispose();
        preview.geometry.dispose();
        sparkMesh.geometry.dispose();
        for (const type of TYPES) fallbackMeshes[type].geometry.dispose();
        for (const geometry of modelGeometries) geometry.dispose();
        for (const pool of touristPools) pool.geometry.dispose();
        renderer.dispose();
    }

    return { resize, render, pickGround, dispose };
}

/**
 * 加载四类建筑的 GLB，并按材质合并成"每种建筑每种颜色一个几何"。
 *
 * 为什么要合并：Blender 导出的每个模型是 6~10 个独立 mesh（门、窗、屋顶各一段），
 * 直接 clone 会让 64 座建筑变成几百次 draw call。合并后每种建筑只剩几个 InstancedMesh。
 *
 * 任何一步失败（404、解析错、属性不一致）都返回已成功的部分；全失败则返回空数组，
 * 由调用方继续用程序化几何——不会出现"缺资产就黑屏"。
 */
async function loadModels(): Promise<ModelGroup[]> {
    const loader = new GLTFLoader();
    const base = import.meta.env.BASE_URL;

    const loaded = await Promise.all(
        TYPES.map(async (type) => {
            try {
                const gltf = await loader.loadAsync(`${base}models/${type}.glb`);
                return { type, scene: gltf.scene };
            } catch (error) {
                console.warn(`[mars-colony] 模型加载失败，回退程序化几何：${type}`, error);
                return null;
            }
        })
    );

    const groups: ModelGroup[] = [];

    for (const item of loaded) {
        if (!item) continue;
        item.scene.updateMatrixWorld(true);

        // 按材质名分组：同一材质的所有 mesh 合并成一个几何。
        const byMaterial = new Map<string, { material: THREE.Material; geometries: THREE.BufferGeometry[] }>();

        item.scene.traverse((child) => {
            if (!(child as THREE.Mesh).isMesh) return;
            const mesh = child as THREE.Mesh;

            // GLB 里每个 mesh 只挂一个材质（Blender 端每个对象一个材质），
            // 所以这里直接断言成单材质；多材质网格不属于本工程的资产形态。
            const material = mesh.material as THREE.Material;
            const key = material.name || material.uuid;
            const geometry = prepareGeometry(mesh);

            const entry = byMaterial.get(key);
            if (entry) {
                entry.geometries.push(geometry);
                return;
            }
            byMaterial.set(key, { material, geometries: [geometry] });
        });

        for (const { material, geometries } of byMaterial.values()) {
            const merged = mergeGeometries(geometries, false);
            // 合并用的临时几何已经拷进 merged，逐个释放以免泄漏。
            for (const geometry of geometries) geometry.dispose();
            if (!merged) continue;

            material.side = THREE.FrontSide;
            groups.push({ type: item.type, geometry: merged, material });
        }
    }

    return groups;
}

/** 把 mesh 的世界变换烘进几何，并去掉合并时容易冲突的冗余属性。 */
function prepareGeometry(mesh: THREE.Mesh): THREE.BufferGeometry {
    const geometry = mesh.geometry.clone();
    geometry.applyMatrix4(mesh.matrixWorld);
    // mergeGeometries 要求属性集合一致：只保留 position / normal，UV 与切线对纯色低模没用。
    for (const name of ["uv", "uv1", "tangent", "color"]) {
        if (geometry.getAttribute(name)) geometry.deleteAttribute(name);
    }
    return geometry;
}

/** 半球光打底 + 一盏平行光当主光并投影。 */
function addLights(scene: THREE.Scene): void {
    // 亮色场景：整体压低光强，保留明暗层次但不把纯色打成白色。
    scene.add(new THREE.HemisphereLight(PALETTE.hemiSky, PALETTE.hemiGround, 0.95));

    const sun = new THREE.DirectionalLight(PALETTE.sun, 1.9);
    sun.position.set(7, 14, 6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(SHADOW.mapSize, SHADOW.mapSize);
    sun.shadow.camera.left = -SHADOW.extent;
    sun.shadow.camera.right = SHADOW.extent;
    sun.shadow.camera.top = SHADOW.extent;
    sun.shadow.camera.bottom = -SHADOW.extent;
    sun.shadow.camera.far = SHADOW.far;
    scene.add(sun);
}

/** 地块：泥土平面 + 可建区网格线 + 边距岩石，下方再垫一层土层做成"浮岛"。 */
function addGround(scene: THREE.Scene): void {
    const plane = new THREE.Mesh(
        // 必须细分：雾的深度是**逐顶点插值**的，200×200 的平面只用 4 个顶点时，
        // 顶点在极远处、插值误差会让画面正中出现一块椭圆亮斑（看着像积水）。
        // 64×64 段足以让插值贴合透视距离，代价只是几千个顶点。
        new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE, 64, 64),
        // Lambert 纯漫反射：Standard 即使 roughness=1 仍有弥散 specular，也会在注视点留亮斑。
        new THREE.MeshLambertMaterial({ color: PALETTE.ground })
    );
    plane.rotation.x = -Math.PI / 2;
    // 地块从 (0,0) 铺到 (GRID_SIZE, GRID_SIZE)，因此中心在 (GRID_SIZE/2, GRID_SIZE/2)。
    plane.position.set(GRID_SIZE / 2, 0, GRID_SIZE / 2);
    plane.receiveShadow = true;
    scene.add(plane);

    const grid = new THREE.GridHelper(GRID_SIZE, GRID_SIZE, PALETTE.gridLine, PALETTE.gridLine);
    grid.position.set(GRID_SIZE / 2, 0.02, GRID_SIZE / 2);
    scene.add(grid);

    addRocks(scene);
}

/**
 * 泥土上的岩石点缀。
 *
 * 纯装饰，不进内核：位置用固定哈希算，不依赖 world.rng，也不会因帧率变化抖动。
 * 一次性写进 InstancedMesh 的矩阵，运行期不再更新。
 *
 * 排布规则：
 *   - 在可建区外的一整片方形区域里随机撒点（不再沿周长排成一圈）；
 *   - 落在可建区（含 0.7 格安全边距）内的直接丢弃，石头绝不压到可点的格子；
 *   - 越靠外越小——远处本来就会被雾吃掉，大石头留给近景，视觉上更自然。
 */
function addRocks(scene: THREE.Scene): void {
    const MAX_ROCKS = 170;
    const geometry = new THREE.DodecahedronGeometry(0.5, 0);
    const material = new THREE.MeshStandardMaterial({
        color: PALETTE.rock,
        roughness: 1,
        metalness: 0,
        // 低面数 + flatShading 才像石块；平滑着色会变成灰色小球。
        flatShading: true,
    });

    const mesh = new THREE.InstancedMesh(geometry, material, MAX_ROCKS);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;

    const dummy = new THREE.Object3D();
    const center = GRID_SIZE / 2;
    /** 可建区内的安全边距：石头不越过这条线。 */
    // 让开游客的散步道（可建区外沿 0.35~2.35 格），石头再往外散。
    const keepOut = GRID_SIZE / 2 + 2.6;
    /** 散布半径（格）：再远的石头会被雾吃掉，没必要生成。 */
    const spread = 26;

    let placed = 0;

    // 丢弃式采样：可建区占的比例不大，所以命中率很高，8 倍尝试足够填满。
    for (let attempt = 0; attempt < MAX_ROCKS * 8 && placed < MAX_ROCKS; attempt += 1) {
        const x = center + (hash(attempt * 3.1) * 2 - 1) * spread;
        const z = center + (hash(attempt * 7.7) * 2 - 1) * spread;

        if (Math.abs(x - center) < keepOut && Math.abs(z - center) < keepOut) continue;

        // 越远越小：切比雪夫距离归一化后最多缩到 55%。
        const distance = Math.max(Math.abs(x - center), Math.abs(z - center));
        const falloff = 1 - Math.min((distance - keepOut) / (spread - keepOut), 1) * 0.45;
        // 平方让"小石头多、大石头少"，比均匀分布更像自然散落。
        const size = (0.34 + hash(attempt * 11.3) ** 2 * 0.76) * falloff;

        dummy.position.set(x, size * 0.28, z);
        dummy.rotation.set(
            (hash(attempt * 2.1) - 0.5) * 0.5,
            hash(attempt * 7.3) * Math.PI * 2,
            (hash(attempt * 4.7) - 0.5) * 0.5
        );
        dummy.scale.set(size, size * (0.65 + hash(attempt * 13.1) * 0.5), size);
        dummy.updateMatrix();
        mesh.setMatrixAt(placed, dummy.matrix);
        placed += 1;
    }

    mesh.count = placed;
    mesh.instanceMatrix.needsUpdate = true;
    scene.add(mesh);
}

/** 确定性哈希（0..1）：给装饰用的"伪随机"，同一输入永远同一结果。 */
function hash(n: number): number {
    const value = Math.sin(n * 127.1) * 43758.5453;
    return value - Math.floor(value);
}

/** 回退几何：每种建筑一个 InstancedMesh，单位圆角方块靠实例缩放适配。 */
function createFallbackMeshes(scene: THREE.Scene): Record<BuildingId, THREE.InstancedMesh> {
    const geometry = new RoundedBoxGeometry(1, 1, 1, 2, 0.06);
    const meshes = {} as Record<BuildingId, THREE.InstancedMesh>;

    for (const type of TYPES) {
        const look = BUILDING_LOOK[type];
        const material = new THREE.MeshStandardMaterial({
            color: look.color,
            emissive: look.emissive,
            roughness: 0.55,
            metalness: 0.05,
        });

        const mesh = new THREE.InstancedMesh(geometry, material, MAX_PER_TYPE);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.count = 0;
        mesh.frustumCulled = false;
        scene.add(mesh);
        meshes[type] = mesh;
    }

    return meshes;
}

/** 选中线框：只有一个，跟随被选中的建筑。 */
function createHighlight(scene: THREE.Scene): THREE.LineSegments {
    const geometry = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
    const material = new THREE.LineBasicMaterial({ color: PALETTE.selection });
    const lines = new THREE.LineSegments(geometry, material);
    lines.visible = false;
    scene.add(lines);
    return lines;
}

/** 放置预览：半透明盒，绿=可放 / 红=不可放。 */
function createPreview(scene: THREE.Scene): THREE.Mesh {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const okMaterial = new THREE.MeshBasicMaterial({ color: PALETTE.previewOk, transparent: true, opacity: 0.28 });
    const badMaterial = new THREE.MeshBasicMaterial({ color: PALETTE.previewBad, transparent: true, opacity: 0.26 });

    const mesh = new THREE.Mesh(geometry, okMaterial);
    mesh.visible = false;
    // 两套材质预先备好，render 时只换引用，不在每帧新建材质。
    mesh.userData.ok = okMaterial;
    mesh.userData.bad = badMaterial;
    scene.add(mesh);
    return mesh;
}

/** 火花池：固定容量的 InstancedMesh。 */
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

/**
 * 回退路径：把建筑写成"单位方块 × 占地 × 类型高度"的实例矩阵。
 * 位置取占地中心，y 抬到半个高度让盒底贴地。
 */
function updateFallbackInstances(
    meshes: Record<BuildingId, THREE.InstancedMesh>,
    vm: ViewModel,
    dummy: THREE.Object3D
): void {
    const counts: Record<BuildingId, number> = { habitat: 0, depot: 0, refinery: 0, greenhouse: 0 };

    for (const building of vm.buildings) {
        const mesh = meshes[building.type];
        const index = counts[building.type];
        if (index >= MAX_PER_TYPE) continue;

        const pop = 1 + building.fresh * 0.5;
        const height = BUILDING_HEIGHT[building.type] * pop;
        // 建造中：整栋往地下沉，随进度升起来。用位移而不是压扁，屋顶形状才不会被拉扁；
        // 地面平面不透明，沉下去的部分自然被遮住。
        const rise = building.phase === "building" ? Math.max(0, building.progress) : 1;
        const sink = height * (1 - rise);

        dummy.position.set(building.x + building.w / 2, height / 2 - sink, building.z + building.h / 2);
        dummy.scale.set(building.w * 0.92, height, building.h * 0.92);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(index, dummy.matrix);

        counts[building.type] = index + 1;
    }

    for (const type of TYPES) {
        const mesh = meshes[type];
        mesh.count = counts[type];
        mesh.instanceMatrix.needsUpdate = true;
    }
}

/**
 * GLB 路径：模型自带真实尺寸与原点（占地中心、底面 y=0），
 * 所以实例矩阵只做平移与"刚建成"的缩放弹跳。
 */
function updateModelInstances(pools: ModelPool[], vm: ViewModel, dummy: THREE.Object3D): void {
    const counts = new Map<THREE.InstancedMesh, number>();

    for (const pool of pools) {
        counts.set(pool.mesh, 0);
    }

    for (const building of vm.buildings) {
        const pop = 1 + building.fresh * 0.5;
        // 建造中：整栋沉到地面以下再升起来（模型原点在底面，直接改 y 即可）。
        const rise = building.phase === "building" ? Math.max(0, building.progress) : 1;
        const sink = BUILDING_HEIGHT[building.type] * (1 - rise);

        for (const pool of pools) {
            if (pool.type !== building.type) continue;

            const index = counts.get(pool.mesh) ?? 0;
            if (index >= MAX_PER_TYPE) continue;

            dummy.position.set(building.x + building.w / 2, -sink, building.z + building.h / 2);
            dummy.scale.setScalar(pop);
            dummy.rotation.set(0, 0, 0);
            dummy.updateMatrix();
            pool.mesh.setMatrixAt(index, dummy.matrix);
            counts.set(pool.mesh, index + 1);
        }
    }

    for (const pool of pools) {
        pool.mesh.count = counts.get(pool.mesh) ?? 0;
        pool.mesh.instanceMatrix.needsUpdate = true;
    }
}

/** 选中线框跟随选中的建筑，略大于本体以免与盒面共面。 */
function updateHighlight(highlight: THREE.LineSegments, vm: ViewModel): void {
    const selected = vm.buildings.find((building) => building.selected);
    if (!selected) {
        highlight.visible = false;
        return;
    }

    const height = BUILDING_HEIGHT[selected.type] + 0.25;
    highlight.visible = true;
    highlight.position.set(selected.x + selected.w / 2, height / 2, selected.z + selected.h / 2);
    highlight.scale.set(selected.w + 0.12, height, selected.h + 0.12);
}

/** 预览盒：位置取预览格，尺寸取建筑占地，颜色按可否放置切换。 */
function updatePreview(preview: THREE.Mesh, vm: ViewModel): void {
    if (!vm.preview) {
        preview.visible = false;
        return;
    }

    const { x, z, w, h, valid } = vm.preview;
    const height = 0.6;

    preview.visible = true;
    preview.material = (valid ? preview.userData.ok : preview.userData.bad) as THREE.Material;
    preview.position.set(x + w / 2, height / 2, z + h / 2);
    preview.scale.set(w * 0.94, height, h * 0.94);
}

/** 把 vm.sparks 写进实例矩阵；寿命越短缩得越小。 */
function updateSparks(mesh: THREE.InstancedMesh, vm: ViewModel, dummy: THREE.Object3D): void {
    const count = Math.min(vm.sparks.length, MAX_SPARKS);

    for (let i = 0; i < count; i += 1) {
        const spark = vm.sparks[i];
        const fade = Math.max(spark.life / SPARK_LIFE, 0);
        dummy.position.set(spark.x, spark.y, spark.z);
        dummy.scale.setScalar(0.4 + fade * 1.1);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
    }

    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
}

/**
 * 游客池：三种衣服颜色各一个 InstancedMesh。
 *
 * 数量跟着评分涨（最多 MAX_TOURIST_SPRITES 个），位置由 present 算好传进来——
 * 内核不维护每个人的坐标，渲染层也不做寻路，只是把实例摆过去。
 */
function createTouristPools(scene: THREE.Scene): THREE.InstancedMesh[] {
    const geometry = new THREE.CapsuleGeometry(0.14, 0.26, 4, 10);
    const colors = [0x3b63b8, 0xa94d85, 0xc07a2a];

    return colors.map((color) => {
        const material = new THREE.MeshStandardMaterial({ color, roughness: 0.8, metalness: 0 });
        const mesh = new THREE.InstancedMesh(geometry, material, MAX_TOURIST_SPRITES);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.castShadow = true;
        mesh.count = 0;
        mesh.frustumCulled = false;
        scene.add(mesh);
        return mesh;
    });
}

/** 按 tone 把游客分到三个颜色池里；没被用到的池 count 归零。 */
function updateTourists(pools: THREE.InstancedMesh[], vm: ViewModel, dummy: THREE.Object3D): void {
    const counts = [0, 0, 0];

    for (let i = 0; i < vm.touristCount; i += 1) {
        const tourist = vm.tourists[i];
        const tone = tourist.tone % pools.length;
        const index = counts[tone];
        if (index >= MAX_TOURIST_SPRITES) continue;

        dummy.position.set(tourist.x, 0.26, tourist.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        pools[tone].setMatrixAt(index, dummy.matrix);
        counts[tone] = index + 1;
    }

    for (let i = 0; i < pools.length; i += 1) {
        pools[i].count = counts[i];
        pools[i].instanceMatrix.needsUpdate = true;
    }
}
