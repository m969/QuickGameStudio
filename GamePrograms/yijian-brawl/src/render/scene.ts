/**
 * render · 3D 场景（卡通 Shader 美术 + 蓄势指示器 / 剑气 Shader）
 *
 * 定位：五层架构里唯一 import three、唯一写 GLSL 的地方（TEMPLATE-SPEC §3）。
 *       本作参考《卡通沙盘》的卡通美术：赛璐璐三阶明暗 + 反壳描边 + 卡通天空 / 海水，
 *       并把「蓄势攻击指示器」和「一剑斩剑气」做成同一个扇形 Shader 的两种用法。
 *
 * 输入：
 *   createScene(canvas)               创建渲染器、沙盘场景、角色 / 宝箱 / 掉落物 / 特效池
 *   scene.render(vm, dt)              每帧应用视图数据
 *   scene.pickGround(clientX, clientY) 屏幕坐标 → 地面世界点（client 蓄势瞄准用）
 *   scene.project(x, y, z)            世界坐标 → 屏幕像素（HUD 姓名牌 / 飘字用）
 *   scene.resize(width, height)       画布尺寸变化
 *
 * 副作用：持有 WebGL 上下文与 GPU 资源；dispose() 释放。
 */
import * as THREE from "three";
import { ARENA_RADIUS } from "../kernel/index.ts";
import type { ViewModel } from "../present/presenter.ts";
import { MAX_PIXEL_RATIO, PALETTE, RIM_COLOR } from "./palette.ts";

/** 场景句柄：client 只依赖这五个成员。 */
export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel, dt: number): void;
    pickGround(clientX: number, clientY: number): { x: number; z: number } | null;
    project(x: number, y: number, z: number): { x: number; y: number; visible: boolean };
    dispose(): void;
}

/** 卡通材质顶点：传世界法线与世界坐标。 */
const TOON_VERTEX = /* glsl */ `
varying vec3 vNormal;
varying vec3 vWorld;
void main() {
    vNormal = normalize(mat3(modelMatrix) * normal);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
}
`;

/** 卡通材质片元：三阶明暗色带 + 硬边高光带 + 边缘光 + sRGB 输出。 */
const TOON_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec3 uBase;
uniform vec3 uShadow;
uniform vec3 uRim;
uniform vec3 uLightDir;
uniform float uSpecular;
uniform float uRimStrength;
varying vec3 vNormal;
varying vec3 vWorld;

void main() {
    vec3 N = normalize(vNormal);
    vec3 L = normalize(uLightDir);
    float ndl = dot(N, L);

    float c1 = smoothstep(-0.06, 0.02, ndl);
    float c2 = smoothstep(0.38, 0.45, ndl);
    float band = c1 * 0.58 + c2 * 0.42;
    vec3 color = mix(uShadow, uBase, band);

    vec3 V = normalize(cameraPosition - vWorld);
    vec3 H = normalize(L + V);
    float spec = smoothstep(0.90, 0.94, dot(N, H));
    color += vec3(1.0, 0.98, 0.92) * spec * uSpecular;

    float rim = smoothstep(0.62, 0.70, 1.0 - max(dot(N, V), 0.0));
    color += uRim * rim * uRimStrength;

    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 反壳描边顶点：沿视空间法线外扩。 */
const OUTLINE_VERTEX = /* glsl */ `
uniform float uThickness;
void main() {
    vec3 n = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    mv.xyz += n * uThickness;
    gl_Position = projectionMatrix * mv;
}
`;

const OUTLINE_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec3 uColor;
void main() {
    gl_FragColor = vec4(uColor, 1.0);
}
`;

/** 天空穹顶顶点。 */
const SKY_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** 天空穹顶片元：俯视相机看下半球，按 vDir.y 做蓝 → 暖色渐变。 */
const SKY_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec3 uTop;
uniform vec3 uMid;
uniform vec3 uBottom;
varying vec3 vDir;
void main() {
    float t = clamp((vDir.y + 0.95) / 0.60, 0.0, 1.0);
    vec3 color = mix(uBottom, uMid, smoothstep(0.05, 0.55, t));
    color = mix(color, uTop, smoothstep(0.55, 0.95, t));
    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 卡通海水顶点。 */
const OCEAN_VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
}
`;

/** 卡通海水片元：深浅硬色块 + 同心波纹带 + 岛边浪花环。 */
const OCEAN_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uTime;
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uFoam;
varying vec3 vWorld;
void main() {
    vec2 p = vWorld.xz;
    float r = length(p);
    float angle = atan(p.y, p.x);

    float shallow = smoothstep(16.5, 12.2, r);
    float band = smoothstep(0.48, 0.52, shallow);
    vec3 color = mix(uDeep, uShallow, band);

    float wave = sin(r * 1.35 - uTime * 1.3 + sin(angle * 4.0 + uTime * 0.35) * 0.8);
    float crest = smoothstep(0.62, 0.70, wave) * smoothstep(15.8, 12.6, r);
    color = mix(color, uShallow * 1.08 + vec3(0.08), crest * 0.55);

    float waveFront = 12.35 + sin(angle * 18.0 + uTime * 1.6) * 0.12;
    float foam = smoothstep(0.55, 0.0, abs(r - waveFront));
    color = mix(color, uFoam, foam * 0.85);

    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/**
 * 扇形地面 Shader（蓄势指示器 + 一剑斩剑气共用）：
 * 平面 UV 映射到 [-1,1] 的局部坐标，正前方为 +Y 方向；r > 1 或 |角度| > uHalfAngle 的片元丢弃。
 * 外缘 / 扇形边缘亮线 + 同心环纹 + 蓄势越高越亮。
 */
const FAN_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FAN_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uHalfAngle;
uniform float uRatio;
uniform float uAlpha;
uniform float uTime;
uniform vec3 uColor;
varying vec2 vUv;

void main() {
    vec2 p = vec2(vUv.x * 2.0 - 1.0, 1.0 - vUv.y * 2.0);
    float r = length(p);
    if (r > 1.0) discard;
    float ang = abs(atan(p.x, p.y));
    if (ang > uHalfAngle) discard;

    float rim = smoothstep(0.86, 1.0, r);
    float side = smoothstep(uHalfAngle - 0.08, uHalfAngle, ang);
    float rings = smoothstep(0.72, 0.78, sin(r * 15.0 - uTime * 4.0) * 0.5 + 0.5) * 0.5;
    float edge = max(rim, side);

    vec3 color = mix(uColor, vec3(1.0), edge * 0.55 + uRatio * 0.25);
    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    float alpha = (0.15 + edge * 0.42 + rings * 0.08 + uRatio * 0.10) * uAlpha;
    gl_FragColor = vec4(color, clamp(alpha, 0.0, 0.9));
}
`;

/** 创建卡通材质。 */
function createToonMaterial(
    base: THREE.ColorRepresentation,
    shadow: THREE.ColorRepresentation,
    options: { specular?: number; rimStrength?: number; rim?: THREE.ColorRepresentation } = {}
): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: TOON_VERTEX,
        fragmentShader: TOON_FRAGMENT,
        uniforms: {
            uBase: { value: new THREE.Color(base) },
            uShadow: { value: new THREE.Color(shadow) },
            uRim: { value: new THREE.Color(options.rim ?? RIM_COLOR) },
            uLightDir: { value: new THREE.Vector3(PALETTE.lightDir.x, PALETTE.lightDir.y, PALETTE.lightDir.z) },
            uSpecular: { value: options.specular ?? 0 },
            uRimStrength: { value: options.rimStrength ?? 0.18 },
        },
    });
}

/** 创建反壳描边材质。 */
function createOutlineMaterial(thickness: number): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: OUTLINE_VERTEX,
        fragmentShader: OUTLINE_FRAGMENT,
        uniforms: {
            uThickness: { value: thickness },
            uColor: { value: new THREE.Color(PALETTE.outline) },
        },
        side: THREE.BackSide,
    });
}

/** 把十六进制颜色变暗当作卡通暗面（用于掉落物武器等动态颜色）。 */
function darken(color: THREE.Color, factor = 0.68): THREE.Color {
    return color.clone().multiplyScalar(factor);
}

/** 扇形/剑气 Shader 材质。 */
function createFanMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: FAN_VERTEX,
        fragmentShader: FAN_FRAGMENT,
        uniforms: {
            uHalfAngle: { value: 0.6 },
            uRatio: { value: 0 },
            uAlpha: { value: 1 },
            uTime: { value: 0 },
            uColor: { value: new THREE.Color(0x9bf6ff) },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
    });
}

/** 玩家可视化：人形剑修组 + 独立材质（用于换色 / 武器色 / 护盾环）。 */
interface PlayerVisual {
    group: THREE.Group;
    robeMaterial: THREE.ShaderMaterial;
    swordMaterial: THREE.ShaderMaterial;
    shieldRing: THREE.Mesh;
    shieldMaterial: THREE.MeshBasicMaterial;
}

/** 创建渲染器与卡通擂台场景。 */
export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer.toneMapping = THREE.NoToneMapping;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(PALETTE.skyMid);

    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 260);
    const outlineMaterial = createOutlineMaterial(0.045);

    /** 给网格挂反壳描边子节点（共用几何，不新建几何）。 */
    function addOutline(mesh: THREE.Mesh, thickness?: number): void {
        const material = thickness === undefined ? outlineMaterial : createOutlineMaterial(thickness);
        const outline = new THREE.Mesh(mesh.geometry, material);
        outline.renderOrder = -1;
        mesh.add(outline);
    }

    // ---------- 天空 / 海水 / 沙盘底座 ----------
    const sky = new THREE.Mesh(
        new THREE.SphereGeometry(95, 32, 16),
        new THREE.ShaderMaterial({
            vertexShader: SKY_VERTEX,
            fragmentShader: SKY_FRAGMENT,
            uniforms: {
                uTop: { value: new THREE.Color(PALETTE.skyTop) },
                uMid: { value: new THREE.Color(PALETTE.skyMid) },
                uBottom: { value: new THREE.Color(PALETTE.skyBottom) },
            },
            side: THREE.BackSide,
            depthWrite: false,
        })
    );
    scene.add(sky);

    const oceanMaterial = new THREE.ShaderMaterial({
        vertexShader: OCEAN_VERTEX,
        fragmentShader: OCEAN_FRAGMENT,
        uniforms: {
            uTime: { value: 0 },
            uDeep: { value: new THREE.Color(PALETTE.oceanDeep) },
            uShallow: { value: new THREE.Color(PALETTE.oceanShallow) },
            uFoam: { value: new THREE.Color(PALETTE.oceanFoam) },
        },
    });
    const ocean = new THREE.Mesh(new THREE.CircleGeometry(15.5, 72), oceanMaterial);
    ocean.rotation.x = -Math.PI / 2;
    ocean.position.y = -0.58;
    scene.add(ocean);

    const baseGeometry = new THREE.CylinderGeometry(15.5, 15.8, 0.6, 64);
    const base = new THREE.Mesh(baseGeometry, createToonMaterial(0xe8f7ff, 0xb9d9ec, { rimStrength: 0.1 }));
    base.position.y = -1.0;
    scene.add(base);
    const baseOutline = new THREE.Mesh(baseGeometry, outlineMaterial);
    baseOutline.position.y = -1.0;
    scene.add(baseOutline);

    // ---------- 岛屿 + 中央擂台 ----------
    const grassMaterial = createToonMaterial(PALETTE.grassBase, PALETTE.grassShadow, { rimStrength: 0.08 });
    const cliffMaterial = createToonMaterial(PALETTE.cliffBase, PALETTE.cliffShadow, { rimStrength: 0.1 });
    const islandGeometry = new THREE.CylinderGeometry(12.4, 13.1, 1.2, 40, 1, false);
    const island = new THREE.Mesh(islandGeometry, [cliffMaterial, grassMaterial, cliffMaterial]);
    island.position.y = -0.6;
    scene.add(island);
    const islandOutline = new THREE.Mesh(islandGeometry, outlineMaterial);
    islandOutline.position.y = -0.6;
    scene.add(islandOutline);

    // 可活动擂台地面：浅玉色圆台 + 环形石边
    const arenaMaterial = createToonMaterial(PALETTE.arenaBase, PALETTE.arenaShadow, { rimStrength: 0.06 });
    const arenaFloor = new THREE.Mesh(new THREE.CircleGeometry(ARENA_RADIUS, 64), arenaMaterial);
    arenaFloor.rotation.x = -Math.PI / 2;
    arenaFloor.position.y = 0.012;
    scene.add(arenaFloor);

    const arenaRimMaterial = createToonMaterial(PALETTE.arenaRimBase, PALETTE.arenaRimShadow, { rimStrength: 0.08 });
    const arenaRim = new THREE.Mesh(
        new THREE.RingGeometry(ARENA_RADIUS - 0.16, ARENA_RADIUS + 0.26, 72),
        arenaRimMaterial
    );
    arenaRim.rotation.x = -Math.PI / 2;
    arenaRim.position.y = 0.02;
    scene.add(arenaRim);

    // 草地色斑
    const patchLightMaterial = createToonMaterial(PALETTE.grassLight, PALETTE.grassBase, { rimStrength: 0.04 });
    const patchDarkMaterial = createToonMaterial(PALETTE.grassDark, PALETTE.grassShadow, { rimStrength: 0.04 });
    const patchGeometry = new THREE.CircleGeometry(1, 24);
    const patches: Array<{ x: number; z: number; r: number; light: boolean }> = [
        { x: -9.5, z: -8.2, r: 2.0, light: true },
        { x: 9.8, z: -5.5, r: 1.5, light: false },
        { x: -8.4, z: 8.6, r: 1.6, light: false },
        { x: 8.8, z: 8.2, r: 1.8, light: true },
    ];
    for (const patch of patches) {
        const mesh = new THREE.Mesh(patchGeometry, patch.light ? patchLightMaterial : patchDarkMaterial);
        mesh.rotation.x = -Math.PI / 2;
        mesh.scale.set(patch.r, patch.r * 0.75, 1);
        mesh.position.set(patch.x, 0.014, patch.z);
        scene.add(mesh);
    }

    // ---------- 静态装饰：树 / 石 / 草丛 / 花 ----------
    const trunkMaterial = createToonMaterial(PALETTE.trunkBase, PALETTE.trunkShadow, { rimStrength: 0.12 });
    const leafMaterial = createToonMaterial(PALETTE.leafBase, PALETTE.leafShadow, { rimStrength: 0.2 });
    const leafLightMaterial = createToonMaterial(PALETTE.leafLight, PALETTE.leafBase, { rimStrength: 0.22 });
    const rockMaterial = createToonMaterial(PALETTE.rockBase, PALETTE.rockShadow, { rimStrength: 0.15 });
    const blobShadowMaterial = new THREE.MeshBasicMaterial({
        color: PALETTE.blobShadow,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
    });

    const trunkGeometry = new THREE.CylinderGeometry(0.2, 0.3, 1.15, 8);
    const leafGeometry = new THREE.SphereGeometry(0.85, 12, 10);
    const leafSmallGeometry = new THREE.SphereGeometry(0.58, 10, 8);
    const treePositions: [number, number][] = [
        [-11.2, -3.6],
        [11.2, -3.4],
        [-7.6, 8.6],
        [8.0, 8.6],
        [-2.8, 11.8],
        [5.0, 11.2],
    ];
    for (const [x, z] of treePositions) {
        const tree = new THREE.Group();
        tree.position.set(x, 0, z);
        tree.rotation.y = Math.atan2(-x, -z);

        const trunk = new THREE.Mesh(trunkGeometry, trunkMaterial);
        trunk.position.y = 0.58;
        addOutline(trunk);
        tree.add(trunk);

        const topLeaf = new THREE.Mesh(leafGeometry, leafMaterial);
        topLeaf.position.y = 1.8;
        addOutline(topLeaf);
        tree.add(topLeaf);

        const leftLeaf = new THREE.Mesh(leafSmallGeometry, leafMaterial);
        leftLeaf.position.set(-0.5, 1.5, 0.08);
        addOutline(leftLeaf);
        tree.add(leftLeaf);

        const rightLeaf = new THREE.Mesh(leafSmallGeometry, leafLightMaterial);
        rightLeaf.position.set(0.48, 1.55, -0.08);
        addOutline(rightLeaf);
        tree.add(rightLeaf);

        const crown = new THREE.Mesh(leafSmallGeometry, leafLightMaterial);
        crown.position.set(0, 2.28, 0);
        crown.scale.setScalar(0.8);
        addOutline(crown);
        tree.add(crown);

        const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.95, 16), blobShadowMaterial);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = 0.02;
        tree.add(shadow);
        scene.add(tree);
    }

    const rockGeometry = new THREE.DodecahedronGeometry(0.5, 0);
    const rockPositions: [number, number, number][] = [
        [-10.8, 3.2, 0.5],
        [10.6, 2.8, 0.42],
        [-4.8, 11.2, 0.46],
        [2.4, -11.6, 0.4],
        [-1.0, 11.8, 0.38],
    ];
    for (const [x, z, scale] of rockPositions) {
        const rock = new THREE.Mesh(rockGeometry, rockMaterial);
        rock.position.set(x, scale * 0.42, z);
        rock.scale.setScalar(scale * 1.6);
        rock.rotation.set(x * 0.3, z * 0.5, 0.1);
        addOutline(rock);
        scene.add(rock);

        const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.55 * scale * 1.6, 14), blobShadowMaterial);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.set(x, 0.02, z);
        scene.add(shadow);
    }

    // 草丛（16 个，<32 不实例化）+ 花（6 朵）
    const tuftGeometry = new THREE.ConeGeometry(0.1, 0.32, 5);
    const tuftMaterial = createToonMaterial(PALETTE.leafLight, PALETTE.leafShadow, { rimStrength: 0.05 });
    const tuftPositions: [number, number][] = [
        [-8.6, -6.4], [-6.8, 6.2], [-1.8, 9.8], [2.0, 7.6], [6.4, 5.8], [8.2, -1.6],
        [6.8, -8.2], [1.2, -8.8], [-3.8, -8.2], [-8.2, 4.8], [-7.6, -1.4], [9.6, 2.2],
        [0.2, 10.8], [-4.2, 10.4], [9.2, 7.8], [-10.2, 0.8],
    ];
    for (const [x, z] of tuftPositions) {
        const tuft = new THREE.Mesh(tuftGeometry, tuftMaterial);
        tuft.position.set(x, 0.16, z);
        tuft.rotation.y = x * 0.7 + z * 0.3;
        scene.add(tuft);
    }

    const stemGeometry = new THREE.CylinderGeometry(0.025, 0.03, 0.26, 5);
    const stemMaterial = createToonMaterial(PALETTE.grassDark, PALETTE.grassShadow, { rimStrength: 0.05 });
    const petalGeometry = new THREE.SphereGeometry(0.095, 8, 6);
    const flowerMaterials = [
        createToonMaterial(0xff8fb1, 0xd9648a, { rimStrength: 0.1 }),
        createToonMaterial(0xfff3b0, 0xe0c36a, { rimStrength: 0.1 }),
        createToonMaterial(0xb9a7ff, 0x8a78d6, { rimStrength: 0.1 }),
    ];
    const flowerPositions: [number, number, number][] = [
        [-9.8, -2.2, 0], [-6.2, 8.4, 1], [0.8, 8.8, 2], [6.8, -6.6, 0],
        [9.8, 4.6, 1], [-4.6, -10.2, 2],
    ];
    for (const [x, z, colorIndex] of flowerPositions) {
        const stem = new THREE.Mesh(stemGeometry, stemMaterial);
        stem.position.set(x, 0.13, z);
        scene.add(stem);
        const petal = new THREE.Mesh(petalGeometry, flowerMaterials[colorIndex]);
        petal.position.set(x, 0.29, z);
        scene.add(petal);
    }

    // ---------- 宝箱池 ----------
    const chestPool: THREE.Group[] = [];
    const chestVisuals = new Map<number, THREE.Group>();
    const chestWoodMaterial = createToonMaterial(PALETTE.chestWoodBase, PALETTE.chestWoodShadow, { rimStrength: 0.16 });
    const chestGoldMaterial = createToonMaterial(PALETTE.chestGoldBase, PALETTE.chestGoldShadow, {
        specular: 0.5,
        rimStrength: 0.22,
    });

    function createChestVisual(): THREE.Group {
        const group = new THREE.Group();

        const body = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.55, 0.7), chestWoodMaterial);
        body.position.y = 0.3;
        addOutline(body);
        group.add(body);

        const lid = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.24, 0.76), chestGoldMaterial);
        lid.position.y = 0.68;
        addOutline(lid);
        group.add(lid);

        const trim = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.1, 0.79), chestGoldMaterial);
        trim.position.y = 0.54;
        group.add(trim);

        const lock = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), chestGoldMaterial);
        lock.position.set(0, 0.52, 0.38);
        group.add(lock);

        const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.62, 16), blobShadowMaterial);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = 0.022;
        group.add(shadow);

        return group;
    }

    function syncChests(vm: ViewModel): void {
        const seen = new Set<number>();
        for (const chest of vm.chests) {
            if (!chest.alive) continue;
            seen.add(chest.id);
            let visual = chestVisuals.get(chest.id);
            if (!visual) {
                visual = chestPool.pop() ?? createChestVisual();
                chestVisuals.set(chest.id, visual);
                scene.add(visual);
            }
            visual.visible = true;
            visual.position.set(chest.x, 0, chest.z);
        }
        for (const [id, visual] of chestVisuals) {
            if (seen.has(id)) continue;
            visual.visible = false;
            scene.remove(visual);
            chestPool.push(visual);
            chestVisuals.delete(id);
        }
    }

    // ---------- 掉落物（武器 / 道具）----------
    interface DropVisual {
        group: THREE.Group;
        kind: "weapon" | "item";
    }
    const dropVisuals = new Map<number, DropVisual>();
    const dropPool: DropVisual[] = [];
    const bladeGeometry = new THREE.BoxGeometry(0.13, 0.72, 0.06);
    const guardGeometry = new THREE.BoxGeometry(0.32, 0.08, 0.1);
    const hiltGeometry = new THREE.CylinderGeometry(0.055, 0.055, 0.28, 6);
    const itemGeometry = new THREE.OctahedronGeometry(0.3, 0);

    function createDropVisual(kind: "weapon" | "item", color: THREE.Color): DropVisual {
        const group = new THREE.Group();
        const baseMat = createToonMaterial(color, darken(color, 0.6), { specular: 0.35, rimStrength: 0.3 });
        if (kind === "weapon") {
            const blade = new THREE.Mesh(bladeGeometry, baseMat);
            blade.position.y = 0.52;
            addOutline(blade);
            group.add(blade);
            const guard = new THREE.Mesh(guardGeometry, chestGoldMaterial);
            guard.position.y = 0.12;
            addOutline(guard);
            group.add(guard);
            const hilt = new THREE.Mesh(hiltGeometry, chestWoodMaterial);
            hilt.position.y = -0.1;
            group.add(hilt);
        } else {
            const orb = new THREE.Mesh(itemGeometry, baseMat);
            orb.position.y = 0.55;
            addOutline(orb);
            group.add(orb);
        }
        return { group, kind };
    }

    function syncDrops(vm: ViewModel): void {
        const seen = new Set<number>();
        for (const drop of vm.drops) {
            seen.add(drop.id);
            let visual = dropVisuals.get(drop.id);
            const color = new THREE.Color(drop.color);
            if (!visual || visual.kind !== drop.kind) {
                if (visual) {
                    scene.remove(visual.group);
                    dropPool.push(visual);
                }
                const pooled = dropPool.findIndex((entry) => entry.kind === drop.kind);
                if (pooled >= 0) {
                    visual = dropPool.splice(pooled, 1)[0];
                } else {
                    visual = createDropVisual(drop.kind, color);
                }
                // 重建材质主色（按掉落物定义的颜色）
                visual.group.traverse((child) => {
                    if (child instanceof THREE.Mesh && child.material instanceof THREE.ShaderMaterial && child.material.uniforms.uBase) {
                        child.material.uniforms.uBase.value.set(color);
                        child.material.uniforms.uShadow.value.copy(darken(color, 0.6));
                    }
                });
                dropVisuals.set(drop.id, visual);
                scene.add(visual.group);
            }
            visual.group.visible = true;
            visual.group.position.set(drop.x, drop.y - 0.35, drop.z);
            visual.group.rotation.y = vm.time * 1.8 + drop.id * 0.7;
        }
        for (const [id, visual] of dropVisuals) {
            if (seen.has(id)) continue;
            visual.group.visible = false;
            scene.remove(visual.group);
            dropPool.push(visual);
            dropVisuals.delete(id);
        }
    }

    // ---------- 玩家角色（卡通修仙剑修）----------
    const skinMaterial = createToonMaterial(PALETTE.skinBase, PALETTE.skinShadow, { rimStrength: 0.12 });
    const hairMaterial = createToonMaterial(PALETTE.hairBase, PALETTE.hairShadow, { rimStrength: 0.1 });
    const beltMaterial = createToonMaterial(PALETTE.beltBase, PALETTE.beltShadow, { rimStrength: 0.1 });
    const eyeMaterial = createToonMaterial(0x2b2d42, 0x141620, { rimStrength: 0 });

    const robeGeometry = new THREE.CylinderGeometry(0.24, 0.46, 0.86, 8);
    const beltGeometry = new THREE.CylinderGeometry(0.37, 0.37, 0.12, 8);
    const headGeometry = new THREE.SphereGeometry(0.28, 14, 12);
    const hairGeometry = new THREE.SphereGeometry(0.2, 12, 10);
    const bunGeometry = new THREE.SphereGeometry(0.11, 10, 8);
    const eyeGeometry = new THREE.SphereGeometry(0.045, 8, 6);
    const backBladeGeometry = new THREE.BoxGeometry(0.075, 0.85, 0.04);
    const backGuardGeometry = new THREE.BoxGeometry(0.22, 0.06, 0.07);

    const playerVisuals = new Map<string, PlayerVisual>();
    const playerPool: PlayerVisual[] = [];

    function createPlayerVisual(baseColor: number, shadowColor: number): PlayerVisual {
        const group = new THREE.Group();
        const robeMaterial = createToonMaterial(baseColor, shadowColor, { rimStrength: 0.26 });
        const swordMaterial = createToonMaterial(0xb8c4d4, 0x7f8a9c, { specular: 0.4, rimStrength: 0.2 });

        const robe = new THREE.Mesh(robeGeometry, robeMaterial);
        robe.position.y = 0.52;
        addOutline(robe);
        group.add(robe);

        const belt = new THREE.Mesh(beltGeometry, beltMaterial);
        belt.position.y = 0.78;
        group.add(belt);

        const head = new THREE.Mesh(headGeometry, skinMaterial);
        head.position.y = 1.17;
        addOutline(head);
        group.add(head);

        const hair = new THREE.Mesh(hairGeometry, hairMaterial);
        hair.position.set(0, 1.36, -0.04);
        addOutline(hair);
        group.add(hair);

        const bun = new THREE.Mesh(bunGeometry, hairMaterial);
        bun.position.set(0, 1.53, -0.06);
        addOutline(bun);
        group.add(bun);

        for (const side of [-1, 1]) {
            const eye = new THREE.Mesh(eyeGeometry, eyeMaterial);
            eye.position.set(side * 0.1, 1.19, 0.25);
            group.add(eye);
        }

        const blade = new THREE.Mesh(backBladeGeometry, swordMaterial);
        blade.position.set(0.28, 0.95, -0.26);
        blade.rotation.z = 0.42;
        addOutline(blade);
        group.add(blade);

        const guard = new THREE.Mesh(backGuardGeometry, beltMaterial);
        guard.position.set(0.16, 0.53, -0.26);
        guard.rotation.z = 0.42;
        group.add(guard);

        const shieldMaterial = new THREE.MeshBasicMaterial({
            color: PALETTE.shield,
            transparent: true,
            opacity: 0.4,
            side: THREE.DoubleSide,
            depthWrite: false,
        });
        const shieldRing = new THREE.Mesh(new THREE.RingGeometry(0.7, 0.84, 28), shieldMaterial);
        shieldRing.rotation.x = -Math.PI / 2;
        shieldRing.position.y = 0.075;
        group.add(shieldRing);

        const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.52, 16), blobShadowMaterial);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = 0.02;
        group.add(shadow);

        group.scale.setScalar(1.3);
        return { group, robeMaterial, swordMaterial, shieldRing, shieldMaterial };
    }

    function syncPlayers(vm: ViewModel, dt: number): void {
        const seen = new Set<string>();
        for (const player of vm.players) {
            seen.add(player.id);
            let visual = playerVisuals.get(player.id);
            if (!visual) {
                visual = playerPool.pop() ?? createPlayerVisual(player.baseColor, player.shadowColor);
                if (!playerVisuals.has(player.id)) {
                    // 池复用时要按新玩家配色刷新材质
                    visual.robeMaterial.uniforms.uBase.value.set(player.baseColor);
                    visual.robeMaterial.uniforms.uShadow.value.set(player.shadowColor);
                }
                playerVisuals.set(player.id, visual);
                scene.add(visual.group);
            }
            visual.group.visible = player.alive;
            if (!player.alive) continue;
            visual.group.position.set(player.x, 0, player.z);
            visual.group.rotation.y = player.heading;
            // 剑刃随当前武器变色
            const weaponColor = new THREE.Color(player.weaponColor);
            visual.swordMaterial.uniforms.uBase.value.copy(weaponColor);
            visual.swordMaterial.uniforms.uShadow.value.copy(darken(weaponColor, 0.62));

            const hasShield = player.shield > 0;
            visual.shieldRing.visible = hasShield;
            if (hasShield) {
                visual.shieldRing.scale.setScalar(1 + Math.sin(vm.time * 4 + player.x) * 0.04);
                visual.shieldRing.rotation.z += dt * 0.6;
                visual.shieldMaterial.opacity = 0.24 + player.shield * 0.12;
            }
        }
        for (const [id, visual] of playerVisuals) {
            if (seen.has(id)) continue;
            visual.group.visible = false;
            scene.remove(visual.group);
            playerPool.push(visual);
            playerVisuals.delete(id);
        }
    }

    // ---------- 蓄势指示器池 + 剑气特效池 ----------
    const fanGeometry = new THREE.PlaneGeometry(2, 2);
    fanGeometry.rotateX(-Math.PI / 2);

    const indicatorPool: THREE.Mesh[] = [];
    const indicatorCount = 6;
    for (let i = 0; i < indicatorCount; i += 1) {
        const mesh = new THREE.Mesh(fanGeometry, createFanMaterial());
        mesh.visible = false;
        mesh.renderOrder = 2;
        mesh.frustumCulled = false;
        scene.add(mesh);
        indicatorPool.push(mesh);
    }

    const slashPool: THREE.Mesh[] = [];
    const slashCount = 10;
    for (let i = 0; i < slashCount; i += 1) {
        const mesh = new THREE.Mesh(fanGeometry, createFanMaterial());
        mesh.visible = false;
        mesh.renderOrder = 3;
        mesh.frustumCulled = false;
        scene.add(mesh);
        slashPool.push(mesh);
    }

    const ringPool: Array<{ mesh: THREE.Mesh; material: THREE.MeshBasicMaterial }> = [];
    const ringGeometry = new THREE.RingGeometry(0.62, 0.78, 32);
    for (let i = 0; i < 8; i += 1) {
        const material = new THREE.MeshBasicMaterial({
            color: 0xffd166,
            transparent: true,
            opacity: 0.7,
            side: THREE.DoubleSide,
            depthWrite: false,
        });
        const mesh = new THREE.Mesh(ringGeometry, material);
        mesh.rotation.x = -Math.PI / 2;
        mesh.visible = false;
        mesh.renderOrder = 3;
        scene.add(mesh);
        ringPool.push({ mesh, material });
    }

    function syncIndicators(vm: ViewModel): void {
        let index = 0;
        for (const player of vm.players) {
            if (!player.alive || !player.charging) continue;
            if (index >= indicatorPool.length) break;
            const mesh = indicatorPool[index++];
            const material = mesh.material as THREE.ShaderMaterial;
            material.uniforms.uHalfAngle.value = player.attackHalfAngle;
            material.uniforms.uRatio.value = player.chargeRatio;
            material.uniforms.uAlpha.value = 1;
            material.uniforms.uTime.value = vm.time;
            material.uniforms.uColor.value.set(player.isHuman ? 0x8ff6ff : 0xffa46b);
            mesh.visible = true;
            mesh.position.set(player.x, 0.07, player.z);
            mesh.rotation.y = player.attackDir;
            mesh.scale.set(player.attackRange, 1, player.attackRange);
        }
        for (let i = index; i < indicatorPool.length; i += 1) indicatorPool[i].visible = false;
    }

    function syncEffects(vm: ViewModel): void {
        let slashIndex = 0;
        let ringIndex = 0;
        for (const effect of vm.effects) {
            if (effect.kind === "slash") {
                if (slashIndex >= slashPool.length) continue;
                const mesh = slashPool[slashIndex++];
                const material = mesh.material as THREE.ShaderMaterial;
                material.uniforms.uHalfAngle.value = effect.halfAngle;
                material.uniforms.uRatio.value = effect.ratio;
                material.uniforms.uAlpha.value = effect.life;
                material.uniforms.uTime.value = vm.time;
                material.uniforms.uColor.value.set(effect.color);
                mesh.visible = true;
                mesh.position.set(effect.x, 0.08, effect.z);
                mesh.rotation.y = effect.dir;
                mesh.scale.set(effect.range, 1, effect.range);
                continue;
            }
            if (ringIndex >= ringPool.length) continue;
            const entry = ringPool[ringIndex++];
            entry.material.color.set(effect.color);
            entry.material.opacity = effect.life * 0.75;
            entry.mesh.visible = true;
            entry.mesh.position.set(effect.x, 0.09, effect.z);
            const scale = effect.range * (0.7 + (1 - effect.life) * 0.9);
            entry.mesh.scale.setScalar(scale);
        }
        for (let i = slashIndex; i < slashPool.length; i += 1) slashPool[i].visible = false;
        for (let i = ringIndex; i < ringPool.length; i += 1) ringPool[i].mesh.visible = false;
    }

    // ---------- 拾取 / 投影复用对象 ----------
    const raycaster = new THREE.Raycaster();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const ndc = new THREE.Vector2();
    const groundHit = new THREE.Vector3();
    const projectVector = new THREE.Vector3();

    let viewWidth = 1;
    let viewHeight = 1;

    function resize(width: number, height: number): void {
        viewWidth = Math.max(width, 1);
        viewHeight = Math.max(height, 1);
        renderer.setSize(viewWidth, viewHeight, false);
        camera.aspect = viewWidth / viewHeight;
        camera.updateProjectionMatrix();
    }

    function render(vm: ViewModel, dt: number): void {
        applyCamera(camera, vm);
        oceanMaterial.uniforms.uTime.value = vm.time;

        syncPlayers(vm, dt);
        syncChests(vm);
        syncDrops(vm);
        syncIndicators(vm);
        syncEffects(vm);

        renderer.render(scene, camera);
    }

    function pickGround(clientX: number, clientY: number): { x: number; z: number } | null {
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
        islandGeometry.dispose();
        baseGeometry.dispose();
        arenaFloor.geometry.dispose();
        arenaRim.geometry.dispose();
        fanGeometry.dispose();
        ringGeometry.dispose();
        renderer.dispose();
    }

    return { resize, render, pickGround, project, dispose };
}

/** 把 present 算好的相机姿态搬到 three 的相机上（这里不重算角度）。 */
function applyCamera(camera: THREE.PerspectiveCamera, vm: ViewModel): void {
    camera.position.set(vm.camera.position.x, vm.camera.position.y, vm.camera.position.z);
    camera.lookAt(vm.camera.target.x, vm.camera.target.y, vm.camera.target.z);
}
