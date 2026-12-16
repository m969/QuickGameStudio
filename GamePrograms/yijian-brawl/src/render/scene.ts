/**
 * render · 3D 场景（浮空剑冢秘境 · 卡通 Shader 美术 + 扇形蓄势指示器 / 剑气）
 *
 * 定位：五层架构里唯一 import three、唯一写 GLSL 的地方（TEMPLATE-SPEC §3）。
 *       参考《卡通沙盘》的卡通渲染，把擂台改造成「浮空剑冢秘境」：
 *       紫青洞天穹顶 + 云海 + 浮空古剑台（半径放大 3 倍到 31.5）+ 断剑 / 剑碑 / 残柱 / 浮空碎石 / 灵晶；
 *       蓄势攻击指示器与一剑斩剑气共用地面扇形 Shader。
 *
 * 输入：
 *   createScene(canvas)               创建渲染器、秘境场景、角色 / 剑匣 / 掉落物 / 特效池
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

/** 紫青洞天穹顶片元：三段渐变 + 缓慢漂移的灵气极光带。 */
const SKY_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uTime;
uniform vec3 uTop;
uniform vec3 uMid;
uniform vec3 uBottom;
varying vec3 vDir;
void main() {
    float t = clamp((vDir.y + 0.95) / 0.60, 0.0, 1.0);
    vec3 color = mix(uBottom, uMid, smoothstep(0.05, 0.55, t));
    color = mix(color, uTop, smoothstep(0.55, 0.95, t));

    // 灵气极光带：两条缓慢摆动的竖向光带
    float band1 = exp(-pow((vDir.x * 3.0 + sin(vDir.z * 2.0 + uTime * 0.18) * 0.8), 2.0) * 8.0);
    float band2 = exp(-pow((vDir.z * 4.0 + sin(vDir.x * 2.5 - uTime * 0.14) * 0.7), 2.0) * 10.0);
    color += vec3(0.35, 0.95, 0.85) * band1 * 0.20 * (1.0 - smoothstep(0.42, 0.82, t));
    color += vec3(0.65, 0.45, 1.0) * band2 * 0.16 * (1.0 - smoothstep(0.42, 0.82, t));

    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 地面通用顶点：传世界坐标（云海与古剑台共用）。 */
const WORLD_VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
}
`;

/** 云海片元：紫蓝云影与亮白云面的大尺度流动层次 + 浮空台边缘云浪。 */
const CLOUD_FRAGMENT = /* glsl */ `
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

    float w1 = sin(r * 0.22 - uTime * 0.55 + sin(angle * 3.0 + uTime * 0.25) * 1.4);
    float w2 = sin(r * 0.48 - uTime * 0.85 + sin(angle * 5.0 - uTime * 0.20) * 0.9);
    float band = smoothstep(-0.15, 0.30, w1) * 0.55 + smoothstep(0.15, 0.60, w2) * 0.45;
    vec3 color = mix(uDeep, uShallow, clamp(band, 0.0, 1.0));

    float crest = smoothstep(0.62, 0.86, w2) * 0.38;
    color = mix(color, uFoam, crest);

    // 浮空剑冢边缘的云浪环
    float waveFront = 37.5 + sin(angle * 10.0 + uTime * 0.8) * 1.2;
    float foam = smoothstep(2.2, 0.0, abs(r - waveFront));
    color = mix(color, uFoam, foam * 0.55);

    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 古剑台地面片元：大块石板 + 石缝 + 古剑阵环 + 中央巨剑印。 */
const ARENA_FLOOR_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uRadius;
uniform float uTime;
uniform vec3 uStoneA;
uniform vec3 uStoneB;
uniform vec3 uLine;
uniform vec3 uRune;
uniform vec3 uRuneAlt;
varying vec3 vWorld;

float hash21(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main() {
    vec2 p = vWorld.xz;
    float r = length(p) / uRadius;
    float ang = atan(p.y, p.x);
    float phi = (ang + 3.14159265) / 6.2831853;

    // 大块石板：环向 8 圈 × 16 分扇，微弱色差
    float ringIdx = floor(r * 8.0);
    float segIdx = floor(phi * 16.0 + ringIdx * 0.5);
    float slabHash = hash21(vec2(ringIdx, segIdx));
    vec3 col = mix(uStoneA, uStoneB, slabHash * 0.6);

    // 石板缝：环向 + 径向
    float ringGroove = smoothstep(0.018, 0.0, abs(fract(r * 8.0 + 0.5) - 0.5));
    float radialCoord = fract(phi * 16.0 + ringIdx * 0.5);
    float radialGroove = smoothstep(0.035, 0.0, min(radialCoord, 1.0 - radialCoord));
    col = mix(col, uLine, clamp(ringGroove * 0.5 + radialGroove * 0.32, 0.0, 0.65));

    // 外围古剑阵环（虚线随时间缓慢流转）
    float ringA = smoothstep(0.010, 0.0, abs(r - 0.36));
    float ringB = smoothstep(0.008, 0.0, abs(r - 0.68));
    float ringC = smoothstep(0.008, 0.0, abs(r - 0.93));
    float dash = step(0.35, fract(phi * 36.0 + uTime * 0.02));
    float rune = ringA * (0.4 + dash * 0.6) + ringB * 0.7 + ringC * (0.4 + (1.0 - dash) * 0.6);
    col = mix(col, uRune, clamp(rune * 0.38, 0.0, 0.5));

    // 中央古剑印：沿 +Z 指向前方的巨大剑纹（剑身 / 护手 / 剑柄 / 剑首）
    vec2 q = p / uRadius;
    float bladeWidth = 0.055 * clamp((0.56 - q.y) / 0.9, 0.0, 1.0);
    float inBlade = step(abs(q.x), bladeWidth) * step(-0.36, q.y) * step(q.y, 0.56);
    float bladeEdge = smoothstep(0.012, 0.0, abs(abs(q.x) - bladeWidth)) * step(-0.36, q.y) * step(q.y, 0.56);
    float inGuard = step(abs(q.x), 0.27) * step(abs(q.y + 0.40), 0.045);
    float inHilt = step(abs(q.x), 0.032) * step(-0.60, q.y) * step(q.y, -0.40);
    float pommel = step(length(q - vec2(0.0, -0.63)), 0.055);
    float sealFill = max(max(inBlade * 0.35, inGuard), max(inHilt, pommel));
    float sealEdge = max(bladeEdge, max(inGuard, max(inHilt, pommel)));
    col = mix(col, uRuneAlt, clamp(sealFill * 0.12, 0.0, 0.3));
    col = mix(col, uRune, clamp(sealEdge * 0.28, 0.0, 0.4));

    // 台面边缘压暗
    col *= mix(1.0, 0.78, smoothstep(0.88, 1.0, r));
    col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(col, 1.0);
}
`;

/**
 * 扇形地面 Shader（蓄势指示器 + 一剑斩剑气共用）：
 * 平面 UV 映射到 [-1,1] 局部坐标，正前方为 +Y；超出半径或半角的片元丢弃。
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

/** 扇形 / 剑气 Shader 材质。 */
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

/** 玩家可视化：人形剑修组 + 独立材质。 */
interface PlayerVisual {
    group: THREE.Group;
    robeMaterial: THREE.ShaderMaterial;
    swordMaterial: THREE.ShaderMaterial;
    shieldRing: THREE.Mesh;
    shieldMaterial: THREE.MeshBasicMaterial;
}

/** 创建渲染器与浮空剑冢秘境场景。 */
export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer.toneMapping = THREE.NoToneMapping;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(PALETTE.skyMid);

    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 320);
    const outlineMaterial = createOutlineMaterial(0.045);

    /** 给网格挂反壳描边子节点（共用几何，不新建几何）。 */
    function addOutline(mesh: THREE.Mesh, thickness?: number): void {
        const material = thickness === undefined ? outlineMaterial : createOutlineMaterial(thickness);
        const outline = new THREE.Mesh(mesh.geometry, material);
        outline.renderOrder = -1;
        mesh.add(outline);
    }

    // ---------- 洞天穹顶 ----------
    const skyMaterial = new THREE.ShaderMaterial({
        vertexShader: SKY_VERTEX,
        fragmentShader: SKY_FRAGMENT,
        uniforms: {
            uTime: { value: 0 },
            uTop: { value: new THREE.Color(PALETTE.skyTop) },
            uMid: { value: new THREE.Color(PALETTE.skyMid) },
            uBottom: { value: new THREE.Color(PALETTE.skyBottom) },
        },
        side: THREE.BackSide,
        depthWrite: false,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(160, 32, 16), skyMaterial);
    scene.add(sky);

    // ---------- 云海 ----------
    const cloudMaterial = new THREE.ShaderMaterial({
        vertexShader: WORLD_VERTEX,
        fragmentShader: CLOUD_FRAGMENT,
        uniforms: {
            uTime: { value: 0 },
            uDeep: { value: new THREE.Color(PALETTE.cloudDeep) },
            uShallow: { value: new THREE.Color(PALETTE.cloudShallow) },
            uFoam: { value: new THREE.Color(PALETTE.cloudFoam) },
        },
    });
    const cloudSea = new THREE.Mesh(new THREE.CircleGeometry(75, 96), cloudMaterial);
    cloudSea.rotation.x = -Math.PI / 2;
    cloudSea.position.y = -4.8;
    scene.add(cloudSea);

    // ---------- 浮空剑冢台地 + 浮空岩底 ----------
    const mossMaterial = createToonMaterial(PALETTE.mossBase, PALETTE.mossShadow, { rimStrength: 0.08 });
    const cliffMaterial = createToonMaterial(PALETTE.cliffBase, PALETTE.cliffShadow, { rimStrength: 0.12 });
    const islandGeometry = new THREE.CylinderGeometry(34.8, 36.5, 1.8, 64, 1, false);
    const island = new THREE.Mesh(islandGeometry, [cliffMaterial, mossMaterial, cliffMaterial]);
    island.position.y = -0.9;
    scene.add(island);
    const islandOutline = new THREE.Mesh(islandGeometry, outlineMaterial);
    islandOutline.position.y = -0.9;
    scene.add(islandOutline);

    const underRockGeometry = new THREE.CylinderGeometry(36.1, 9, 11, 32);
    const underRock = new THREE.Mesh(underRockGeometry, cliffMaterial);
    underRock.position.y = -7.4;
    scene.add(underRock);
    const underRockOutline = new THREE.Mesh(underRockGeometry, outlineMaterial);
    underRockOutline.position.y = -7.4;
    scene.add(underRockOutline);

    // ---------- 古剑台地面（半径 31.5，程序化石板 / 阵环 / 巨剑印）----------
    const arenaFloorMaterial = new THREE.ShaderMaterial({
        vertexShader: WORLD_VERTEX,
        fragmentShader: ARENA_FLOOR_FRAGMENT,
        uniforms: {
            uRadius: { value: ARENA_RADIUS },
            uTime: { value: 0 },
            uStoneA: { value: new THREE.Color(PALETTE.arenaStoneA) },
            uStoneB: { value: new THREE.Color(PALETTE.arenaStoneB) },
            uLine: { value: new THREE.Color(PALETTE.arenaLine) },
            uRune: { value: new THREE.Color(PALETTE.arenaRune) },
            uRuneAlt: { value: new THREE.Color(PALETTE.arenaRuneAlt) },
        },
    });
    const arenaFloor = new THREE.Mesh(new THREE.CircleGeometry(ARENA_RADIUS, 96), arenaFloorMaterial);
    arenaFloor.rotation.x = -Math.PI / 2;
    arenaFloor.position.y = 0.012;
    scene.add(arenaFloor);

    // 台沿金边：强调可玩边界
    const arenaRimMaterial = createToonMaterial(0xfff1d6, PALETTE.bronzeBase, { rimStrength: 0.1 });
    const arenaRim = new THREE.Mesh(
        new THREE.RingGeometry(ARENA_RADIUS - 0.12, ARENA_RADIUS + 0.55, 96),
        arenaRimMaterial
    );
    arenaRim.rotation.x = -Math.PI / 2;
    arenaRim.position.y = 0.02;
    scene.add(arenaRim);

    // 台外苔石色斑
    const mossLightMaterial = createToonMaterial(0x74b391, PALETTE.mossBase, { rimStrength: 0.04 });
    const mossDarkMaterial = createToonMaterial(0x4c7f66, PALETTE.mossShadow, { rimStrength: 0.04 });
    const patchGeometry = new THREE.CircleGeometry(1, 24);
    const patches: Array<{ x: number; z: number; r: number; light: boolean }> = [
        { x: -27.5, z: -19.6, r: 2.6, light: true },
        { x: 28.5, z: -18.5, r: 2.2, light: false },
        { x: -26.0, z: 20.5, r: 2.4, light: false },
        { x: 26.5, z: 21.0, r: 2.8, light: true },
        { x: 1.0, z: 32.4, r: 2.0, light: false },
    ];
    for (const patch of patches) {
        const mesh = new THREE.Mesh(patchGeometry, patch.light ? mossLightMaterial : mossDarkMaterial);
        mesh.rotation.x = -Math.PI / 2;
        mesh.scale.set(patch.r, patch.r * 0.7, 1);
        mesh.position.set(patch.x, 0.014, patch.z);
        scene.add(mesh);
    }

    // ---------- 断剑 / 剑碑 / 残柱 / 浮空碎石 / 灵晶 ----------
    const blobShadowMaterial = new THREE.MeshBasicMaterial({
        color: PALETTE.blobShadow,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
    });

    // 巨剑残骸材质与几何（共享）
    const steelMaterial = createToonMaterial(PALETTE.steelBase, PALETTE.steelShadow, {
        specular: 0.45,
        rimStrength: 0.26,
    });
    const bronzeBladeMaterial = createToonMaterial(PALETTE.bronzeBase, PALETTE.bronzeShadow, {
        specular: 0.4,
        rimStrength: 0.24,
    });
    const jadeBladeMaterial = createToonMaterial(PALETTE.bladeJadeBase, PALETTE.bladeJadeShadow, {
        specular: 0.35,
        rimStrength: 0.28,
    });
    const goldTrimMaterial = createToonMaterial(PALETTE.chestGoldBase, PALETTE.chestGoldShadow, {
        specular: 0.5,
        rimStrength: 0.22,
    });
    const swordBladeGeometry = new THREE.BoxGeometry(0.52, 3.4, 0.16);
    const swordFullerGeometry = new THREE.BoxGeometry(0.12, 2.5, 0.18);
    const swordGuardGeometry = new THREE.BoxGeometry(1.35, 0.24, 0.3);
    const swordHiltGeometry = new THREE.CylinderGeometry(0.11, 0.13, 0.85, 6);
    const swordPommelGeometry = new THREE.SphereGeometry(0.2, 8, 6);
    const swordMaterials = [steelMaterial, bronzeBladeMaterial, jadeBladeMaterial];
    /** 剑身血槽 / 剑柄共用的深色金属材质。 */
    const steleDarkMaterial = createToonMaterial(PALETTE.steleBase, PALETTE.steleShadow, { rimStrength: 0.15 });
    const swordAngles = [12, 58, 104, 150, 196, 242, 288, 334];
    for (let i = 0; i < swordAngles.length; i += 1) {
        const angle = (swordAngles[i] * Math.PI) / 180;
        const radius = 34.0 + (i % 2) * 0.5;
        const material = swordMaterials[i % swordMaterials.length];
        const group = new THREE.Group();
        group.position.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
        group.rotation.y = -angle + (i % 3) * 0.3;
        group.rotation.z = (i % 2 === 0 ? 1 : -1) * (0.12 + (i % 3) * 0.05);
        const scale = 0.78 + (i % 4) * 0.11;
        group.scale.setScalar(scale);

        const blade = new THREE.Mesh(swordBladeGeometry, material);
        blade.position.y = 1.85;
        addOutline(blade);
        group.add(blade);

        const fuller = new THREE.Mesh(swordFullerGeometry, steleDarkMaterial);
        fuller.position.y = 2.1;
        group.add(fuller);

        const guard = new THREE.Mesh(swordGuardGeometry, goldTrimMaterial);
        guard.position.y = 3.62;
        addOutline(guard);
        group.add(guard);

        const hilt = new THREE.Mesh(swordHiltGeometry, steleDarkMaterial);
        hilt.position.y = 4.16;
        addOutline(hilt);
        group.add(hilt);

        const pommel = new THREE.Mesh(swordPommelGeometry, goldTrimMaterial);
        pommel.position.y = 4.62;
        addOutline(pommel);
        group.add(pommel);

        const shadow = new THREE.Mesh(new THREE.CircleGeometry(1.3, 16), blobShadowMaterial);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = 0.02;
        group.add(shadow);
        scene.add(group);
    }

    // 剑碑：6 座石碑 + 正面发光符文条，朝向台心
    const steleSlabGeometry = new THREE.BoxGeometry(1.3, 2.8, 0.36);
    const steleCapGeometry = new THREE.BoxGeometry(1.55, 0.24, 0.5);
    const runeStripGeometry = new THREE.BoxGeometry(0.24, 1.8, 0.06);
    const steleMat = createToonMaterial(PALETTE.steleBase, PALETTE.steleShadow, { rimStrength: 0.14 });
    const steleRuneMat = createToonMaterial(PALETTE.crystalCyanBase, PALETTE.crystalCyanShadow, {
        rimStrength: 0.35,
        specular: 0.3,
    });
    for (let i = 0; i < 6; i += 1) {
        const angle = (i * 60 + 35) * (Math.PI / 180);
        const radius = 34.6;
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        const group = new THREE.Group();
        group.position.set(x, 0, z);
        group.rotation.y = Math.atan2(-x, -z);
        group.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.03;

        const slab = new THREE.Mesh(steleSlabGeometry, steleMat);
        slab.position.y = 1.45;
        addOutline(slab);
        group.add(slab);

        const cap = new THREE.Mesh(steleCapGeometry, steleMat);
        cap.position.y = 2.95;
        addOutline(cap);
        group.add(cap);

        const rune = new THREE.Mesh(runeStripGeometry, i % 2 === 0 ? steleRuneMat : goldTrimMaterial);
        rune.position.set(0, 1.5, 0.2);
        group.add(rune);

        scene.add(group);
    }

    // 残柱：5 根高低不一的断柱
    const pillarGeometry = new THREE.CylinderGeometry(0.55, 0.7, 1, 8);
    const pillarCapGeometry = new THREE.BoxGeometry(1.4, 0.28, 1.4);
    const pillarMat = createToonMaterial(PALETTE.pillarBase, PALETTE.pillarShadow, { rimStrength: 0.14 });
    const pillarHeights = [2.9, 1.9, 3.4, 1.5, 2.5];
    for (let i = 0; i < 5; i += 1) {
        const angle = (i * 72 + 55) * (Math.PI / 180);
        const radius = 33.6;
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        const height = pillarHeights[i];
        const group = new THREE.Group();
        group.position.set(x, 0, z);
        group.rotation.y = Math.atan2(-x, -z);
        group.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.06;

        const column = new THREE.Mesh(pillarGeometry, pillarMat);
        column.scale.set(1, height, 1);
        column.position.y = height / 2;
        addOutline(column);
        group.add(column);

        if (i % 2 === 0) {
            const cap = new THREE.Mesh(pillarCapGeometry, pillarMat);
            cap.position.y = height + 0.08;
            addOutline(cap);
            group.add(cap);
        }

        scene.add(group);
    }

    // 悬浮碎石：轻微上下漂浮
    interface FloatingDebris {
        mesh: THREE.Mesh;
        baseY: number;
        phase: number;
    }
    const floatingDebris: FloatingDebris[] = [];
    const debrisGeometry = new THREE.IcosahedronGeometry(0.55, 0);
    const debrisMaterial = createToonMaterial(PALETTE.cliffBase, PALETTE.cliffShadow, { rimStrength: 0.16 });
    for (let i = 0; i < 10; i += 1) {
        const angle = (i * 36 + 20) * (Math.PI / 180);
        const radius = 32.6 + (i % 3) * 1.1;
        const baseY = 1.8 + (i % 4) * 0.65;
        const mesh = new THREE.Mesh(debrisGeometry, debrisMaterial);
        mesh.position.set(Math.cos(angle) * radius, baseY, Math.sin(angle) * radius);
        mesh.scale.setScalar(0.65 + (i % 3) * 0.3);
        mesh.rotation.set(i * 0.7, i * 1.1, i * 0.3);
        addOutline(mesh);
        scene.add(mesh);
        floatingDebris.push({ mesh, baseY, phase: i * 0.9 });
    }

    // 灵晶：12 枚青色 / 紫色发光晶石点缀台沿
    const crystalGeometry = new THREE.OctahedronGeometry(0.45, 0);
    const crystalCyanMat = createToonMaterial(PALETTE.crystalCyanBase, PALETTE.crystalCyanShadow, {
        specular: 0.4,
        rimStrength: 0.4,
    });
    const crystalVioletMat = createToonMaterial(PALETTE.crystalVioletBase, PALETTE.crystalVioletShadow, {
        specular: 0.35,
        rimStrength: 0.38,
    });
    for (let i = 0; i < 12; i += 1) {
        const angle = (i * 30 + 15) * (Math.PI / 180);
        const radius = 33.1 + (i % 3) * 0.45;
        const mesh = new THREE.Mesh(crystalGeometry, i % 2 === 0 ? crystalCyanMat : crystalVioletMat);
        mesh.position.set(Math.cos(angle) * radius, 0.5, Math.sin(angle) * radius);
        mesh.scale.setScalar(0.7 + (i % 2) * 0.32);
        mesh.rotation.y = angle + i;
        addOutline(mesh);
        scene.add(mesh);
    }

    // ---------- 古剑匣（原宝箱）----------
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
                visual.group.traverse((child) => {
                    if (
                        child instanceof THREE.Mesh &&
                        child.material instanceof THREE.ShaderMaterial &&
                        child.material.uniforms.uBase
                    ) {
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
        skyMaterial.uniforms.uTime.value = vm.time;
        cloudMaterial.uniforms.uTime.value = vm.time;
        arenaFloorMaterial.uniforms.uTime.value = vm.time;

        for (const debris of floatingDebris) {
            debris.mesh.position.y = debris.baseY + Math.sin(vm.time * 1.2 + debris.phase) * 0.25;
            debris.mesh.rotation.y = vm.time * 0.15 + debris.phase;
        }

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
        underRockGeometry.dispose();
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
