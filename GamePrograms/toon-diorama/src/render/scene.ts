/**
 * render · 3D 场景（卡通 Shader 美术展示）
 *
 * 定位：五层架构里唯一 import three、唯一写 GLSL 的地方（TEMPLATE-SPEC §3）。
 *       这是卡通美术风格展示：不使用后处理特效，靠 Shader 画出赛璐璐色带、硬边高光、
 *       边缘光、反壳描边、卡通渐变天空与分层海水，把玩法世界做成一块「卡通沙盘」。
 *
 * 卡通 Shader 资产（全部内联在本文件）：
 *   - Toon 材质：三阶明暗色带（暗面 / 过渡 / 亮面）+ 硬边高光带 + 卡通边缘光
 *   - 描边：反壳法（BackSide + 法线外扩），屏幕空间厚度稳定
 *   - 天空：半球渐变 + 卡通太阳圆盘
 *   - 海水：深海 / 浅滩硬色块 + 同心波纹带 + 岛边白色浪花环
 *   - 角色与道具：小狐狸（球体拼装）+ 五角星（ExtrudeGeometry）+ 树 / 石 / 草丛 / 花
 *
 * 输入：
 *   createScene(canvas)               创建渲染器与场景，加一次天空 / 海 / 岛 / 角色 / 目标
 *   scene.render(vm, dt)              每帧应用视图数据
 *   scene.pickGround(clientX, clientY) 屏幕坐标 → 地面 y=0 上的世界点（client 做拾取用）
 *   scene.resize(width, height)       画布尺寸变化
 *
 * 副作用：持有 WebGL 上下文与 GPU 资源；dispose() 释放。
 */
import * as THREE from "three";
import { MAX_SPARKS, SPARK_LIFE, SPARK_SIZE, type ViewModel } from "../present/presenter.ts";
import { MAX_PIXEL_RATIO, PALETTE, RIM_COLOR } from "./palette.ts";

/** 场景句柄：client 只依赖这五个成员。 */
export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel, dt: number): void;
    /** 屏幕像素坐标 → 地面上的世界点；射线打不到地面时返回 null。 */
    pickGround(clientX: number, clientY: number): { x: number; z: number } | null;
    dispose(): void;
}

/** 卡通材质顶点：传世界法线与世界坐标（光照按世界空间固定方向算）。 */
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

/** 卡通材质片元：三阶明暗色带 + 硬边高光带 + 边缘光。 */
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

    // 三阶赛璐璐明暗：暗面 → 过渡 → 亮面，硬边切换
    float c1 = smoothstep(-0.06, 0.02, ndl);
    float c2 = smoothstep(0.38, 0.45, ndl);
    float band = c1 * 0.58 + c2 * 0.42;
    vec3 color = mix(uShadow, uBase, band);

    // 硬边高光带（只在需要高光的材质上打开）
    vec3 V = normalize(cameraPosition - vWorld);
    vec3 H = normalize(L + V);
    float spec = smoothstep(0.90, 0.94, dot(N, H));
    color += vec3(1.0, 0.98, 0.92) * spec * uSpecular;

    // 卡通边缘光带（菲涅尔做阈值，保持硬边）
    float rim = smoothstep(0.62, 0.70, 1.0 - max(dot(N, V), 0.0));
    color += uRim * rim * uRimStrength;

    // 颜色 uniform 在线性空间，输出前转回 sRGB，保持调色板明亮清新
    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 反壳描边顶点：沿视空间法线外扩，厚度不随距离/模型缩放剧烈变化。 */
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

/** 天空穹顶顶点：局部方向即世界方向（穹顶以原点为中心）。 */
const SKY_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** 天空穹顶片元：三段渐变 + 卡通太阳圆盘。 */
const SKY_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec3 uTop;
uniform vec3 uMid;
uniform vec3 uBottom;
uniform vec3 uSunDir;
varying vec3 vDir;

void main() {
    // 45° 俯视相机看到的是天空穹顶的下半球：射线越靠屏幕上方越接近地平线（vDir.y 越大）
    float t = clamp((vDir.y + 0.95) / 0.60, 0.0, 1.0);
    vec3 color = mix(uBottom, uMid, smoothstep(0.05, 0.55, t));
    color = mix(color, uTop, smoothstep(0.55, 0.95, t));
    float sun = smoothstep(0.992, 0.996, dot(normalize(vDir), normalize(uSunDir)));
    color = mix(color, vec3(1.0, 0.96, 0.78), sun);
    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 卡通海水顶点：传世界坐标给片元算同心波纹。 */
const OCEAN_VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
}
`;

/** 卡通海水片元：深浅分层色块 + 同心波纹带 + 岛边浪花环。 */
const OCEAN_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uTime;
uniform float uPulse;
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uFoam;
varying vec3 vWorld;

void main() {
    vec2 p = vWorld.xz;
    float r = length(p);
    float angle = atan(p.y, p.x);

    // 浅滩到深海的硬边分层色块
    float shallow = smoothstep(16.5, 12.2, r);
    float band = smoothstep(0.48, 0.52, shallow);
    vec3 color = mix(uDeep, uShallow, band);

    // 卡通同心波纹带：随时间缓慢推进
    float wave = sin(r * 1.35 - uTime * 1.3 + sin(angle * 4.0 + uTime * 0.35) * 0.8);
    float crest = smoothstep(0.62, 0.70, wave) * smoothstep(15.8, 12.6, r);
    color = mix(color, uShallow * 1.08 + vec3(0.08), crest * 0.55);

    // 岛边白色浪花环，受拾取脉冲影响轻轻变宽
    float waveFront = 12.35 + sin(angle * 18.0 + uTime * 1.6) * 0.12;
    float foam = smoothstep(0.55 + uPulse * 0.25, 0.0, abs(r - waveFront));
    color = mix(color, uFoam, foam * 0.85);

    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 创建卡通材质：亮面颜色 / 暗面颜色 / 可选硬高光与边缘光强度。 */
function createToonMaterial(
    base: number,
    shadow: number,
    options: { specular?: number; rimStrength?: number; rim?: number } = {}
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

/** 创建渲染器与卡通沙盘场景。所有几何体一次性建好，运行期只改 transform。 */
export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer.toneMapping = THREE.NoToneMapping;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(PALETTE.skyMid);

    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 260);

    // 共享描边材质：外扩厚度用视空间单位，所有物体共用一档
    const outlineMaterial = createOutlineMaterial(0.045);

    /** 给网格加一层反壳描边子节点（共用几何体，不新建几何）。 */
    function addOutline(mesh: THREE.Mesh, thickness?: number): void {
        const material = thickness === undefined ? outlineMaterial : createOutlineMaterial(thickness);
        const outline = new THREE.Mesh(mesh.geometry, material);
        outline.renderOrder = -1;
        mesh.add(outline);
    }

    // ---------- 天空穹顶 ----------
    const skyMaterial = new THREE.ShaderMaterial({
        vertexShader: SKY_VERTEX,
        fragmentShader: SKY_FRAGMENT,
        uniforms: {
            uTop: { value: new THREE.Color(PALETTE.skyTop) },
            uMid: { value: new THREE.Color(PALETTE.skyMid) },
            uBottom: { value: new THREE.Color(PALETTE.skyBottom) },
            uSunDir: { value: new THREE.Vector3(0.35, 0.75, 0.45) },
        },
        side: THREE.BackSide,
        depthWrite: false,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(95, 32, 16), skyMaterial);
    scene.add(sky);

    // ---------- 卡通海水 ----------
    const oceanMaterial = new THREE.ShaderMaterial({
        vertexShader: OCEAN_VERTEX,
        fragmentShader: OCEAN_FRAGMENT,
        uniforms: {
            uTime: { value: 0 },
            uPulse: { value: 0 },
            uDeep: { value: new THREE.Color(PALETTE.oceanDeep) },
            uShallow: { value: new THREE.Color(PALETTE.oceanShallow) },
            uFoam: { value: new THREE.Color(PALETTE.oceanFoam) },
        },
    });
    const ocean = new THREE.Mesh(new THREE.CircleGeometry(15.5, 72), oceanMaterial);
    ocean.rotation.x = -Math.PI / 2;
    ocean.position.y = -0.58;
    scene.add(ocean);

    // 沙盘底座：海水圆盘下方一圈厚边，让整块沙盘像摆件一样浮在天空背景里
    const baseMaterial = createToonMaterial(0xe8f7ff, 0xb9d9ec, { rimStrength: 0.1 });
    const baseGeometry = new THREE.CylinderGeometry(15.5, 15.8, 0.6, 64);
    const base = new THREE.Mesh(baseGeometry, baseMaterial);
    base.position.y = -1.0;
    scene.add(base);
    const baseOutline = new THREE.Mesh(baseGeometry, outlineMaterial);
    baseOutline.position.y = -1.0;
    scene.add(baseOutline);

    // ---------- 岛屿（草地台地 + 土崖） ----------
    const grassMaterial = createToonMaterial(PALETTE.grassBase, PALETTE.grassShadow, { rimStrength: 0.08 });
    const cliffMaterial = createToonMaterial(PALETTE.cliffBase, PALETTE.cliffShadow, { rimStrength: 0.1 });
    const islandGeometry = new THREE.CylinderGeometry(11.8, 12.5, 1.2, 36, 1, false);
    const island = new THREE.Mesh(islandGeometry, [cliffMaterial, grassMaterial, cliffMaterial]);
    island.position.y = -0.6;
    scene.add(island);
    const islandOutline = new THREE.Mesh(islandGeometry, outlineMaterial);
    islandOutline.position.y = -0.6;
    scene.add(islandOutline);

    // 草地色块：卡通平涂的浅/深草斑，贴在台地表面
    const patchLightMaterial = createToonMaterial(PALETTE.grassLight, PALETTE.grassBase, { rimStrength: 0.04 });
    const patchDarkMaterial = createToonMaterial(PALETTE.grassDark, PALETTE.grassShadow, { rimStrength: 0.04 });
    const patchGeometry = new THREE.CircleGeometry(1, 28);
    const patches: Array<{ x: number; z: number; r: number; light: boolean }> = [
        { x: -5.5, z: -5.8, r: 2.2, light: true },
        { x: 6.4, z: -2.4, r: 1.6, light: false },
        { x: -7.2, z: 2.6, r: 1.5, light: false },
        { x: 2.2, z: 7.4, r: 2.0, light: true },
        { x: -1.8, z: -7.8, r: 1.4, light: false },
    ];
    for (const patch of patches) {
        const mesh = new THREE.Mesh(patchGeometry, patch.light ? patchLightMaterial : patchDarkMaterial);
        mesh.rotation.x = -Math.PI / 2;
        mesh.scale.set(patch.r, patch.r * 0.75, 1);
        mesh.position.set(patch.x, 0.015, patch.z);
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

    const trunkGeometry = new THREE.CylinderGeometry(0.22, 0.32, 1.2, 8);
    const leafGeometry = new THREE.SphereGeometry(0.9, 12, 10);
    const leafSmallGeometry = new THREE.SphereGeometry(0.62, 10, 8);
    const treePositions: [number, number][] = [
        [-10.2, -3.8],
        [10.3, -3.5],
        [-7.8, 7.4],
        [8.6, 7.0],
        [-2.8, 10.4],
        [4.8, 9.9],
    ];
    for (const [x, z] of treePositions) {
        const tree = new THREE.Group();
        tree.position.set(x, 0, z);
        // 略朝画面中心倾斜，像沙盘里手摆的树
        tree.rotation.y = Math.atan2(-x, -z);

        const trunk = new THREE.Mesh(trunkGeometry, trunkMaterial);
        trunk.position.y = 0.6;
        addOutline(trunk);
        tree.add(trunk);

        const topLeaf = new THREE.Mesh(leafGeometry, leafMaterial);
        topLeaf.position.y = 1.85;
        addOutline(topLeaf);
        tree.add(topLeaf);

        const leftLeaf = new THREE.Mesh(leafSmallGeometry, leafMaterial);
        leftLeaf.position.set(-0.55, 1.55, 0.08);
        addOutline(leftLeaf);
        tree.add(leftLeaf);

        const rightLeaf = new THREE.Mesh(leafSmallGeometry, leafLightMaterial);
        rightLeaf.position.set(0.52, 1.6, -0.08);
        addOutline(rightLeaf);
        tree.add(rightLeaf);

        const crown = new THREE.Mesh(leafSmallGeometry, leafLightMaterial);
        crown.position.set(0, 2.38, 0);
        crown.scale.setScalar(0.82);
        addOutline(crown);
        tree.add(crown);

        const shadow = new THREE.Mesh(new THREE.CircleGeometry(1.05, 18), blobShadowMaterial);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = 0.02;
        tree.add(shadow);
        scene.add(tree);
    }

    const rockGeometry = new THREE.DodecahedronGeometry(0.5, 0);
    const rockPositions: [number, number, number][] = [
        [-9.4, 5.2, 0.55],
        [9.8, 2.4, 0.45],
        [-4.2, -10.0, 0.5],
        [6.4, -8.4, 0.38],
        [0.8, 10.9, 0.42],
    ];
    for (const [x, z, scale] of rockPositions) {
        const rock = new THREE.Mesh(rockGeometry, rockMaterial);
        rock.position.set(x, scale * 0.42, z);
        rock.scale.setScalar(scale * 1.7);
        rock.rotation.set(x * 0.3, z * 0.5, 0.1);
        addOutline(rock);
        scene.add(rock);

        const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.6 * scale * 1.6, 14), blobShadowMaterial);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.set(x, 0.02, z);
        scene.add(shadow);
    }

    // 小草丛：18 个低模锥体（<32，不需要实例化）
    const tuftGeometry = new THREE.ConeGeometry(0.11, 0.34, 5);
    const tuftMaterial = createToonMaterial(PALETTE.leafLight, PALETTE.leafShadow, { rimStrength: 0.05 });
    const tuftPositions: [number, number][] = [
        [-6.8, -2.0], [-5.2, 3.8], [-3.6, 6.6], [-1.0, 4.4], [1.4, 5.2], [3.8, 3.2],
        [5.4, -1.2], [6.2, -5.4], [3.6, -6.8], [0.6, -5.6], [-2.4, -4.8], [-4.6, -6.4],
        [-8.2, 0.2], [8.4, 4.8], [-0.6, 8.4], [7.2, -6.8], [-7.8, -6.6], [2.4, 9.4],
    ];
    for (const [x, z] of tuftPositions) {
        const tuft = new THREE.Mesh(tuftGeometry, tuftMaterial);
        tuft.position.set(x, 0.17, z);
        tuft.rotation.y = x * 0.7 + z * 0.3;
        scene.add(tuft);
    }

    // 小花：6 朵（花茎 + 花头）
    const stemGeometry = new THREE.CylinderGeometry(0.025, 0.03, 0.28, 5);
    const stemMaterial = createToonMaterial(PALETTE.grassDark, PALETTE.grassShadow, { rimStrength: 0.05 });
    const petalGeometry = new THREE.SphereGeometry(0.1, 8, 6);
    const flowerMaterials = [
        createToonMaterial(0xff8fb1, 0xd9648a, { rimStrength: 0.1 }),
        createToonMaterial(0xfff3b0, 0xe0c36a, { rimStrength: 0.1 }),
        createToonMaterial(0xb9a7ff, 0x8a78d6, { rimStrength: 0.1 }),
    ];
    const flowerPositions: [number, number, number][] = [
        [-8.4, 2.2, 0], [-6.2, -5.8, 1], [-1.2, 2.8, 2], [4.6, 6.2, 0],
        [7.8, -3.2, 1], [-3.4, 9.2, 2],
    ];
    for (const [x, z, colorIndex] of flowerPositions) {
        const stem = new THREE.Mesh(stemGeometry, stemMaterial);
        stem.position.set(x, 0.14, z);
        scene.add(stem);
        const petal = new THREE.Mesh(petalGeometry, flowerMaterials[colorIndex]);
        petal.position.set(x, 0.31, z);
        scene.add(petal);
    }

    // ---------- 主角：小狐狸（球体拼装 + 卡通材质 + 描边） ----------
    const fox = new THREE.Group();
    const foxMaterial = createToonMaterial(PALETTE.foxBase, PALETTE.foxShadow, { rimStrength: 0.28, specular: 0.15 });
    const accentMaterial = createToonMaterial(PALETTE.foxAccent, PALETTE.foxAccentShadow, { rimStrength: 0.18 });
    const eyeMaterial = createToonMaterial(PALETTE.eye, PALETTE.eyeShadow, { rimStrength: 0 });

    const bodyGeometry = new THREE.SphereGeometry(0.42, 16, 12);
    const body = new THREE.Mesh(bodyGeometry, foxMaterial);
    body.scale.set(1, 0.92, 0.9);
    body.position.y = 0.46;
    addOutline(body);
    fox.add(body);

    const headGeometry = new THREE.SphereGeometry(0.36, 16, 12);
    const head = new THREE.Mesh(headGeometry, foxMaterial);
    head.position.set(0, 0.98, 0.06);
    addOutline(head);
    fox.add(head);

    const snoutGeometry = new THREE.SphereGeometry(0.17, 12, 8);
    const snout = new THREE.Mesh(snoutGeometry, accentMaterial);
    snout.scale.set(1, 0.8, 1.15);
    snout.position.set(0, 0.9, 0.36);
    addOutline(snout);
    fox.add(snout);

    const earGeometry = new THREE.ConeGeometry(0.15, 0.34, 6);
    for (const side of [-1, 1]) {
        const ear = new THREE.Mesh(earGeometry, foxMaterial);
        ear.position.set(side * 0.21, 1.3, 0.02);
        ear.rotation.z = side * -0.18;
        addOutline(ear);
        fox.add(ear);
    }

    const eyeGeometry = new THREE.SphereGeometry(0.055, 8, 6);
    for (const side of [-1, 1]) {
        const eye = new THREE.Mesh(eyeGeometry, eyeMaterial);
        eye.position.set(side * 0.14, 1.03, 0.37);
        fox.add(eye);
    }

    const tailGeometry = new THREE.SphereGeometry(0.24, 12, 10);
    const tail = new THREE.Mesh(tailGeometry, foxMaterial);
    tail.scale.set(0.8, 0.85, 1.9);
    tail.position.set(0, 0.66, -0.56);
    tail.rotation.x = -0.35;
    addOutline(tail);
    fox.add(tail);

    const tailTip = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 8), accentMaterial);
    tailTip.position.set(0, 0.82, -0.96);
    addOutline(tailTip);
    fox.add(tailTip);

    scene.add(fox);

    // 角色脚下的投影贴片（跟随位置，不随朝向旋转）
    const playerShadow = new THREE.Mesh(new THREE.CircleGeometry(0.52, 18), blobShadowMaterial);
    playerShadow.rotation.x = -Math.PI / 2;
    playerShadow.position.y = 0.025;
    scene.add(playerShadow);

    // ---------- 目标：五角星 ----------
    const starGeometry = createStarGeometry(0.62, 0.28, 0.16);
    const starMaterial = createToonMaterial(PALETTE.starBase, PALETTE.starShadow, {
        specular: 0.5,
        rimStrength: 0.35,
    });
    const star = new THREE.Mesh(starGeometry, starMaterial);
    addOutline(star, 0.05);
    scene.add(star);

    const pickupShadow = new THREE.Mesh(new THREE.CircleGeometry(0.4, 16), blobShadowMaterial);
    pickupShadow.rotation.x = -Math.PI / 2;
    pickupShadow.position.y = 0.03;
    scene.add(pickupShadow);

    // ---------- 火花池：固定容量 InstancedMesh ----------
    const sparkMaterial = new THREE.MeshBasicMaterial({ color: PALETTE.spark });
    const sparkGeometry = new THREE.OctahedronGeometry(SPARK_SIZE, 0);
    const sparkMesh = new THREE.InstancedMesh(sparkGeometry, sparkMaterial, MAX_SPARKS);
    sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    sparkMesh.count = 0;
    sparkMesh.frustumCulled = false;
    scene.add(sparkMesh);

    // ---------- 拾取复用对象 ----------
    const raycaster = new THREE.Raycaster();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const ndc = new THREE.Vector2();
    const groundHit = new THREE.Vector3();
    const scratch = new THREE.Object3D();

    let viewWidth = 1;
    let viewHeight = 1;
    let visualClock = 0;

    function resize(width: number, height: number): void {
        viewWidth = Math.max(width, 1);
        viewHeight = Math.max(height, 1);
        renderer.setSize(viewWidth, viewHeight, false);
        camera.aspect = viewWidth / viewHeight;
        camera.updateProjectionMatrix();
    }

    function render(vm: ViewModel, dt: number): void {
        visualClock += dt;
        applyCamera(camera, vm);

        oceanMaterial.uniforms.uTime.value = vm.time;
        oceanMaterial.uniforms.uPulse.value = vm.pulse;

        // 小狐狸：位置 / 朝向由内核+表现层给定，待机时轻微上下呼吸
        const hop = Math.abs(Math.sin(vm.time * 3.4)) * 0.045;
        fox.position.set(vm.player.x, hop, vm.player.z);
        fox.rotation.y = vm.player.heading;
        fox.scale.setScalar(1.15);
        playerShadow.position.set(vm.player.x, 0.025, vm.player.z);

        // 星星：水平悬停旋转 + 拾取脉冲放大
        const starScale = 1.12 + vm.pulse * 0.35 + Math.sin(vm.time * 4.0) * 0.04;
        star.position.set(vm.pickup.x, vm.pickup.y, vm.pickup.z);
        star.rotation.y = vm.pickup.spin * 1.4;
        star.rotation.x = Math.sin(vm.time * 1.8) * 0.25;
        star.scale.setScalar(starScale);
        pickupShadow.position.set(vm.pickup.x, 0.03, vm.pickup.z);
        pickupShadow.scale.setScalar(0.9 + vm.pulse * 0.4);

        updateSparks(vm, scratch);

        renderer.render(scene, camera);
    }

    function updateSparks(vm: ViewModel, dummy: THREE.Object3D): void {
        const count = Math.min(vm.sparks.length, MAX_SPARKS);
        for (let i = 0; i < count; i += 1) {
            const spark = vm.sparks[i];
            const fade = Math.max(spark.life / SPARK_LIFE, 0);
            dummy.position.set(spark.x, spark.y, spark.z);
            dummy.rotation.set(visualClock * 2 + i, visualClock * 1.5, 0);
            dummy.scale.setScalar(0.35 + fade * 0.9);
            dummy.updateMatrix();
            sparkMesh.setMatrixAt(i, dummy.matrix);
        }
        sparkMesh.count = count;
        sparkMesh.instanceMatrix.needsUpdate = true;
    }

    function pickGround(clientX: number, clientY: number): { x: number; z: number } | null {
        const rect = canvas.getBoundingClientRect();
        ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
        raycaster.setFromCamera(ndc, camera);
        const hit = raycaster.ray.intersectPlane(groundPlane, groundHit);
        return hit ? { x: groundHit.x, z: groundHit.z } : null;
    }

    function dispose(): void {
        islandGeometry.dispose();
        islandOutline.geometry.dispose();
        starGeometry.dispose();
        sparkGeometry.dispose();
        renderer.dispose();
    }

    return { resize, render, pickGround, dispose };
}

/** 生成五角星挤出几何体（平躺在 XZ 平面，厚度沿 Y）。 */
function createStarGeometry(outer: number, inner: number, depth: number): THREE.ExtrudeGeometry {
    const shape = new THREE.Shape();
    for (let i = 0; i < 10; i += 1) {
        const radius = i % 2 === 0 ? outer : inner;
        const angle = -Math.PI / 2 + (i * Math.PI) / 5;
        const x = Math.cos(angle) * radius;
        const y = Math.sin(angle) * radius;
        if (i === 0) shape.moveTo(x, y);
        else shape.lineTo(x, y);
    }
    shape.closePath();

    const geometry = new THREE.ExtrudeGeometry(shape, {
        depth,
        bevelEnabled: true,
        bevelThickness: 0.04,
        bevelSize: 0.04,
        bevelSegments: 1,
        curveSegments: 1,
    });
    geometry.center();
    geometry.rotateX(-Math.PI / 2);
    return geometry;
}

/** 把 present 算好的相机姿态搬到 three 的相机上（这里不重算角度）。 */
function applyCamera(camera: THREE.PerspectiveCamera, vm: ViewModel): void {
    camera.position.set(vm.camera.position.x, vm.camera.position.y, vm.camera.position.z);
    camera.lookAt(vm.camera.target.x, vm.camera.target.y, vm.camera.target.z);
}
