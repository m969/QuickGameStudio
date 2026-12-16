/**
 * render · 3D 场景（巨型浮空剑冢秘境 · 卡通 Shader 美术 + 蓄势指示器 / 剑气）
 *
 * 定位：五层架构里唯一 import three、唯一写 GLSL 的地方（TEMPLATE-SPEC §3）。
 *       古剑台半径 94.5（原 10.5 放大 9 倍），场景内补充：
 *         · 建筑：藏剑阁（楼阁）、镇剑塔（多檐塔）、祭坛丹炉、山门牌坊（四向主路）
 *         · 地形：中央巨剑印 / 石板 / 十字主路 / 苔石草地斑 / 四口灵泉池 / 浮空岩底与云海
 *         · 障碍物：建筑（圆碰撞）、牌坊立柱、16 块岩石、8 根残柱、12 处断剑堆、4 口灵泉池（均由 kernel OBSTACLES 驱动）
 *         · 场景物件：14 棵古树、16 盏石灯、24 枚灵晶、16 块悬浮碎石、28 丛草、20 朵花、断剑 / 剑碑 / 残柱
 *       蓄势攻击指示器与一剑斩剑气共用地面扇形 Shader。
 *
 * 副作用：持有 WebGL 上下文与 GPU 资源；dispose() 释放。
 */
import * as THREE from "three";
import { ARENA_RADIUS, BUILDINGS, GATES, OBSTACLES, WALLS } from "../kernel/index.ts";
import type { ObstacleDef } from "../kernel/index.ts";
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

/** 紫青洞天穹顶片元：三段渐变 + 灵气极光带。 */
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

    float band1 = exp(-pow((vDir.x * 3.0 + sin(vDir.z * 2.0 + uTime * 0.18) * 0.8), 2.0) * 8.0);
    float band2 = exp(-pow((vDir.z * 4.0 + sin(vDir.x * 2.5 - uTime * 0.14) * 0.7), 2.0) * 10.0);
    color += vec3(0.35, 0.95, 0.85) * band1 * 0.20 * (1.0 - smoothstep(0.42, 0.82, t));
    color += vec3(0.65, 0.45, 1.0) * band2 * 0.16 * (1.0 - smoothstep(0.42, 0.82, t));

    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 地面通用顶点：传世界坐标。 */
const WORLD_VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
}
`;

/** 云海片元：大尺度紫蓝云影 / 亮白云面 + 浮空台边缘云浪环。 */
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

    float w1 = sin(r * 0.075 - uTime * 0.24 + sin(angle * 3.0 + uTime * 0.14) * 1.4);
    float w2 = sin(r * 0.165 - uTime * 0.38 + sin(angle * 5.0 - uTime * 0.10) * 0.9);
    float band = smoothstep(-0.15, 0.30, w1) * 0.55 + smoothstep(0.15, 0.60, w2) * 0.45;
    vec3 color = mix(uDeep, uShallow, clamp(band, 0.0, 1.0));

    float crest = smoothstep(0.62, 0.86, w2) * 0.35;
    color = mix(color, uFoam, crest);

    float waveFront = 106.5 + sin(angle * 8.0 + uTime * 0.5) * 2.0;
    float foam = smoothstep(4.2, 0.0, abs(r - waveFront));
    color = mix(color, uFoam, foam * 0.55);

    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 古剑台地面片元：大块石板 + 石缝 + 十字主路 + 古剑阵环 + 中央巨剑印。 */
const ARENA_FLOOR_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uRadius;
uniform float uTime;
uniform vec3 uStoneA;
uniform vec3 uStoneB;
uniform vec3 uLine;
uniform vec3 uRune;
uniform vec3 uRuneAlt;
uniform vec3 uPath;
varying vec3 vWorld;

float hash21(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main() {
    vec2 p = vWorld.xz;
    float r = length(p) / uRadius;
    float ang = atan(p.y, p.x);
    float phi = (ang + 3.14159265) / 6.2831853;

    // 大块石板：28 圈 × 48 分扇，微弱色差
    float ringIdx = floor(r * 28.0);
    float segIdx = floor(phi * 48.0 + ringIdx * 0.5);
    float slabHash = hash21(vec2(ringIdx, segIdx));
    vec3 col = mix(uStoneA, uStoneB, slabHash * 0.55);

    // 石板缝
    float ringGroove = smoothstep(0.016, 0.0, abs(fract(r * 28.0 + 0.5) - 0.5));
    float radialCoord = fract(phi * 48.0 + ringIdx * 0.5);
    float radialGroove = smoothstep(0.012, 0.0, min(radialCoord, 1.0 - radialCoord));
    col = mix(col, uLine, clamp(ringGroove * 0.42 + radialGroove * 0.28, 0.0, 0.55));

    // 十字主路（正东西南北四条通道，浅金沙石）
    vec2 q = p / uRadius;
    float pathX = 1.0 - smoothstep(0.020, 0.028, abs(q.x));
    float pathY = 1.0 - smoothstep(0.020, 0.028, abs(q.y));
    float path = max(pathX, pathY) * smoothstep(0.10, 0.15, r) * (1.0 - smoothstep(0.975, 0.995, r));
    col = mix(col, uPath, path * 0.55);
    float pathEdge = max(
        smoothstep(0.006, 0.0, abs(abs(q.x) - 0.025)),
        smoothstep(0.006, 0.0, abs(abs(q.y) - 0.025))
    ) * smoothstep(0.10, 0.15, r) * (1.0 - smoothstep(0.975, 0.995, r));
    col = mix(col, uRune, pathEdge * 0.28);

    // 古剑阵环（四道，虚线随时间流转）
    float ringA = smoothstep(0.0052, 0.0, abs(r - 0.22));
    float ringB = smoothstep(0.0042, 0.0, abs(r - 0.45));
    float ringC = smoothstep(0.0038, 0.0, abs(r - 0.68));
    float ringD = smoothstep(0.0035, 0.0, abs(r - 0.92));
    float dash = step(0.35, fract(phi * 72.0 + uTime * 0.01));
    float rune = ringA * (0.4 + dash * 0.6) + ringB * 0.7 + ringC * (0.4 + (1.0 - dash) * 0.6) + ringD * 0.7;
    col = mix(col, uRune, clamp(rune * 0.34, 0.0, 0.46));

    // 中央古剑印：沿 +Z 指向前方的巨大剑纹
    float bladeWidth = 0.042 * clamp((0.52 - q.y) / 0.78, 0.0, 1.0);
    float inBlade = step(abs(q.x), bladeWidth) * step(-0.26, q.y) * step(q.y, 0.52);
    float bladeEdge = smoothstep(0.008, 0.0, abs(abs(q.x) - bladeWidth)) * step(-0.26, q.y) * step(q.y, 0.52);
    float inGuard = step(abs(q.x), 0.21) * step(abs(q.y + 0.29), 0.032);
    float inHilt = step(abs(q.x), 0.024) * step(-0.45, q.y) * step(q.y, -0.29);
    float pommel = step(length(q - vec2(0.0, -0.47)), 0.042);
    float sealFill = max(max(inBlade * 0.35, inGuard), max(inHilt, pommel));
    float sealEdge = max(bladeEdge, max(inGuard, max(inHilt, pommel)));
    col = mix(col, uRuneAlt, clamp(sealFill * 0.12, 0.0, 0.28));
    col = mix(col, uRune, clamp(sealEdge * 0.30, 0.0, 0.38));

    // 台面边缘压暗
    col *= mix(1.0, 0.78, smoothstep(0.88, 1.0, r));
    col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(col, 1.0);
}
`;

/** 灵泉池片元：青色水波 + 同心涟漪 + 池边白沫。 */
const POND_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uTime;
uniform float uRadius;
uniform vec2 uCenter;
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uFoam;
varying vec3 vWorld;
void main() {
    vec2 local = vWorld.xz - uCenter;
    float r = length(local) / uRadius;
    float ang = atan(local.y, local.x);
    float ripple = sin(r * 22.0 - uTime * 2.4 + sin(ang * 5.0) * 0.6);
    float band = smoothstep(0.2, 0.6, ripple) * 0.45 + smoothstep(0.5, 0.9, r) * 0.25;
    vec3 color = mix(uDeep, uShallow, clamp(0.35 + band, 0.0, 1.0));
    float foam = smoothstep(0.86, 0.98, r + sin(ang * 12.0 + uTime * 1.2) * 0.02);
    color = mix(color, uFoam, foam * 0.75);
    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 扇形地面 Shader（蓄势指示器 + 剑气共用）。 */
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

/** 把颜色变暗当作卡通暗面。 */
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

/** 玩家可视化。 */
interface PlayerVisual {
    group: THREE.Group;
    robeMaterial: THREE.ShaderMaterial;
    swordMaterial: THREE.ShaderMaterial;
    shieldRing: THREE.Mesh;
    shieldMaterial: THREE.MeshBasicMaterial;
}

/** 创建渲染器与巨型浮空剑冢秘境。 */
export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer.toneMapping = THREE.NoToneMapping;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(PALETTE.skyMid);

    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 650);
    const outlineMaterial = createOutlineMaterial(0.045);

    /** 给网格挂反壳描边子节点（共用几何）。 */
    function addOutline(mesh: THREE.Mesh, thickness?: number): void {
        const material = thickness === undefined ? outlineMaterial : createOutlineMaterial(thickness);
        const outline = new THREE.Mesh(mesh.geometry, material);
        outline.renderOrder = -1;
        mesh.add(outline);
    }

    // ---------- 洞天穹顶 / 云海 ----------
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
    const sky = new THREE.Mesh(new THREE.SphereGeometry(420, 36, 18), skyMaterial);
    scene.add(sky);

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
    const cloudSea = new THREE.Mesh(new THREE.CircleGeometry(175, 96), cloudMaterial);
    cloudSea.rotation.x = -Math.PI / 2;
    cloudSea.position.y = -7.5;
    scene.add(cloudSea);

    // ---------- 浮空剑冢台地 + 浮空岩底 ----------
    const mossMaterial = createToonMaterial(PALETTE.mossBase, PALETTE.mossShadow, { rimStrength: 0.08 });
    const cliffMaterial = createToonMaterial(PALETTE.cliffBase, PALETTE.cliffShadow, { rimStrength: 0.12 });
    const islandGeometry = new THREE.CylinderGeometry(102.5, 106, 3.0, 80, 1, false);
    const island = new THREE.Mesh(islandGeometry, [cliffMaterial, mossMaterial, cliffMaterial]);
    island.position.y = -1.5;
    scene.add(island);
    const islandOutline = new THREE.Mesh(islandGeometry, outlineMaterial);
    islandOutline.position.y = -1.5;
    scene.add(islandOutline);

    const underRockGeometry = new THREE.CylinderGeometry(105.5, 16, 26, 40);
    const underRock = new THREE.Mesh(underRockGeometry, cliffMaterial);
    underRock.position.y = -15.8;
    scene.add(underRock);
    const underRockOutline = new THREE.Mesh(underRockGeometry, outlineMaterial);
    underRockOutline.position.y = -15.8;
    scene.add(underRockOutline);

    // ---------- 古剑台地面（半径 94.5）----------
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
            uPath: { value: new THREE.Color(PALETTE.arenaPath) },
        },
    });
    const arenaFloor = new THREE.Mesh(new THREE.CircleGeometry(ARENA_RADIUS, 128), arenaFloorMaterial);
    arenaFloor.rotation.x = -Math.PI / 2;
    arenaFloor.position.y = 0.012;
    scene.add(arenaFloor);

    const arenaRimMaterial = createToonMaterial(0xfff1d6, PALETTE.bronzeBase, { rimStrength: 0.1 });
    const arenaRim = new THREE.Mesh(
        new THREE.RingGeometry(ARENA_RADIUS - 0.3, ARENA_RADIUS + 1.4, 128),
        arenaRimMaterial
    );
    arenaRim.rotation.x = -Math.PI / 2;
    arenaRim.position.y = 0.02;
    scene.add(arenaRim);

    // 台外草石色斑
    const mossLightMaterial = createToonMaterial(0x74b391, PALETTE.mossBase, { rimStrength: 0.04 });
    const mossDarkMaterial = createToonMaterial(0x4c7f66, PALETTE.mossShadow, { rimStrength: 0.04 });
    const patchGeometry = new THREE.CircleGeometry(1, 28);
    const patches: Array<{ x: number; z: number; r: number; light: boolean }> = [
        { x: -78, z: -58, r: 8, light: true },
        { x: 82, z: -55, r: 7, light: false },
        { x: -76, z: 62, r: 7.5, light: false },
        { x: 78, z: 64, r: 8.5, light: true },
        { x: 2, z: 96, r: 5.5, light: false },
        { x: -4, z: -96, r: 6, light: true },
    ];
    for (const patch of patches) {
        const mesh = new THREE.Mesh(patchGeometry, patch.light ? mossLightMaterial : mossDarkMaterial);
        mesh.rotation.x = -Math.PI / 2;
        mesh.scale.set(patch.r, patch.r * 0.7, 1);
        mesh.position.set(patch.x, 0.017, patch.z);
        scene.add(mesh);
    }

    // ---------- 场内地形草斑（非碰撞装饰，增加巨大台面的地形层次）----------
    const clearingLightMaterial = createToonMaterial(PALETTE.grassLight, PALETTE.grassBase, { rimStrength: 0.04 });
    const clearingDarkMaterial = createToonMaterial(PALETTE.grassBase, PALETTE.grassShadow, { rimStrength: 0.04 });
    const clearings: Array<{ angle: number; radius: number; r: number; light: boolean }> = [
        { angle: 45, radius: 30, r: 10, light: true },
        { angle: 135, radius: 32, r: 9, light: false },
        { angle: 225, radius: 30, r: 10, light: false },
        { angle: 315, radius: 32, r: 9, light: true },
        { angle: 10, radius: 72, r: 9, light: false },
        { angle: 100, radius: 78, r: 8, light: true },
        { angle: 190, radius: 74, r: 8, light: false },
        { angle: 280, radius: 76, r: 9, light: true },
    ];
    for (const clearing of clearings) {
        const rad = (clearing.angle * Math.PI) / 180;
        const mesh = new THREE.Mesh(patchGeometry, clearing.light ? clearingLightMaterial : clearingDarkMaterial);
        mesh.rotation.x = -Math.PI / 2;
        mesh.scale.set(clearing.r, clearing.r * 0.72, 1);
        mesh.position.set(Math.cos(rad) * clearing.radius, 0.018, Math.sin(rad) * clearing.radius);
        scene.add(mesh);
    }

    // ---------- 共用材质 ----------
    const blobShadowMaterial = new THREE.MeshBasicMaterial({
        color: PALETTE.blobShadow,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
    });
    const goldTrimMaterial = createToonMaterial(PALETTE.chestGoldBase, PALETTE.chestGoldShadow, {
        specular: 0.5,
        rimStrength: 0.22,
    });
    const steelMaterial = createToonMaterial(PALETTE.steelBase, PALETTE.steelShadow, {
        specular: 0.45,
        rimStrength: 0.26,
    });
    const bronzeMaterial = createToonMaterial(PALETTE.bronzeBase, PALETTE.bronzeShadow, {
        specular: 0.4,
        rimStrength: 0.24,
    });
    const jadeMaterial = createToonMaterial(PALETTE.bladeJadeBase, PALETTE.bladeJadeShadow, {
        specular: 0.35,
        rimStrength: 0.28,
    });
    const steleMat = createToonMaterial(PALETTE.steleBase, PALETTE.steleShadow, { rimStrength: 0.14 });
    const steleDarkMaterial = createToonMaterial(PALETTE.steleBase, PALETTE.steleShadow, { rimStrength: 0.15 });
    const pillarMat = createToonMaterial(PALETTE.pillarBase, PALETTE.pillarShadow, { rimStrength: 0.14 });
    const crystalCyanMat = createToonMaterial(PALETTE.crystalCyanBase, PALETTE.crystalCyanShadow, {
        specular: 0.4,
        rimStrength: 0.4,
    });
    const crystalVioletMat = createToonMaterial(PALETTE.crystalVioletBase, PALETTE.crystalVioletShadow, {
        specular: 0.35,
        rimStrength: 0.38,
    });
    const wallMaterial = createToonMaterial(PALETTE.wallBase, PALETTE.wallShadow, { rimStrength: 0.14 });
    const roofMaterial = createToonMaterial(PALETTE.roofBase, PALETTE.roofShadow, { rimStrength: 0.2 });
    const woodMaterial = createToonMaterial(PALETTE.woodBase, PALETTE.woodShadow, { rimStrength: 0.14 });
    const lanternMaterial = createToonMaterial(PALETTE.lanternBase, PALETTE.lanternShadow, {
        specular: 0.35,
        rimStrength: 0.4,
    });

    // ---------- 建筑：楼阁 / 镇剑塔 / 祭坛丹炉 ----------
    const pavilionRoofGeometry = new THREE.ConeGeometry(1, 1, 4);
    const towerRoofGeometry = new THREE.ConeGeometry(1, 1, 8);
    const cylinderUnitGeometry = new THREE.CylinderGeometry(1, 1, 1, 12);
    const boxUnitGeometry = new THREE.BoxGeometry(1, 1, 1);
    const sphereUnitGeometry = new THREE.SphereGeometry(1, 12, 10);
    const torusGeometry = new THREE.TorusGeometry(1, 0.1, 6, 24);

    /** 用单位几何体 + 位置 / 缩放拼一个简单部件。 */
    function part(
        geometry: THREE.BufferGeometry,
        material: THREE.Material,
        opts: { x: number; y: number; z: number; sx: number; sy: number; sz: number; rx?: number; ry?: number; rz?: number }
    ): THREE.Mesh {
        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.set(opts.x, opts.y, opts.z);
        mesh.scale.set(opts.sx, opts.sy, opts.sz);
        mesh.rotation.set(opts.rx ?? 0, opts.ry ?? 0, opts.rz ?? 0);
        addOutline(mesh);
        return mesh;
    }

    function buildPavilion(): THREE.Group {
        const group = new THREE.Group();
        // 台基
        group.add(part(boxUnitGeometry, wallMaterial, { x: 0, y: 0.6, z: 0, sx: 13, sy: 1.2, sz: 10 }));
        group.add(part(boxUnitGeometry, goldTrimMaterial, { x: 0, y: 1.3, z: 0, sx: 13.6, sy: 0.28, sz: 10.6 }));
        // 主殿墙体与木柱
        group.add(part(boxUnitGeometry, wallMaterial, { x: 0, y: 3.2, z: 0, sx: 8.6, sy: 3.6, sz: 6.2 }));
        for (const x of [-4.5, -2.2, 0, 2.2, 4.5]) {
            for (const z of [-3.4, 3.4]) {
                group.add(part(cylinderUnitGeometry, woodMaterial, { x, y: 2.6, z, sx: 0.32, sy: 5.2, sz: 0.32 }));
            }
        }
        // 双层紫瓦屋顶
        group.add(
            part(pavilionRoofGeometry, roofMaterial, { x: 0, y: 6.8, z: 0, sx: 10.8, sy: 2.8, sz: 8.4, ry: Math.PI / 4 })
        );
        group.add(
            part(pavilionRoofGeometry, roofMaterial, { x: 0, y: 8.7, z: 0, sx: 5.2, sy: 1.8, sz: 4.2, ry: Math.PI / 4 })
        );
        group.add(part(sphereUnitGeometry, goldTrimMaterial, { x: 0, y: 9.85, z: 0, sx: 0.42, sy: 0.42, sz: 0.42 }));
        group.add(part(cylinderUnitGeometry, goldTrimMaterial, { x: 0, y: 9.4, z: 0, sx: 0.12, sy: 0.9, sz: 0.12 }));
        return group;
    }

    function buildTower(): THREE.Group {
        const group = new THREE.Group();
        group.add(part(cylinderUnitGeometry, wallMaterial, { x: 0, y: 1.3, z: 0, sx: 4.8, sy: 2.6, sz: 4.8 }));
        group.add(part(cylinderUnitGeometry, wallMaterial, { x: 0, y: 4.2, z: 0, sx: 3.3, sy: 3.2, sz: 3.3 }));
        group.add(part(towerRoofGeometry, roofMaterial, { x: 0, y: 6.6, z: 0, sx: 4.9, sy: 1.8, sz: 4.9 }));
        group.add(part(cylinderUnitGeometry, wallMaterial, { x: 0, y: 8.4, z: 0, sx: 2.4, sy: 2.6, sz: 2.4 }));
        group.add(part(towerRoofGeometry, roofMaterial, { x: 0, y: 10.3, z: 0, sx: 3.7, sy: 1.6, sz: 3.7 }));
        group.add(part(cylinderUnitGeometry, goldTrimMaterial, { x: 0, y: 12.0, z: 0, sx: 0.16, sy: 2.0, sz: 0.16 }));
        group.add(part(sphereUnitGeometry, goldTrimMaterial, { x: 0, y: 13.1, z: 0, sx: 0.38, sy: 0.38, sz: 0.38 }));
        return group;
    }

    function buildAltar(): THREE.Group {
        const group = new THREE.Group();
        group.add(part(cylinderUnitGeometry, steleMat, { x: 0, y: 0.45, z: 0, sx: 4.2, sy: 0.9, sz: 4.2 }));
        group.add(
            part(torusGeometry, goldTrimMaterial, { x: 0, y: 0.95, z: 0, sx: 3.1, sy: 3.1, sz: 0.5, rx: Math.PI / 2 })
        );
        group.add(part(sphereUnitGeometry, steleDarkMaterial, { x: 0, y: 2.1, z: 0, sx: 1.5, sy: 1.25, sz: 1.5 }));
        group.add(
            part(torusGeometry, goldTrimMaterial, { x: 0, y: 2.95, z: 0, sx: 1.15, sy: 1.15, sz: 0.45, rx: Math.PI / 2 })
        );
        for (let i = 0; i < 3; i += 1) {
            const a = (i / 3) * Math.PI * 2;
            group.add(
                part(cylinderUnitGeometry, woodMaterial, {
                    x: Math.cos(a) * 1.05,
                    y: 1.55,
                    z: Math.sin(a) * 1.05,
                    sx: 0.18,
                    sy: 1.2,
                    sz: 0.18,
                })
            );
        }
        group.add(
            part(new THREE.OctahedronGeometry(0.55, 0), crystalCyanMat, { x: 0, y: 3.75, z: 0, sx: 1, sy: 1.35, sz: 1 })
        );
        return group;
    }

    for (const building of BUILDINGS) {
        const group =
            building.kind === "pavilion" ? buildPavilion() : building.kind === "tower" ? buildTower() : buildAltar();
        group.position.set(building.x, 0, building.z);
        group.rotation.y = building.rotation;
        scene.add(group);
    }

    // ---------- 山门牌坊（四向主路，立柱碰撞与 kernel OBSTACLES 对齐）----------
    for (const gate of GATES) {
        const group = new THREE.Group();
        group.position.set(gate.x, 0, gate.z);
        group.rotation.y = gate.rotation;

        for (const side of [-1, 1]) {
            const pillarZ = side * 3.4;
            group.add(
                part(cylinderUnitGeometry, pillarMat, { x: 0, y: 2.6, z: pillarZ, sx: 0.55, sy: 5.2, sz: 0.55 })
            );
            group.add(
                part(cylinderUnitGeometry, goldTrimMaterial, { x: 0, y: 5.1, z: pillarZ, sx: 0.7, sy: 0.35, sz: 0.7 })
            );
            group.add(
                part(sphereUnitGeometry, goldTrimMaterial, { x: 0, y: 5.55, z: pillarZ, sx: 0.36, sy: 0.36, sz: 0.36 })
            );
        }
        group.add(part(boxUnitGeometry, woodMaterial, { x: 0, y: 4.25, z: 0, sx: 0.55, sy: 0.45, sz: 8.4 }));
        group.add(part(boxUnitGeometry, roofMaterial, { x: 0, y: 5.15, z: 0, sx: 0.9, sy: 0.55, sz: 9.6 }));
        group.add(part(boxUnitGeometry, roofMaterial, { x: 0, y: 5.55, z: 0, sx: 1.45, sy: 0.32, sz: 10.6 }));
        group.add(part(boxUnitGeometry, goldTrimMaterial, { x: 0, y: 4.65, z: 0, sx: 0.75, sy: 0.95, sz: 2.2 }));
        scene.add(group);
    }

    // ---------- 迷宫回廊墙（两圈弧墙 + 径向障壁，与 kernel WALLS 碰撞一一对应）----------
    const wallMainMat = createToonMaterial(PALETTE.steleBase, PALETTE.steleShadow, { rimStrength: 0.16 });
    const wallCapMat = createToonMaterial(PALETTE.pillarBase, PALETTE.pillarShadow, { rimStrength: 0.18 });
    const wallBoxGeometry = new THREE.BoxGeometry(1, 1, 1);
    for (let i = 0; i < WALLS.length; i += 1) {
        const wall = WALLS[i];
        const dx = wall.x2 - wall.x1;
        const dz = wall.z2 - wall.z1;
        const length = Math.hypot(dx, dz);
        if (length < 0.01) continue;

        const group = new THREE.Group();
        group.position.set((wall.x1 + wall.x2) / 2, 0, (wall.z1 + wall.z2) / 2);
        group.rotation.y = Math.atan2(-dz, dx);

        const body = new THREE.Mesh(wallBoxGeometry, wallMainMat);
        body.scale.set(length + wall.thickness * 0.35, wall.height, wall.thickness);
        body.position.y = wall.height / 2;
        addOutline(body);
        group.add(body);

        const cap = new THREE.Mesh(wallBoxGeometry, wallCapMat);
        cap.scale.set(length + wall.thickness * 0.7, 0.34, wall.thickness + 0.42);
        cap.position.y = wall.height + 0.12;
        addOutline(cap);
        group.add(cap);

        // 每三段嵌一条淡金符文条，让回廊墙有古剑冢纹饰
        if (i % 3 === 0) {
            const strip = new THREE.Mesh(wallBoxGeometry, goldTrimMaterial);
            strip.scale.set(length * 0.46, 0.2, wall.thickness + 0.08);
            strip.position.y = wall.height * 0.56;
            group.add(strip);
        }

        scene.add(group);
    }

    // ---------- 障碍物：岩石 / 残柱 / 断剑堆 / 灵泉池 ----------
    const rockGeometry = new THREE.DodecahedronGeometry(1, 0);
    const pillarGeometry = new THREE.CylinderGeometry(0.55, 0.7, 1, 8);
    const pillarCapGeometry = new THREE.BoxGeometry(1.4, 0.28, 1.4);
    const debrisGeometry = new THREE.IcosahedronGeometry(0.55, 0);
    const debrisMaterial = createToonMaterial(PALETTE.cliffBase, PALETTE.cliffShadow, { rimStrength: 0.16 });
    const crystalGeometry = new THREE.OctahedronGeometry(0.45, 0);

    // 断剑共用几何
    const swordBladeGeometry = new THREE.BoxGeometry(0.52, 3.4, 0.16);
    const swordFullerGeometry = new THREE.BoxGeometry(0.12, 2.5, 0.18);
    const swordGuardGeometry = new THREE.BoxGeometry(1.35, 0.24, 0.3);
    const swordHiltGeometry = new THREE.CylinderGeometry(0.11, 0.13, 0.85, 6);
    const swordPommelGeometry = new THREE.SphereGeometry(0.2, 8, 6);
    const swordMaterials = [steelMaterial, bronzeMaterial, jadeMaterial];

    const pondMaterials: THREE.ShaderMaterial[] = [];

    function buildRock(obstacle: ObstacleDef, index: number): THREE.Group {
        const group = new THREE.Group();
        group.position.set(obstacle.x, 0, obstacle.z);
        const mesh = new THREE.Mesh(rockGeometry, debrisMaterial);
        mesh.scale.setScalar(obstacle.radius * 1.05);
        mesh.position.y = obstacle.radius * 0.62;
        mesh.rotation.set(index * 0.5, index * 0.9, index * 0.2);
        addOutline(mesh);
        group.add(mesh);
        const shadow = new THREE.Mesh(new THREE.CircleGeometry(obstacle.radius * 1.05, 14), blobShadowMaterial);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = 0.022;
        group.add(shadow);
        return group;
    }

    function buildPillar(obstacle: ObstacleDef, index: number): THREE.Group {
        const group = new THREE.Group();
        group.position.set(obstacle.x, 0, obstacle.z);
        const height = 2.3 + (index % 3) * 1.15;
        const column = new THREE.Mesh(pillarGeometry, pillarMat);
        column.scale.set(1, height, 1);
        column.position.y = height / 2;
        column.rotation.z = (index % 2 === 0 ? 1 : -1) * 0.05;
        addOutline(column);
        group.add(column);
        if (index % 2 === 0) {
            const cap = new THREE.Mesh(pillarCapGeometry, pillarMat);
            cap.position.y = height + 0.08;
            addOutline(cap);
            group.add(cap);
        }
        const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.95, 14), blobShadowMaterial);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = 0.022;
        group.add(shadow);
        return group;
    }

    function buildSwordPile(obstacle: ObstacleDef, index: number): THREE.Group {
        const group = new THREE.Group();
        group.position.set(obstacle.x, 0, obstacle.z);
        group.rotation.y = index * 1.7;
        group.rotation.z = (index % 2 === 0 ? 1 : -1) * (0.12 + (index % 3) * 0.06);
        group.scale.setScalar(0.62 + (index % 3) * 0.12);
        const material = swordMaterials[index % swordMaterials.length];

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

        const shadow = new THREE.Mesh(new THREE.CircleGeometry(1.0, 14), blobShadowMaterial);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = 0.022;
        group.add(shadow);
        return group;
    }

    function buildPond(obstacle: ObstacleDef): THREE.Group {
        const group = new THREE.Group();
        group.position.set(obstacle.x, 0, obstacle.z);

        const material = new THREE.ShaderMaterial({
            vertexShader: WORLD_VERTEX,
            fragmentShader: POND_FRAGMENT,
            uniforms: {
                uTime: { value: 0 },
                uRadius: { value: obstacle.radius },
                uCenter: { value: new THREE.Vector2(obstacle.x, obstacle.z) },
                uDeep: { value: new THREE.Color(PALETTE.pondDeep) },
                uShallow: { value: new THREE.Color(PALETTE.pondShallow) },
                uFoam: { value: new THREE.Color(PALETTE.pondFoam) },
            },
        });
        pondMaterials.push(material);

        const water = new THREE.Mesh(new THREE.CircleGeometry(obstacle.radius, 40), material);
        water.rotation.x = -Math.PI / 2;
        water.position.y = 0.032;
        group.add(water);

        const rim = new THREE.Mesh(
            new THREE.RingGeometry(obstacle.radius - 0.35, obstacle.radius + 0.6, 40),
            pillarMat
        );
        rim.rotation.x = -Math.PI / 2;
        rim.position.y = 0.025;
        group.add(rim);
        return group;
    }

    let rockIndex = 0;
    let pillarIndex = 0;
    let swordIndex = 0;
    for (const obstacle of OBSTACLES) {
        if (obstacle.kind === "rock") scene.add(buildRock(obstacle, rockIndex++));
        else if (obstacle.kind === "pillar") scene.add(buildPillar(obstacle, pillarIndex++));
        else if (obstacle.kind === "sword-pile") scene.add(buildSwordPile(obstacle, swordIndex++));
        else if (obstacle.kind === "pond") scene.add(buildPond(obstacle));
        // building / gate-pillar 由上方 BUILDINGS / GATES 渲染，不重复生成
    }

    // ---------- 台外环带装饰：古树 / 剑碑 / 浮空碎石 / 灵晶 / 石灯 / 草花 ----------
    const trunkGeometry = new THREE.CylinderGeometry(0.45, 0.65, 2.6, 8);
    const leafGeometry = new THREE.SphereGeometry(1.9, 12, 10);
    const leafSmallGeometry = new THREE.SphereGeometry(1.3, 10, 8);
    const treeLeafMat = createToonMaterial(PALETTE.leafBase ?? 0x4fb85a, PALETTE.leafShadow ?? 0x2f7d46, {
        rimStrength: 0.2,
    });
    const treeLeafLightMat = createToonMaterial(0x8fe07a, 0x4fb85a, { rimStrength: 0.22 });
    const trunkMat = createToonMaterial(PALETTE.woodBase, PALETTE.woodShadow, { rimStrength: 0.12 });

    for (let i = 0; i < 14; i += 1) {
        const angle = (i / 14) * Math.PI * 2 + 0.24;
        const radius = 97.5 + (i % 2) * 1.6;
        const tree = new THREE.Group();
        tree.position.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
        tree.rotation.y = Math.atan2(-tree.position.x, -tree.position.z);
        const scale = 1.1 + (i % 3) * 0.25;
        tree.scale.setScalar(scale);

        const trunk = new THREE.Mesh(trunkGeometry, trunkMat);
        trunk.position.y = 1.3;
        addOutline(trunk);
        tree.add(trunk);

        const topLeaf = new THREE.Mesh(leafGeometry, treeLeafMat);
        topLeaf.position.y = 4.1;
        addOutline(topLeaf);
        tree.add(topLeaf);

        const leftLeaf = new THREE.Mesh(leafSmallGeometry, treeLeafMat);
        leftLeaf.position.set(-1.1, 3.4, 0.1);
        addOutline(leftLeaf);
        tree.add(leftLeaf);

        const rightLeaf = new THREE.Mesh(leafSmallGeometry, treeLeafLightMat);
        rightLeaf.position.set(1.05, 3.5, -0.1);
        addOutline(rightLeaf);
        tree.add(rightLeaf);

        const crown = new THREE.Mesh(leafSmallGeometry, treeLeafLightMat);
        crown.position.set(0, 5.25, 0);
        crown.scale.setScalar(0.85);
        addOutline(crown);
        tree.add(crown);
        scene.add(tree);
    }

    // 剑碑（台外环带，10 座）
    const steleSlabGeometry = new THREE.BoxGeometry(1.3, 2.8, 0.36);
    const steleCapGeometry = new THREE.BoxGeometry(1.55, 0.24, 0.5);
    const runeStripGeometry = new THREE.BoxGeometry(0.24, 1.8, 0.06);
    const steleRuneMat = createToonMaterial(PALETTE.crystalCyanBase, PALETTE.crystalCyanShadow, {
        rimStrength: 0.35,
        specular: 0.3,
    });
    for (let i = 0; i < 10; i += 1) {
        const angle = (i / 10) * Math.PI * 2 + 0.18;
        const radius = 99.0 + (i % 2) * 1.2;
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        const group = new THREE.Group();
        group.position.set(x, 0, z);
        group.rotation.y = Math.atan2(-x, -z);
        group.scale.setScalar(1.15);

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

    // 悬浮碎石（16 块，轻微上下漂浮）
    interface FloatingDebris {
        mesh: THREE.Mesh;
        baseY: number;
        phase: number;
    }
    const floatingDebris: FloatingDebris[] = [];
    for (let i = 0; i < 16; i += 1) {
        const angle = (i / 16) * Math.PI * 2 + 0.31;
        const radius = 96.5 + (i % 4) * 1.5;
        const baseY = 4 + (i % 5) * 2.2;
        const mesh = new THREE.Mesh(debrisGeometry, debrisMaterial);
        mesh.position.set(Math.cos(angle) * radius, baseY, Math.sin(angle) * radius);
        mesh.scale.setScalar(1.6 + (i % 3) * 0.9);
        mesh.rotation.set(i * 0.7, i * 1.1, i * 0.3);
        addOutline(mesh);
        scene.add(mesh);
        floatingDebris.push({ mesh, baseY, phase: i * 0.9 });
    }

    // 灵晶（24 枚，台外环带）
    for (let i = 0; i < 24; i += 1) {
        const angle = (i / 24) * Math.PI * 2 + 0.07;
        const radius = 96.8 + (i % 3) * 1.4;
        const mesh = new THREE.Mesh(crystalGeometry, i % 2 === 0 ? crystalCyanMat : crystalVioletMat);
        mesh.position.set(Math.cos(angle) * radius, 1.1, Math.sin(angle) * radius);
        mesh.scale.setScalar(1.4 + (i % 2) * 0.7);
        mesh.rotation.y = angle + i;
        addOutline(mesh);
        scene.add(mesh);
    }

    // 石灯（16 盏，沿十字主路两侧点缀）
    const lanternPostGeometry = new THREE.CylinderGeometry(0.28, 0.4, 1.7, 8);
    const lanternBodyGeometry = new THREE.BoxGeometry(0.72, 0.8, 0.72);
    const lanternCapGeometry = new THREE.ConeGeometry(0.75, 0.55, 4);
    for (let i = 0; i < 16; i += 1) {
        const pathIndex = i % 4;
        const step = Math.floor(i / 4);
        const angle = (pathIndex * Math.PI) / 2;
        const dist = [24, 42, 60, 78][step];
        const side = (pathIndex + step) % 2 === 0 ? 1 : -1;
        const perpX = -Math.sin(angle);
        const perpZ = Math.cos(angle);
        const x = Math.cos(angle) * dist + perpX * 4.6 * side;
        const z = Math.sin(angle) * dist + perpZ * 4.6 * side;

        const group = new THREE.Group();
        group.position.set(x, 0, z);
        const post = new THREE.Mesh(lanternPostGeometry, pillarMat);
        post.position.y = 0.85;
        addOutline(post);
        group.add(post);

        const body = new THREE.Mesh(lanternBodyGeometry, lanternMaterial);
        body.position.y = 2.0;
        addOutline(body);
        group.add(body);

        const cap = new THREE.Mesh(lanternCapGeometry, roofMaterial);
        cap.position.y = 2.65;
        cap.rotation.y = Math.PI / 4;
        addOutline(cap);
        group.add(cap);
        scene.add(group);
    }

    // 草（28 丛）与花（20 朵）—— 分布在台外草斑与台内草斑
    const tuftGeometry = new THREE.ConeGeometry(0.11, 0.5, 5);
    const tuftMaterial = createToonMaterial(0x8fe07a, PALETTE.leafShadow ?? 0x2f7d46, { rimStrength: 0.05 });
    for (let i = 0; i < 28; i += 1) {
        const angle = (i / 28) * Math.PI * 2 + 0.42;
        const radius = 96.2 + (i % 4) * 1.35;
        const tuft = new THREE.Mesh(tuftGeometry, tuftMaterial);
        tuft.position.set(Math.cos(angle) * radius, 0.25, Math.sin(angle) * radius);
        tuft.rotation.y = i * 0.7;
        tuft.scale.setScalar(1.1 + (i % 2) * 0.4);
        scene.add(tuft);
    }

    const stemGeometry = new THREE.CylinderGeometry(0.035, 0.045, 0.4, 5);
    const stemMaterial = createToonMaterial(PALETTE.grassDark, PALETTE.grassShadow, { rimStrength: 0.05 });
    const petalGeometry = new THREE.SphereGeometry(0.14, 8, 6);
    const flowerMaterials = [
        createToonMaterial(0xff8fb1, 0xd9648a, { rimStrength: 0.1 }),
        createToonMaterial(0xfff3b0, 0xe0c36a, { rimStrength: 0.1 }),
        createToonMaterial(0xb9a7ff, 0x8a78d6, { rimStrength: 0.1 }),
    ];
    for (let i = 0; i < 20; i += 1) {
        const angle = (i / 20) * Math.PI * 2 + 0.2;
        const radius = 97.2 + (i % 3) * 1.1;
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        const stem = new THREE.Mesh(stemGeometry, stemMaterial);
        stem.position.set(x, 0.2, z);
        scene.add(stem);
        const petal = new THREE.Mesh(petalGeometry, flowerMaterials[i % 3]);
        petal.position.set(x, 0.44, z);
        petal.scale.setScalar(1.2);
        scene.add(petal);
    }

    // ---------- 古剑匣（宝箱，18 个）----------
    const chestPool: THREE.Group[] = [];
    const chestVisuals = new Map<number, THREE.Group>();
    const chestWoodMaterial = createToonMaterial(PALETTE.chestWoodBase, PALETTE.chestWoodShadow, { rimStrength: 0.16 });
    const chestGoldMaterial = goldTrimMaterial;

    function createChestVisual(): THREE.Group {
        const group = new THREE.Group();

        const body = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.66, 0.84), chestWoodMaterial);
        body.position.y = 0.36;
        addOutline(body);
        group.add(body);

        const lid = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.28, 0.92), chestGoldMaterial);
        lid.position.y = 0.82;
        addOutline(lid);
        group.add(lid);

        const trim = new THREE.Mesh(new THREE.BoxGeometry(1.28, 0.12, 0.96), chestGoldMaterial);
        trim.position.y = 0.65;
        group.add(trim);

        const lock = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 6), chestGoldMaterial);
        lock.position.set(0, 0.62, 0.46);
        group.add(lock);

        const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.75, 16), blobShadowMaterial);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = 0.024;
        group.add(shadow);
        group.scale.setScalar(1.15);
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

    // ---------- 掉落物 ----------
    interface DropVisual {
        group: THREE.Group;
        kind: "weapon" | "item";
    }
    const dropVisuals = new Map<number, DropVisual>();
    const dropPool: DropVisual[] = [];
    const bladeGeometry = new THREE.BoxGeometry(0.16, 0.9, 0.07);
    const guardGeometry = new THREE.BoxGeometry(0.4, 0.1, 0.12);
    const hiltGeometry = new THREE.CylinderGeometry(0.065, 0.065, 0.34, 6);
    const itemGeometry = new THREE.OctahedronGeometry(0.36, 0);

    function createDropVisual(kind: "weapon" | "item", color: THREE.Color): DropVisual {
        const group = new THREE.Group();
        const baseMat = createToonMaterial(color, darken(color, 0.6), { specular: 0.35, rimStrength: 0.3 });
        if (kind === "weapon") {
            const blade = new THREE.Mesh(bladeGeometry, baseMat);
            blade.position.y = 0.64;
            addOutline(blade);
            group.add(blade);
            const guard = new THREE.Mesh(guardGeometry, chestGoldMaterial);
            guard.position.y = 0.15;
            addOutline(guard);
            group.add(guard);
            const hilt = new THREE.Mesh(hiltGeometry, chestWoodMaterial);
            hilt.position.y = -0.12;
            group.add(hilt);
        } else {
            const orb = new THREE.Mesh(itemGeometry, baseMat);
            orb.position.y = 0.68;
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
                if (pooled >= 0) visual = dropPool.splice(pooled, 1)[0];
                else visual = createDropVisual(drop.kind, color);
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
            visual.group.position.set(drop.x, drop.y - 0.4, drop.z);
            visual.group.rotation.y = vm.time * 1.8 + drop.id * 0.7;
            visual.group.scale.setScalar(1.2);
        }
        for (const [id, visual] of dropVisuals) {
            if (seen.has(id)) continue;
            visual.group.visible = false;
            scene.remove(visual.group);
            dropPool.push(visual);
            dropVisuals.delete(id);
        }
    }

    // ---------- 玩家角色 ----------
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
                visual.robeMaterial.uniforms.uBase.value.set(player.baseColor);
                visual.robeMaterial.uniforms.uShadow.value.set(player.shadowColor);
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
    for (let i = 0; i < 6; i += 1) {
        const mesh = new THREE.Mesh(fanGeometry, createFanMaterial());
        mesh.visible = false;
        mesh.renderOrder = 2;
        mesh.frustumCulled = false;
        scene.add(mesh);
        indicatorPool.push(mesh);
    }

    const slashPool: THREE.Mesh[] = [];
    for (let i = 0; i < 10; i += 1) {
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
        for (const material of pondMaterials) material.uniforms.uTime.value = vm.time;

        for (const debris of floatingDebris) {
            debris.mesh.position.y = debris.baseY + Math.sin(vm.time * 0.9 + debris.phase) * 0.7;
            debris.mesh.rotation.y = vm.time * 0.12 + debris.phase;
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
