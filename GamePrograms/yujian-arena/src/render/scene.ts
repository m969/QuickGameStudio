/**
 * render · 3D 场景（御剑凌霄 · 仙侠 TPS）
 *
 * 定位：五层架构里唯一 import three、唯一写 GLSL 的地方（TEMPLATE-SPEC §3）。
 *       职责只有"把 ViewModel 摆到场景里并渲染"，不含任何规则计算：
 *       位置、朝向、相机姿态、飞行物插值全部由 present 算好。
 *
 * 美术与资产：
 *   - 天空 / 仙台地面用 GLSL Shader（傍晚仙侠渐变、青玉台面 + 八卦金纹 + 三爻刻痕）
 *   - Sculta 建模的 GLB 资产（public/models/）：sword / talisman / pagoda / lantern / stele / cultivator
 *     · 加载后按材质合并网格并转 MeshToonMaterial（与场景卡通观感统一）
 *     · 加载失败 / 未就绪时回退到程序化几何占位（TEMPLATE-SPEC §7）
 *     · 修士角色按 8 套配色把 robe / jade 材质重新染色，并带一把漂浮的本命飞剑
 *   - 主攻「剑气」是横屏斩出的新月形剑气波（两层 InstancedMesh：亮核 + 加色光晕，按开火者配色）
 *   - 五行灵器地面区域（藤蔓 / 冰面 / 火区 / 剑阵 / 落石预警）用地面圆盘 + 光环实例池
 *   - 兼容保留的符箓飞行物用 GLB 按材质分组的 InstancedMesh 池；火花 / 冲击波 / 天雷光柱固定容量池
 *
 * 输入：
 *   createScene(canvas)         创建渲染器与场景（同步返回，GLB 资源异步替换占位）
 *   scene.render(vm, dt)        每帧应用视图数据
 *   scene.project(x, y, z)      世界坐标 → 屏幕像素（HUD 姓名牌用）
 *   scene.resize(width, height) 画布尺寸变化
 *
 * 副作用：持有 WebGL 上下文与 GPU 资源；dispose() 释放。
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import {
    MAX_BULLETS,
    MAX_ZONES,
    SPIRITS,
    arenaRadiusFor,
    obstaclesFor,
    type GameModeId,
    type ObstacleKind,
    type ZoneKind,
} from "../kernel/index.ts";
import {
    MAX_SHOCKWAVES,
    MAX_SPARKS,
    PLAYER_PALETTES,
    SPARK_LIFE,
    SPARK_SIZE,
    paletteOf,
    type ViewModel,
} from "../present/presenter.ts";
import { MAX_PIXEL_RATIO, PALETTE } from "./palette.ts";

/** 场景句柄：client 只依赖这四个成员。 */
export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel, dt: number): void;
    /** 世界坐标 → 屏幕像素坐标（与画布 CSS 像素一致）。 */
    project(x: number, y: number, z: number): { x: number; y: number; visible: boolean };
    dispose(): void;
}

/** 模型文件目录（public/models/*.glb）；base 支持 Vite 相对路径构建。 */
const MODEL_BASE = `${import.meta.env.BASE_URL}models/`;

/** 卡通天空顶点：局部方向即世界方向（穹顶跟随相机平移）。 */
const SKY_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** 卡通天空片元：地平线暖光 → 中空浅蓝 → 天顶深蓝，加一个卡通太阳圆盘。 */
const SKY_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec3 uTop;
uniform vec3 uMid;
uniform vec3 uBottom;
uniform vec3 uSunDir;
varying vec3 vDir;

void main() {
    float h = vDir.y;
    vec3 color = mix(uBottom, uMid, smoothstep(-0.08, 0.24, h));
    color = mix(color, uTop, smoothstep(0.24, 0.86, h));
    float sun = smoothstep(0.992, 0.996, dot(normalize(vDir), normalize(uSunDir)));
    color = mix(color, vec3(1.0, 0.94, 0.76), sun);
    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 仙台地面顶点：传世界坐标给片元画极坐标金纹。 */
const GROUND_VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
}
`;

/**
 * 仙台地面片元（优化版“玉石铺装”）：
 *   - 极坐标石板铺装：环带 × 16 扇区，每块石板有独立明暗色差 + 玉石云纹 + 细膜粒；
 *   - 石板缝用深缝 + 浅色石棱双线，做出雕刻厚度感；
 *   - 中心法阵广场：八向浅刻线、内外金环、八卦三爻（阴爻中间断开 / 阳爻整条）；
 *   - 中圈与外圈金嵌环、莲花瓣纹、暗玉镶边与最外金边、极淡灵气脉冲。
 */
const GROUND_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec3 uBaseA;
uniform vec3 uBaseB;
uniform vec3 uLine;
uniform vec3 uAccent;
uniform float uTime;
uniform float uArenaRadius;
uniform float uTeamMode;
varying vec3 vWorld;

float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

void main() {
    float TWO_PI = 6.2831853;
    vec2 p = vWorld.xz;
    float r = length(p);
    float ang = atan(p.y, p.x);

    // ---- 青玉石板铺装：环带 × 16 扇区，每块石板轻微色差 ----
    float ringW = 4.4;
    float ringCoord = r / ringW;
    float ringIdx = floor(ringCoord);
    float sector16 = ang / (TWO_PI / 16.0);
    float sectorIdx = floor(sector16);
    float tileHash = hash21(vec2(sectorIdx, ringIdx));
    float checker = mod(ringIdx + sectorIdx, 2.0);
    vec3 color = mix(uBaseB, uBaseA, checker * 0.62 + tileHash * 0.38);
    color *= 0.925 + tileHash * 0.125;

    // 玉石云纹 + 细颗粒（避免纯色塑料感）
    float cloud = valueNoise(p * 0.17 + vec2(3.1, 7.7));
    color = mix(color, color * 1.08 + uAccent * 0.018, smoothstep(0.42, 0.84, cloud) * 0.5);
    float grain = (valueNoise(p * 2.9) - 0.5) * 0.05 + (hash21(floor(p * 9.0)) - 0.5) * 0.022;

    // ---- 石板缝：深缝 + 浅色石棱双线，带雕刻厚度感 ----
    float outerMask = smoothstep(6.2, 6.8, r);
    float ringDist = min(fract(ringCoord), 1.0 - fract(ringCoord));
    float ringSeam = (1.0 - smoothstep(0.0, 0.045, ringDist)) * outerMask;
    float ringRidge = smoothstep(0.032, 0.075, ringDist) * (1.0 - smoothstep(0.075, 0.135, ringDist)) * outerMask;
    float sectorDist = min(fract(sector16), 1.0 - fract(sector16));
    float spokeSeam = (1.0 - smoothstep(0.0, 0.038, sectorDist)) * smoothstep(6.5, 7.1, r);
    float spokeRidge = smoothstep(0.028, 0.07, sectorDist) * (1.0 - smoothstep(0.07, 0.125, sectorDist)) * smoothstep(6.9, 7.5, r);
    color = mix(color, uLine, max(ringSeam, spokeSeam) * 0.78);
    color += vec3(0.035) * (ringRidge + spokeRidge);

    // ---- 金嵌环：中圈 + 外圈（随场地半径缩放，FFA / 4v4 共用） ----
    float inlayA = smoothstep(0.085, 0.03, abs(r - uArenaRadius * 0.318));
    float inlayB = smoothstep(0.085, 0.03, abs(r - uArenaRadius * 0.761));
    color = mix(color, uAccent, max(inlayA, inlayB) * 0.72);

    // ---- 中心法阵广场（r < 6.35）：玉阶 + 八向分格 + 金色卦纹 ----
    float plaza = 1.0 - smoothstep(5.95, 6.35, r);
    vec3 plazaColor = mix(uBaseB * 0.8, uBaseA * 1.04, smoothstep(2.1, 5.8, r));
    float plazaLineCoord = ang / (TWO_PI / 8.0) + 0.5;
    float plazaLineDist = abs(fract(plazaLineCoord) - 0.5);
    float plazaLine = (1.0 - smoothstep(0.02, 0.05, plazaLineDist))
                    * smoothstep(2.9, 3.3, r)
                    * (1.0 - smoothstep(5.4, 5.9, r));
    plazaColor = mix(plazaColor, uLine, plazaLine * 0.55);
    color = mix(color, plazaColor, plaza);

    // 中心金环（内坛 r=2.95 与外坛边缘 r=6.12）
    float centerRingIn = smoothstep(0.09, 0.03, abs(r - 2.95));
    float centerRingOut = smoothstep(0.13, 0.05, abs(r - 6.12));
    color = mix(color, uAccent, max(centerRingIn, centerRingOut) * 0.92);

    // 八卦三爻：8 扇区中心，r 3.55 / 4.0 / 4.45 三条；阴爻中间断开，阳爻整条
    float trigCoord = ang / (TWO_PI / 8.0);
    float trigCenter = abs(fract(trigCoord) - 0.5);
    float trigSectorMask = 1.0 - smoothstep(0.125, 0.17, trigCenter);
    float trigSectorIdx = floor(trigCoord);
    float trigram = 0.0;
    for (int i = 0; i < 3; i += 1) {
        float k = float(i);
        float barR = 3.55 + k * 0.45;
        float band = smoothstep(0.09, 0.045, abs(r - barR));
        float yin = step(0.5, fract(sin((trigSectorIdx + 1.0) * 12.9898 + (k + 1.0) * 78.233) * 43758.5453));
        float gapMask = mix(1.0, smoothstep(0.04, 0.065, trigCenter), yin);
        trigram = max(trigram, band * trigSectorMask * gapMask);
    }
    color = mix(color, uAccent, trigram * 0.9);

    // 广场外的 8 组小莲花瓣纹（随场地半径缩放）
    float petalCenter = abs(fract(ang / (TWO_PI / 8.0) + 0.5) - 0.5);
    float petalBand = smoothstep(0.08, 0.025, abs(r - uArenaRadius * 0.26));
    float petalMask = 1.0 - smoothstep(0.18, 0.24, petalCenter);
    color = mix(color, uAccent, petalBand * petalMask * 0.55);

    // ---- 4v4 四象对阵场景专属：半场冷暖分区 + 中线 + 双方阵线 ----
    float R = uArenaRadius;
    if (uTeamMode > 0.5) {
        float side = smoothstep(-0.07, 0.07, p.y / R);
        vec3 sideTint = mix(vec3(0.86, 1.0, 1.07), vec3(1.08, 0.97, 0.83), side);
        color *= mix(vec3(1.0), sideTint, 0.55);
        float midline = smoothstep(0.22, 0.08, abs(p.y)) * (1.0 - smoothstep(R - 3.0, R - 2.0, abs(p.x)));
        color = mix(color, uAccent, midline * 0.5);
        float frontline = smoothstep(0.16, 0.05, abs(abs(p.y) - R * 0.62))
                       * (1.0 - smoothstep(R * 0.52, R * 0.6, abs(p.x)));
        color = mix(color, uAccent, frontline * 0.45);
    }

    // ---- 外圈暗玉镶边与金线（随场地半径缩放） ----
    float borderMask = smoothstep(R - 2.1, R - 1.75, r) * (1.0 - smoothstep(R - 0.65, R - 0.25, r));
    color = mix(color, uLine * 0.68, borderMask * 0.78);
    float trimA = smoothstep(0.12, 0.045, abs(r - (R - 1.8)));
    float trimB = smoothstep(0.12, 0.045, abs(r - (R - 0.75)));
    color = mix(color, uAccent, max(trimA, trimB) * 0.92);
    color = mix(color, uAccent * 0.85, smoothstep(R - 0.2, R + 0.15, r));

    // ---- 灵气脉冲与整体明暗：中心略亮、边缘略沉 ----
    float pulse = smoothstep(0.72, 0.78, sin(r * 0.5 - uTime * 2.2) * 0.5 + 0.5);
    color = mix(color, uAccent, pulse * 0.045 * smoothstep(6.8, 9.5, r) * (1.0 - smoothstep(R - 2.4, R - 1.8, r)));
    color *= mix(0.9, 1.04, 1.0 - smoothstep(5.5, R - 0.5, r));
    color += vec3(grain);

    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 反壳描边顶点：沿视空间法线外扩，厚度不随距离剧烈变化（GLB 模型用）。 */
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

/** GLB 材质合并结果：每个原材质名对应一个合并后的网格。 */
interface MergedAsset {
    group: THREE.Group;
    materialByName: Map<string, THREE.MeshToonMaterial>;
}

/** 加载并合并一个 GLB 的网格（按材质名分桶）；失败返回 null，由调用方保留程序化占位。 */
function mergeByMaterial(root: THREE.Object3D, gradientMap: THREE.DataTexture): MergedAsset {
    root.updateMatrixWorld(true);
    const buckets = new Map<string, { material: THREE.MeshStandardMaterial; geometries: THREE.BufferGeometry[] }>();

    root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const srcMat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
        const key = srcMat.name || "default";
        let bucket = buckets.get(key);
        if (!bucket) {
            bucket = { material: srcMat, geometries: [] };
            buckets.set(key, bucket);
        }
        let geom = mesh.geometry.clone();
        geom.applyMatrix4(mesh.matrixWorld);
        if (geom.index) {
            const nonIndexed = geom.toNonIndexed();
            geom.dispose();
            geom = nonIndexed;
        }
        for (const attr of Object.keys(geom.attributes)) {
            if (attr !== "position" && attr !== "normal") geom.deleteAttribute(attr);
        }
        if (!geom.getAttribute("normal")) geom.computeVertexNormals();
        bucket.geometries.push(geom);
    });

    const group = new THREE.Group();
    const materialByName = new Map<string, THREE.MeshToonMaterial>();

    for (const [key, bucket] of buckets) {
        const merged =
            bucket.geometries.length === 1 ? bucket.geometries[0] : mergeGeometries(bucket.geometries, false);
        if (!merged) continue;
        const mat = new THREE.MeshToonMaterial({
            name: key,
            color: bucket.material.color ? bucket.material.color.clone() : new THREE.Color(0xffffff),
            emissive: bucket.material.emissive ? bucket.material.emissive.clone() : new THREE.Color(0x000000),
            emissiveIntensity: bucket.material.emissiveIntensity ?? 1,
            gradientMap,
        });
        const mesh = new THREE.Mesh(merged, mat);
        mesh.name = key;
        group.add(mesh);
        materialByName.set(key, mat);
    }

    return { group, materialByName };
}

/** 角色 / 占位模型在场景里的句柄。 */
interface CharacterRig {
    root: THREE.Group;
    /** 漂浮在身侧的本命飞剑组（随俯仰转动）。 */
    floatSword: THREE.Group;
    guardRing: THREE.Mesh;
    shadow: THREE.Mesh;
}

/** 一座掩体的场景槽位：GLB 加载完成后把占位模型替换掉。 */
interface PropSlot {
    kind: ObstacleKind;
    root: THREE.Group;
}

/** 一套模式地图（自由混战 / 4v4）：独立地面 Shader、底座、外圈与掩体槽位；渲染时只显示当前模式那一套。 */
interface ArenaMap {
    mode: GameModeId;
    group: THREE.Group;
    propSlots: PropSlot[];
    movingRoots: Map<string, THREE.Group>;
    groundMaterial: THREE.ShaderMaterial;
}

/** 掩体 GLB / 占位模型的整体缩放（与 config.ts 加大后的碰撞半径、高度配套）。 */
const PROP_VISUAL_SCALE: Record<ObstacleKind, number> = {
    pagoda: 1.15,
    lantern: 1.35,
    stele: 1.25,
};

/** 创建渲染器与场景。所有几何体与实例化池一次性建好，GLB 资源异步替换占位模型。 */
export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer.toneMapping = THREE.NoToneMapping;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(PALETTE.skyMid);
    const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 360);

    // ---------- 灯光（MeshToonMaterial / 占位 MeshStandardMaterial 需要） ----------
    const hemi = new THREE.HemisphereLight(0xcfe8ff, 0x6c5a96, 2.2);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff1d6, 2.8);
    sun.position.set(PALETTE.sunDir.x * 60, PALETTE.sunDir.y * 60 + 20, PALETTE.sunDir.z * 60);
    scene.add(sun);

    // 卡通渐变贴图（4 阶硬边明暗）
    const gradientData = new Uint8Array([80, 80, 80, 255, 140, 140, 140, 255, 210, 210, 210, 255, 255, 255, 255, 255]);
    const toonGradient = new THREE.DataTexture(gradientData, 4, 1, THREE.RGBAFormat);
    toonGradient.minFilter = THREE.NearestFilter;
    toonGradient.magFilter = THREE.NearestFilter;
    toonGradient.needsUpdate = true;

    // 共享描边材质
    const createOutlineMaterial = (thickness: number): THREE.ShaderMaterial =>
        new THREE.ShaderMaterial({
            vertexShader: OUTLINE_VERTEX,
            fragmentShader: OUTLINE_FRAGMENT,
            uniforms: {
                uThickness: { value: thickness },
                uColor: { value: new THREE.Color(PALETTE.outline) },
            },
            side: THREE.BackSide,
        });
    const charOutlineMaterial = createOutlineMaterial(0.032);
    const propOutlineMaterial = createOutlineMaterial(0.028);

    /** 给模型组内的所有网格加一层反壳描边子节点（跳过发光小件以省 draw call）。 */
    function addOutlineGroup(group: THREE.Object3D, material: THREE.ShaderMaterial, skipGlow: boolean): void {
        const meshes: THREE.Mesh[] = [];
        group.traverse((obj) => {
            const mesh = obj as THREE.Mesh;
            if (mesh.isMesh) meshes.push(mesh);
        });
        for (const mesh of meshes) {
            const name = mesh.name;
            if (skipGlow && /(glow|jade|eye|seal|gem)/.test(name)) continue;
            const outline = new THREE.Mesh(mesh.geometry, material);
            outline.renderOrder = -1;
            mesh.add(outline);
        }
    }

    // ---------- 天空穹顶（跟随相机平移） ----------
    const skyMaterial = new THREE.ShaderMaterial({
        vertexShader: SKY_VERTEX,
        fragmentShader: SKY_FRAGMENT,
        uniforms: {
            uTop: { value: new THREE.Color(PALETTE.skyTop) },
            uMid: { value: new THREE.Color(PALETTE.skyMid) },
            uBottom: { value: new THREE.Color(PALETTE.skyBottom) },
            uSunDir: { value: new THREE.Vector3(PALETTE.sunDir.x, PALETTE.sunDir.y, PALETTE.sunDir.z) },
        },
        side: THREE.BackSide,
        depthWrite: false,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(180, 32, 16), skyMaterial);
    sky.frustumCulled = false;
    scene.add(sky);

    // 竞技场地图（自由混战 / 4v4 两套）在下方 createFallbackProp 之后按模式创建：共用天空与远景，仅切换场地与掩体。

    // ---------- 远景云海 / 仙山 / 浮石 ----------
    const cloudMaterial = new THREE.MeshStandardMaterial({ color: PALETTE.cloudBase, roughness: 1, metalness: 0 });
    const cloudGeometry = new THREE.SphereGeometry(1, 14, 10);
    const cloudSpecs: Array<{ angle: number; radius: number; y: number; scale: number }> = [
        { angle: 0.2, radius: 52, y: 0.4, scale: 6.2 },
        { angle: 0.85, radius: 66, y: 2.2, scale: 8.4 },
        { angle: 1.45, radius: 50, y: -0.2, scale: 5.4 },
        { angle: 2.05, radius: 68, y: 2.8, scale: 8.8 },
        { angle: 2.65, radius: 54, y: 0.2, scale: 5.8 },
        { angle: 3.3, radius: 64, y: 1.8, scale: 7.6 },
        { angle: 3.9, radius: 50, y: -0.4, scale: 5.2 },
        { angle: 4.5, radius: 68, y: 2.4, scale: 8.6 },
        { angle: 5.1, radius: 55, y: 0.4, scale: 6.0 },
        { angle: 5.75, radius: 66, y: 2.0, scale: 8.0 },
        { angle: 0.55, radius: 108, y: 7.5, scale: 11.0 },
        { angle: 2.35, radius: 112, y: 8.5, scale: 12.0 },
        { angle: 4.1, radius: 110, y: 7.0, scale: 11.5 },
        { angle: 5.5, radius: 115, y: 8.0, scale: 12.5 },
    ];
    for (const spec of cloudSpecs) {
        const cloud = new THREE.Group();
        cloud.position.set(Math.cos(spec.angle) * spec.radius, spec.y, Math.sin(spec.angle) * spec.radius);
        const puffs: Array<[number, number, number, number]> = [
            [0, 0, 0, 1],
            [1.1, -0.15, 0.2, 0.75],
            [-1.05, -0.2, -0.15, 0.7],
            [0.2, 0.35, -0.2, 0.65],
        ];
        for (const [ox, oy, oz, s] of puffs) {
            const puff = new THREE.Mesh(cloudGeometry, cloudMaterial);
            puff.position.set(ox * spec.scale, oy * spec.scale, oz * spec.scale);
            puff.scale.set(spec.scale * s, spec.scale * 0.55 * s, spec.scale * s);
            cloud.add(puff);
        }
        scene.add(cloud);
    }

    const peakGeometry = new THREE.ConeGeometry(1, 1, 7);
    const peakSpecs: Array<{ angle: number; radius: number; width: number; height: number; color: number }> = [
        { angle: 0.2, radius: 150, width: 30, height: 32, color: PALETTE.peak },
        { angle: 0.95, radius: 162, width: 26, height: 26, color: PALETTE.peakLight },
        { angle: 1.8, radius: 152, width: 34, height: 36, color: PALETTE.peak },
        { angle: 2.7, radius: 160, width: 28, height: 28, color: PALETTE.peakLight },
        { angle: 3.6, radius: 150, width: 36, height: 38, color: PALETTE.peak },
        { angle: 4.5, radius: 162, width: 26, height: 26, color: PALETTE.peakLight },
        { angle: 5.4, radius: 154, width: 32, height: 34, color: PALETTE.peak },
    ];
    for (const spec of peakSpecs) {
        const peakMat = new THREE.MeshStandardMaterial({ color: spec.color, roughness: 1, metalness: 0 });
        const peak = new THREE.Mesh(peakGeometry, peakMat);
        peak.position.set(Math.cos(spec.angle) * spec.radius, spec.height / 2 - 20, Math.sin(spec.angle) * spec.radius);
        peak.scale.set(spec.width, spec.height, spec.width);
        scene.add(peak);
    }

    const floatingRockGeometry = new THREE.DodecahedronGeometry(1, 0);
    const floatingRockMat = new THREE.MeshStandardMaterial({ color: 0xa0a8d2, roughness: 0.95, metalness: 0 });
    for (let i = 0; i < 8; i += 1) {
        const angle = i * 0.785 + 0.4;
        const radius = 42 + (i % 3) * 5;
        const rockMesh = new THREE.Mesh(floatingRockGeometry, floatingRockMat);
        rockMesh.position.set(Math.cos(angle) * radius, 4.5 + (i % 4) * 1.8, Math.sin(angle) * radius);
        const s = 0.9 + (i % 3) * 0.35;
        rockMesh.scale.set(s * 1.4, s, s * 1.2);
        rockMesh.rotation.set(i * 0.7, i * 1.3, i * 0.4);
        scene.add(rockMesh);
    }

    // ---------- 掩体：程序化占位 + GLB 异步替换 ----------
    const fallbackStoneMat = new THREE.MeshStandardMaterial({ color: 0x9a9b9f, roughness: 0.9, metalness: 0 });
    const fallbackRoofMat = new THREE.MeshStandardMaterial({ color: 0x1f6b62, roughness: 0.7, metalness: 0.1 });
    const fallbackGoldMat = new THREE.MeshStandardMaterial({ color: 0xd9a84e, roughness: 0.5, metalness: 0.25 });
    const fallbackGlowMat = new THREE.MeshStandardMaterial({
        color: 0xffd76a,
        emissive: 0xffb347,
        emissiveIntensity: 1.0,
        roughness: 0.4,
        metalness: 0,
    });

    /** 程序化占位模型：GLB 缺失 / 加载中时可见（简化版塔 / 灯 / 碑）。 */
    function createFallbackProp(kind: ObstacleKind): THREE.Group {
        const group = new THREE.Group();
        if (kind === "pagoda") {
            const base = new THREE.Mesh(new THREE.CylinderGeometry(1.85, 1.9, 0.5, 12), fallbackStoneMat);
            base.position.y = 0.25;
            group.add(base);
            const body = new THREE.Mesh(new THREE.BoxGeometry(1.35, 1.6, 1.35), fallbackStoneMat);
            body.position.y = 1.3;
            group.add(body);
            const roof = new THREE.Mesh(new THREE.ConeGeometry(1.9, 1.0, 4), fallbackRoofMat);
            roof.rotation.y = Math.PI / 4;
            roof.position.y = 2.6;
            group.add(roof);
            const core = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 8), fallbackGlowMat);
            core.position.y = 3.4;
            group.add(core);
            return group;
        }
        if (kind === "lantern") {
            const base = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.35, 1.25), fallbackStoneMat);
            base.position.y = 0.18;
            group.add(base);
            const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 0.9, 8), fallbackStoneMat);
            pillar.position.y = 0.8;
            group.add(pillar);
            const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.5, 0.72), fallbackGlowMat);
            lamp.position.y = 1.5;
            group.add(lamp);
            const roof = new THREE.Mesh(new THREE.ConeGeometry(0.9, 0.45, 4), fallbackRoofMat);
            roof.rotation.y = Math.PI / 4;
            roof.position.y = 2.0;
            group.add(roof);
            return group;
        }
        const base = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.45, 0.95), fallbackStoneMat);
        base.position.y = 0.22;
        group.add(base);
        const slab = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.85, 0.3), fallbackStoneMat);
        slab.position.y = 1.4;
        group.add(slab);
        const cap = new THREE.Mesh(new THREE.SphereGeometry(0.26, 12, 8), fallbackGoldMat);
        cap.position.y = 2.42;
        group.add(cap);
        return group;
    }

    /** 创建一套模式地图：地面 Shader / 底座 / 倒锥岩体 / 金边环 / 占位掩体（GLB 就绪后统一替换）。 */
    function createArenaMap(mode: GameModeId): ArenaMap {
        const group = new THREE.Group();
        group.visible = false;
        const radius = arenaRadiusFor(mode);
        const teamMode = mode === "team4v4";

        const groundMat = new THREE.ShaderMaterial({
            vertexShader: GROUND_VERTEX,
            fragmentShader: GROUND_FRAGMENT,
            uniforms: {
                uBaseA: { value: new THREE.Color(PALETTE.groundA) },
                uBaseB: { value: new THREE.Color(PALETTE.groundB) },
                uLine: { value: new THREE.Color(PALETTE.groundLine) },
                uAccent: { value: new THREE.Color(teamMode ? 0xffe08a : PALETTE.groundAccent) },
                uTime: { value: 0 },
                uArenaRadius: { value: radius },
                uTeamMode: { value: teamMode ? 1 : 0 },
            },
        });
        const ground = new THREE.Mesh(new THREE.CircleGeometry(radius + 0.3, 96), groundMat);
        ground.rotation.x = -Math.PI / 2;
        group.add(ground);

        const baseMaterial = new THREE.MeshStandardMaterial({ color: PALETTE.base, roughness: 0.9, metalness: 0.05 });
        const base = new THREE.Mesh(new THREE.CylinderGeometry(radius + 0.7, radius - 1.5, 2.4, 72), baseMaterial);
        base.position.y = -1.26;
        group.add(base);

        const rockMaterial = new THREE.MeshStandardMaterial({ color: PALETTE.rock, roughness: 0.95, metalness: 0.0 });
        const rock = new THREE.Mesh(new THREE.ConeGeometry(radius - 2.0, 14, 12), rockMaterial);
        rock.rotation.x = Math.PI;
        rock.position.y = -9.4;
        group.add(rock);

        const edgeRing = new THREE.Mesh(
            new THREE.TorusGeometry(radius - 0.35, 0.14, 8, 96),
            new THREE.MeshStandardMaterial({ color: PALETTE.gold, roughness: 0.45, metalness: 0.35 })
        );
        edgeRing.rotation.x = Math.PI / 2;
        edgeRing.position.y = 0.07;
        group.add(edgeRing);

        const innerRing = new THREE.Mesh(
            new THREE.TorusGeometry(4.75, 0.07, 6, 48),
            new THREE.MeshStandardMaterial({ color: PALETTE.gold, roughness: 0.45, metalness: 0.35 })
        );
        innerRing.rotation.x = Math.PI / 2;
        innerRing.position.y = 0.04;
        group.add(innerRing);

        const propSlots: PropSlot[] = [];
        const movingRoots = new Map<string, THREE.Group>();
        for (const obstacle of obstaclesFor(mode)) {
            const root = new THREE.Group();
            root.position.set(obstacle.x, 0, obstacle.z);
            root.rotation.y = obstacle.kind === "stele" ? Math.atan2(-obstacle.x, -obstacle.z) : 0;
            root.scale.setScalar(PROP_VISUAL_SCALE[obstacle.kind]);
            root.add(createFallbackProp(obstacle.kind));
            group.add(root);
            propSlots.push({ kind: obstacle.kind, root });
            if (obstacle.motion) movingRoots.set(obstacle.id, root);
        }

        scene.add(group);
        return { mode, group, propSlots, movingRoots, groundMaterial: groundMat };
    }

    const arenaMaps: Record<GameModeId, ArenaMap> = {
        ffa: createArenaMap("ffa"),
        team4v4: createArenaMap("team4v4"),
    };

    // ---------- 共享基础材质 / 几何 ----------
    const blobShadowMaterial = new THREE.MeshBasicMaterial({
        color: PALETTE.blobShadow,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
    });
    const guardRingMaterial = new THREE.MeshBasicMaterial({
        color: 0x8ef5dc,
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
    });
    const guardGeometry = new THREE.TorusGeometry(0.78, 0.05, 6, 28);
    guardGeometry.rotateX(Math.PI / 2);
    const shadowGeometry = new THREE.CircleGeometry(0.85, 20);
    shadowGeometry.rotateX(-Math.PI / 2);

    const standardMaterials = new Map<number, THREE.MeshStandardMaterial>();
    function standardMat(color: number, emissive = 0x000000): THREE.MeshStandardMaterial {
        const key = color * 0x1000000 + emissive;
        let mat = standardMaterials.get(key);
        if (!mat) {
            mat = new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity: emissive ? 0.7 : 0, roughness: 0.7, metalness: 0.05 });
            standardMaterials.set(key, mat);
        }
        return mat;
    }

    /** 程序化占位修士（GLB 未就绪 / 加载失败时使用）。 */
    function createFallbackCharacterRig(colorIndex: number): CharacterRig {
        const palette = paletteOf(colorIndex);
        const root = new THREE.Group();
        const robeMat = standardMat(palette.base, palette.shadow);

        const body = new THREE.Mesh(new THREE.SphereGeometry(0.36, 14, 10), robeMat);
        body.position.y = 1.0;
        body.scale.set(1, 1.05, 0.85);
        root.add(body);

        const head = new THREE.Mesh(new THREE.SphereGeometry(0.36, 14, 10), standardMat(0xffe7c8));
        head.position.y = 1.56;
        root.add(head);

        const bun = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), standardMat(0x3a2a22));
        bun.position.set(0, 2.02, 0.06);
        root.add(bun);

        for (const side of [-1, 1]) {
            const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.16, 0.5, 8), standardMat(0x163842));
            leg.position.set(side * 0.18, 0.3, 0);
            root.add(leg);
            const arm = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), robeMat);
            arm.position.set(side * 0.46, 1.04, 0.05);
            root.add(arm);
        }

        const floatSword = new THREE.Group();
        floatSword.position.set(-0.82, 1.2, 0.22);
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.95), standardMat(palette.base, palette.base));
        blade.position.z = 0.42;
        floatSword.add(blade);
        const guard = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.08, 0.08), standardMat(0xd9a84e));
        floatSword.add(guard);
        const grip = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, 0.25), standardMat(0x163842));
        grip.position.z = -0.17;
        floatSword.add(grip);
        root.add(floatSword);

        const guardRing = new THREE.Mesh(guardGeometry, guardRingMaterial);
        guardRing.position.y = 0.09;
        guardRing.visible = false;
        root.add(guardRing);

        const shadow = new THREE.Mesh(shadowGeometry, blobShadowMaterial);
        shadow.position.y = 0.03;
        shadow.visible = false;
        scene.add(shadow);
        root.visible = false;
        scene.add(root);

        return { root, floatSword, guardRing, shadow };
    }

    let characters: CharacterRig[] = [];
    for (let i = 0; i < PLAYER_PALETTES.length; i += 1) characters.push(createFallbackCharacterRig(i));

    // ---------- 飞行物实例池 ----------
    const yAxis = new THREE.Vector3(0, 1, 0); // GLB 模型长轴（剑 / 符沿 +Y 竖起）

    // 主攻剑气：新月形斩击波（亮核 + 外层加色光晕），不再用球体 / 兵刃模型表现
    const swordQiGeometry = createSwordQiGeometry(0.5, 0.16, 2.5, 18);
    const swordQiCore = new THREE.InstancedMesh(
        swordQiGeometry,
        new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }),
        MAX_BULLETS
    );
    swordQiCore.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    swordQiCore.count = 0;
    swordQiCore.frustumCulled = false;
    scene.add(swordQiCore);

    const swordQiGlow = new THREE.InstancedMesh(
        swordQiGeometry,
        new THREE.MeshBasicMaterial({
            color: 0xffffff,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.4,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
        }),
        MAX_BULLETS
    );
    swordQiGlow.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    swordQiGlow.count = 0;
    swordQiGlow.frustumCulled = false;
    scene.add(swordQiGlow);

    const talismanFallbackGeometry = new THREE.BoxGeometry(0.5, 0.9, 0.08);
    const fallbackTalismanMesh = new THREE.InstancedMesh(
        talismanFallbackGeometry,
        new THREE.MeshBasicMaterial({ color: 0xffd76a }),
        MAX_BULLETS
    );
    fallbackTalismanMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    fallbackTalismanMesh.count = 0;
    fallbackTalismanMesh.frustumCulled = false;
    scene.add(fallbackTalismanMesh);

    const haloGeometry = new THREE.OctahedronGeometry(0.35, 1);
    const haloMesh = new THREE.InstancedMesh(
        haloGeometry,
        new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.3,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
        }),
        MAX_BULLETS
    );
    haloMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    haloMesh.count = 0;
    haloMesh.frustumCulled = false;
    scene.add(haloMesh);

    let talismanParts: THREE.InstancedMesh[] | null = null;

    // ---------- 火花池 ----------
    const sparkGeometry = new THREE.OctahedronGeometry(SPARK_SIZE, 0);
    const sparkMesh = new THREE.InstancedMesh(sparkGeometry, new THREE.MeshBasicMaterial({ color: 0xffffff }), MAX_SPARKS);
    sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    sparkMesh.count = 0;
    sparkMesh.frustumCulled = false;
    scene.add(sparkMesh);

    // ---------- 符箓爆炸冲击波 / 天雷光柱池 ----------
    const ringGeometry = new THREE.TorusGeometry(1, 0.08, 6, 40);
    ringGeometry.rotateX(Math.PI / 2);
    const shockwaveMesh = new THREE.InstancedMesh(
        ringGeometry,
        new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.72,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
        }),
        MAX_SHOCKWAVES
    );
    shockwaveMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    shockwaveMesh.count = 0;
    shockwaveMesh.frustumCulled = false;
    scene.add(shockwaveMesh);

    const boltGeometry = new THREE.CylinderGeometry(0.22, 0.4, 1, 6);
    const boltMesh = new THREE.InstancedMesh(
        boltGeometry,
        new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.8,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
        }),
        MAX_SHOCKWAVES
    );
    boltMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    boltMesh.count = 0;
    boltMesh.frustumCulled = false;
    scene.add(boltMesh);

    // ---------- 五行灵器地面区域池（圆盘 + 外环） ----------
    const zoneDiscGeometry = new THREE.CylinderGeometry(1, 1, 0.04, 28);
    const zoneDiscMesh = new THREE.InstancedMesh(
        zoneDiscGeometry,
        new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.26,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
        }),
        MAX_ZONES
    );
    zoneDiscMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    zoneDiscMesh.count = 0;
    zoneDiscMesh.frustumCulled = false;
    scene.add(zoneDiscMesh);

    const zoneRingGeometry = new THREE.TorusGeometry(1, 0.045, 6, 40);
    zoneRingGeometry.rotateX(Math.PI / 2);
    const zoneRingMesh = new THREE.InstancedMesh(
        zoneRingGeometry,
        new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.72,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
        }),
        MAX_ZONES
    );
    zoneRingMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    zoneRingMesh.count = 0;
    zoneRingMesh.frustumCulled = false;
    scene.add(zoneRingMesh);

    const ZONE_COLORS: Record<ZoneKind, number> = {
        vines: SPIRITS.wood.color,
        ice: SPIRITS.water.color,
        fire: SPIRITS.fire.color,
        swordArray: SPIRITS.metal.color,
        rockfall: SPIRITS.earth.color,
    };

    // 复用临时对象，避免每帧 new
    const dummy = new THREE.Object3D();
    const tempColor = new THREE.Color();
    const BRIGHT_WHITE = new THREE.Color(0xffffff);
    const tempDir = new THREE.Vector3();
    const tempQuat = new THREE.Quaternion();
    const spinQuat = new THREE.Quaternion();
    const worldUp = new THREE.Vector3(0, 1, 0);
    const qiUp = new THREE.Vector3();
    const qiRight = new THREE.Vector3();
    const qiBasis = new THREE.Matrix4();
    const projectVector = new THREE.Vector3();

    let viewWidth = 1;
    let viewHeight = 1;
    let visualClock = 0;
    let disposed = false;

    // ---------- GLB 资源加载与替换 ----------
    const loader = new GLTFLoader();

    function loadGlbAsset(name: string): Promise<MergedAsset | null> {
        return new Promise((resolve) => {
            loader.load(
                `${MODEL_BASE}${name}.glb`,
                (gltf) => {
                    try {
                        resolve(mergeByMaterial(gltf.scene, toonGradient));
                    } catch (error) {
                        console.warn(`[scene] 模型合并失败，保留程序化占位：${name}`, error);
                        resolve(null);
                    }
                },
                undefined,
                (error) => {
                    console.warn(`[scene] 模型加载失败，保留程序化占位：${name}`, error);
                    resolve(null);
                }
            );
        });
    }

    /** 用 GLB 模型替换两种模式地图中某一类掩体的全部占位（缩放由 PROP_VISUAL_SCALE 统一给出）。 */
    function replaceProps(kind: ObstacleKind, template: THREE.Group): void {
        const scale = PROP_VISUAL_SCALE[kind];
        for (const map of Object.values(arenaMaps)) {
            for (const slot of map.propSlots) {
                if (slot.kind !== kind) continue;
                slot.root.clear();
                const model = template.clone(true);
                addOutlineGroup(model, propOutlineMaterial, true);
                slot.root.add(model);
                slot.root.scale.setScalar(scale);
            }
        }
    }

    /** 用合并后的资产创建一组实例化网格（整体包围盒居中，供符箓飞行物使用）。 */
    function buildInstancedParts(
        asset: MergedAsset,
        materialFactory: (source: THREE.MeshToonMaterial) => THREE.Material
    ): THREE.InstancedMesh[] {
        const box = new THREE.Box3();
        asset.group.updateMatrixWorld(true);
        asset.group.traverse((obj) => {
            const mesh = obj as THREE.Mesh;
            if (!mesh.isMesh) return;
            mesh.geometry.computeBoundingBox();
            if (mesh.geometry.boundingBox) {
                const partBox = mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
                box.union(partBox);
            }
        });
        const center = box.getCenter(new THREE.Vector3());
        const parts: THREE.InstancedMesh[] = [];
        asset.group.traverse((obj) => {
            const mesh = obj as THREE.Mesh;
            if (!mesh.isMesh) return;
            const geom = mesh.geometry.clone();
            geom.applyMatrix4(mesh.matrixWorld);
            geom.translate(-center.x, -center.y, -center.z);
            const material = materialFactory(mesh.material as THREE.MeshToonMaterial);
            const inst = new THREE.InstancedMesh(geom, material, MAX_BULLETS);
            inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
            inst.count = 0;
            inst.frustumCulled = false;
            scene.add(inst);
            parts.push(inst);
        });
        return parts;
    }

    /** 用 GLB 模板生成某套配色的修士模型（材质按名字把 robe / jade 染成玩家色）。 */
    function createGlbCharacterRig(
        colorIndex: number,
        cultivator: MergedAsset,
        sword: MergedAsset
    ): CharacterRig {
        const palette = paletteOf(colorIndex);
        const root = new THREE.Group();
        const model = cultivator.group.clone(true);

        const tintCache = new Map<string, THREE.MeshToonMaterial>();
        const tinted = (name: string): THREE.MeshToonMaterial => {
            const cached = tintCache.get(name);
            if (cached) return cached;
            const source = cultivator.materialByName.get(name);
            if (!source) throw new Error(`cultivator 缺少材质：${name}`);
            const mat = source.clone();
            if (name === "robe") {
                mat.color.setHex(palette.base);
                mat.emissive.setHex(palette.shadow);
                mat.emissiveIntensity = 0.22;
            } else if (name === "jade") {
                mat.color.setHex(palette.base);
                mat.emissive.setHex(palette.base);
                mat.emissiveIntensity = 0.75;
            }
            tintCache.set(name, mat);
            return mat;
        };

        model.traverse((obj) => {
            const mesh = obj as THREE.Mesh;
            if (!mesh.isMesh) return;
            const srcMat = mesh.material as THREE.MeshToonMaterial;
            mesh.material = tinted(srcMat.name);
        });
        addOutlineGroup(model, charOutlineMaterial, true);
        model.scale.setScalar(0.82);
        root.add(model);

        // 漂浮的本命飞剑（挂在角色右侧，斜向上指向前方）
        const floatSword = new THREE.Group();
        floatSword.position.set(-0.82, 1.2, 0.22);
        const swordModel = sword.group.clone(true);
        const swordTintCache = new Map<string, THREE.MeshToonMaterial>();
        swordModel.traverse((obj) => {
            const mesh = obj as THREE.Mesh;
            if (!mesh.isMesh) return;
            const srcMat = mesh.material as THREE.MeshToonMaterial;
            if (srcMat.name === "jade" || srcMat.name === "jade_core" || srcMat.name === "gem") {
                let mat = swordTintCache.get(srcMat.name);
                if (!mat) {
                    const source = sword.materialByName.get(srcMat.name);
                    if (!source) throw new Error(`sword 缺少材质：${srcMat.name}`);
                    mat = source.clone();
                    mat.color.setHex(palette.base);
                    mat.emissive.setHex(palette.base);
                    mat.emissiveIntensity = 0.75;
                    swordTintCache.set(srcMat.name, mat);
                }
                mesh.material = mat;
            }
        });
        swordModel.rotation.x = Math.PI / 2; // 剑身从 +Y 转为水平指向 +Z
        swordModel.scale.setScalar(0.46);
        floatSword.add(swordModel);
        root.add(floatSword);

        const guardRing = new THREE.Mesh(guardGeometry, guardRingMaterial);
        guardRing.position.y = 0.09;
        guardRing.visible = false;
        root.add(guardRing);

        const shadow = new THREE.Mesh(shadowGeometry, blobShadowMaterial);
        shadow.position.y = 0.03;
        shadow.visible = false;
        scene.add(shadow);
        root.visible = false;
        scene.add(root);

        return { root, floatSword, guardRing, shadow };
    }

    /** 加载全部 GLB；任何一项失败都保留对应程序化占位，不影响可玩性。 */
    async function loadAssets(): Promise<void> {
        const [pagoda, lantern, stele, cultivator, sword, talisman] = await Promise.all([
            loadGlbAsset("pagoda"),
            loadGlbAsset("lantern"),
            loadGlbAsset("stele"),
            loadGlbAsset("cultivator"),
            loadGlbAsset("sword"),
            loadGlbAsset("talisman"),
        ]);
        if (disposed) return;

        if (pagoda) replaceProps("pagoda", pagoda.group);
        if (lantern) replaceProps("lantern", lantern.group);
        if (stele) replaceProps("stele", stele.group);

        if (cultivator && sword) {
            for (const rig of characters) {
                scene.remove(rig.root);
                scene.remove(rig.shadow);
            }
            const nextRigs: CharacterRig[] = [];
            for (let i = 0; i < PLAYER_PALETTES.length; i += 1) {
                nextRigs.push(createGlbCharacterRig(i, cultivator, sword));
            }
            characters = nextRigs;
        }

        if (talisman) {
            talismanParts = buildInstancedParts(
                talisman,
                (source) => new THREE.MeshBasicMaterial({ color: source.color.clone() })
            );
        }
    }

    void loadAssets();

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
        camera.updateMatrixWorld();
        sky.position.copy(camera.position);

        // 切换当前模式对应的地图（自由混战 / 4v4 四象对阵）
        const activeMap = arenaMaps[vm.mode] ?? arenaMaps.ffa;
        for (const map of Object.values(arenaMaps)) map.group.visible = map === activeMap;
        activeMap.groundMaterial.uniforms.uTime.value = vm.time;

        // 移动掩体（巡游石灯 / 滑动石碑）与内核碰撞、子弹、视线使用同一时间轴位姿
        for (const obstacle of vm.movingObstacles) {
            const root = activeMap.movingRoots.get(obstacle.id);
            if (root) root.position.set(obstacle.x, 0, obstacle.z);
        }

        updateCharacters(vm);
        updateBullets(vm);
        updateSparks(vm);
        updateShockwaves(vm);
        updateZones(vm);

        renderer.render(scene, camera);
    }

    function updateCharacters(vm: ViewModel): void {
        for (const rig of characters) {
            rig.root.visible = false;
            rig.shadow.visible = false;
        }

        for (const player of vm.players) {
            const rig = characters[player.colorIndex % characters.length];
            if (!rig) continue;
            // 仅阵亡玩家跳过渲染（掩体遮挡不再隐藏角色），模型、阴影与护体环始终显示
            if (!player.alive) continue;

            rig.root.visible = true;
            rig.shadow.visible = true;

            const bob = Math.sin(vm.time * 3.4 + player.colorIndex * 1.3) * 0.025;
            rig.root.position.set(player.x, player.dashTime > 0 ? 0.1 : bob, player.z);
            rig.root.rotation.y = player.yaw;
            rig.root.rotation.x = player.dashTime > 0 ? 0.2 : 0;

            rig.floatSword.position.set(-0.82, 1.2 + Math.sin(vm.time * 4 + player.colorIndex) * 0.05, 0.22);
            rig.floatSword.rotation.set(-player.pitch - 0.4, 0, 0);

            rig.shadow.position.set(player.x, 0.03, player.z);

            const guarded = player.spawnGuard > 0;
            rig.guardRing.visible = guarded;
            if (guarded) {
                const pulse = 1 + Math.sin(vm.time * 9 + player.colorIndex) * 0.06;
                rig.guardRing.scale.setScalar(pulse);
            }
        }
    }

    function updateBullets(vm: ViewModel): void {
        let swordCount = 0;
        let talismanCount = 0;

        for (const bullet of vm.bullets) {
            const speed = Math.max(Math.hypot(bullet.vx, bullet.vy, bullet.vz), 0.001);
            tempDir.set(bullet.vx / speed, bullet.vy / speed, bullet.vz / speed);

            if (bullet.kind === "sword") {
                // 剑气：新月在本地 XY 平面内、弧顶朝 +X；把 +X 对齐飞行方向，横向铺开且弧顶指向射出的方向
                qiUp.copy(worldUp).addScaledVector(tempDir, -worldUp.dot(tempDir));
                if (qiUp.lengthSq() < 1e-4) qiUp.set(0, 0, 1); // 极端竖直射击兜底
                qiUp.normalize();
                qiRight.crossVectors(qiUp, tempDir).normalize(); // 本地 +Y = 法线 × 弧顶方向
                qiBasis.makeBasis(tempDir, qiRight, qiUp);
                tempQuat.setFromRotationMatrix(qiBasis);
                dummy.position.set(bullet.x, bullet.y, bullet.z);
                dummy.quaternion.copy(tempQuat);
                const qiScale = bullet.scale > 0 ? bullet.scale : 0.94;
                dummy.scale.setScalar(qiScale);
                dummy.updateMatrix();
                swordQiCore.setMatrixAt(swordCount, dummy.matrix);
                tempColor.setHex(bullet.baseColor);
                tempColor.lerp(BRIGHT_WHITE, 0.35);
                swordQiCore.setColorAt(swordCount, tempColor);

                dummy.scale.setScalar(qiScale * 1.55);
                dummy.updateMatrix();
                swordQiGlow.setMatrixAt(swordCount, dummy.matrix);
                tempColor.setHex(bullet.baseColor);
                swordQiGlow.setColorAt(swordCount, tempColor);
                swordCount += 1;
                continue;
            }

            // 符箓：GLB 模板实例（未就绪时用程序化纸符占位）
            tempQuat.setFromUnitVectors(yAxis, tempDir);
            spinQuat.setFromAxisAngle(yAxis, vm.time * 9 + bullet.id);
            tempQuat.multiply(spinQuat);
            dummy.position.set(bullet.x, bullet.y, bullet.z);
            dummy.quaternion.copy(tempQuat);
            dummy.scale.setScalar(0.58);
            dummy.updateMatrix();
            if (talismanParts) {
                for (const part of talismanParts) part.setMatrixAt(talismanCount, dummy.matrix);
            } else {
                fallbackTalismanMesh.setMatrixAt(talismanCount, dummy.matrix);
            }

            // 符箓周围的加色光晕（脉动）
            const pulse = 1.1 + Math.sin(vm.time * 14 + bullet.id) * 0.18;
            dummy.position.set(bullet.x, bullet.y, bullet.z);
            dummy.quaternion.identity();
            dummy.scale.set(pulse, pulse, pulse);
            dummy.updateMatrix();
            haloMesh.setMatrixAt(talismanCount, dummy.matrix);
            tempColor.setHex(bullet.baseColor);
            haloMesh.setColorAt(talismanCount, tempColor);
            talismanCount += 1;
        }

        swordQiCore.count = swordCount;
        swordQiGlow.count = swordCount;
        swordQiCore.instanceMatrix.needsUpdate = true;
        swordQiGlow.instanceMatrix.needsUpdate = true;
        if (swordCount > 0) {
            if (swordQiCore.instanceColor) swordQiCore.instanceColor.needsUpdate = true;
            if (swordQiGlow.instanceColor) swordQiGlow.instanceColor.needsUpdate = true;
        }

        if (talismanParts) {
            for (const part of talismanParts) {
                part.count = talismanCount;
                part.instanceMatrix.needsUpdate = true;
            }
            fallbackTalismanMesh.count = 0;
        } else {
            fallbackTalismanMesh.count = talismanCount;
            fallbackTalismanMesh.instanceMatrix.needsUpdate = true;
        }

        haloMesh.count = talismanCount;
        haloMesh.instanceMatrix.needsUpdate = true;
        if (talismanCount > 0 && haloMesh.instanceColor) haloMesh.instanceColor.needsUpdate = true;
    }

    function updateSparks(vm: ViewModel): void {
        const count = Math.min(vm.sparks.length, MAX_SPARKS);
        for (let i = 0; i < count; i += 1) {
            const spark = vm.sparks[i];
            const fade = Math.max(spark.life / SPARK_LIFE, 0);
            dummy.position.set(spark.x, spark.y, spark.z);
            dummy.rotation.set(visualClock * 2 + i, visualClock * 1.5, 0);
            dummy.scale.setScalar(0.4 + fade * 1.0);
            dummy.updateMatrix();
            sparkMesh.setMatrixAt(i, dummy.matrix);
            tempColor.setHex(spark.color);
            sparkMesh.setColorAt(i, tempColor);
        }
        sparkMesh.count = count;
        sparkMesh.instanceMatrix.needsUpdate = true;
        if (count > 0 && sparkMesh.instanceColor) sparkMesh.instanceColor.needsUpdate = true;
    }

    function updateShockwaves(vm: ViewModel): void {
        let waveCount = 0;
        let boltCount = 0;
        for (const wave of vm.shockwaves) {
            const progress = Math.min(1, Math.max(0, 1 - wave.life / wave.maxLife));
            const ease = 1 - (1 - progress) * (1 - progress);
            const scale = wave.radius * (0.25 + 0.75 * ease);
            dummy.position.set(wave.x, 0.12, wave.z);
            dummy.quaternion.identity();
            dummy.scale.set(scale, 1, scale);
            dummy.updateMatrix();
            shockwaveMesh.setMatrixAt(waveCount, dummy.matrix);
            tempColor.setHex(wave.color);
            shockwaveMesh.setColorAt(waveCount, tempColor);
            waveCount += 1;

            if (wave.kind === "thunder") {
                const flicker = 1 + Math.sin(vm.time * 70 + wave.x) * 0.16;
                dummy.position.set(wave.x, 9, wave.z);
                dummy.quaternion.identity();
                dummy.scale.set(flicker, 18, flicker);
                dummy.updateMatrix();
                boltMesh.setMatrixAt(boltCount, dummy.matrix);
                tempColor.setHex(0xb596ff);
                boltMesh.setColorAt(boltCount, tempColor);
                boltCount += 1;
            }
        }
        shockwaveMesh.count = waveCount;
        shockwaveMesh.instanceMatrix.needsUpdate = true;
        if (waveCount > 0 && shockwaveMesh.instanceColor) shockwaveMesh.instanceColor.needsUpdate = true;
        boltMesh.count = boltCount;
        boltMesh.instanceMatrix.needsUpdate = true;
        if (boltCount > 0 && boltMesh.instanceColor) boltMesh.instanceColor.needsUpdate = true;
    }

    /** 绘制五行灵器地面区域：半透明发光圆盘 + 外环；落石预警随倒计时收缩闪烁。 */
    function updateZones(vm: ViewModel): void {
        let count = 0;
        for (const zone of vm.zones) {
            if (count >= MAX_ZONES) break;
            const color = ZONE_COLORS[zone.kind] ?? 0xffffff;
            const lifeRatio = zone.maxLife > 0 ? Math.max(0, Math.min(1, zone.life / zone.maxLife)) : 0;
            const isRockfall = zone.kind === "rockfall";
            const fade = isRockfall
                ? 0.55 + 0.45 * Math.abs(Math.sin(vm.time * 12 + zone.id))
                : Math.max(0.25, Math.min(1, 0.35 + lifeRatio * 0.65));
            const ringScale = isRockfall ? zone.radius * (0.55 + 0.45 * lifeRatio) : zone.radius;

            dummy.position.set(zone.x, 0.06, zone.z);
            dummy.quaternion.identity();
            dummy.scale.set(zone.radius, 1, zone.radius);
            dummy.updateMatrix();
            zoneDiscMesh.setMatrixAt(count, dummy.matrix);
            tempColor.setHex(color).multiplyScalar(fade * 0.8);
            zoneDiscMesh.setColorAt(count, tempColor);

            dummy.position.set(zone.x, 0.11, zone.z);
            dummy.scale.set(ringScale, 1, ringScale);
            dummy.updateMatrix();
            zoneRingMesh.setMatrixAt(count, dummy.matrix);
            tempColor.setHex(color).multiplyScalar(Math.min(1, 0.45 + fade * 0.55));
            zoneRingMesh.setColorAt(count, tempColor);
            count += 1;
        }
        zoneDiscMesh.count = count;
        zoneRingMesh.count = count;
        zoneDiscMesh.instanceMatrix.needsUpdate = true;
        zoneRingMesh.instanceMatrix.needsUpdate = true;
        if (count > 0) {
            if (zoneDiscMesh.instanceColor) zoneDiscMesh.instanceColor.needsUpdate = true;
            if (zoneRingMesh.instanceColor) zoneRingMesh.instanceColor.needsUpdate = true;
        }
    }

    function project(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
        projectVector.set(x, y, z);
        projectVector.project(camera);
        const screenX = (projectVector.x * 0.5 + 0.5) * viewWidth;
        const screenY = (-projectVector.y * 0.5 + 0.5) * viewHeight;
        const visible =
            projectVector.z > -1 &&
            projectVector.z < 1 &&
            screenX > -100 &&
            screenX < viewWidth + 100 &&
            screenY > -100 &&
            screenY < viewHeight + 100;
        return { x: screenX, y: screenY, visible };
    }

    function dispose(): void {
        disposed = true;
        scene.traverse((object) => {
            const mesh = object as THREE.Mesh;
            if (mesh.geometry) mesh.geometry.dispose();
        });
        renderer.dispose();
    }

    return { resize, render, project, dispose };
}

/**
 * 生成新月形剑气平面几何体（XY 平面，法线 +Z，整体居中）。
 * 弧带中心线半径 radius，两端按 sin 曲线收尖（半厚 maxHalfThickness），共 span 弧度；
 * 双层复用同一几何体：亮核小尺寸、外层光晕放大并叠加加色混合。
 */
function createSwordQiGeometry(
    radius: number,
    maxHalfThickness: number,
    span: number,
    segments: number
): THREE.BufferGeometry {
    const positions: number[] = [];
    const indices: number[] = [];
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (let i = 0; i <= segments; i += 1) {
        const t = i / segments;
        const angle = -span / 2 + span * t;
        const taper = Math.pow(Math.sin(Math.PI * t), 0.75);
        const half = Math.max(0.012, maxHalfThickness * taper);
        const outerR = radius + half;
        const innerR = Math.max(0.01, radius - half);
        const ox = Math.cos(angle) * outerR;
        const oy = Math.sin(angle) * outerR;
        const ix = Math.cos(angle) * innerR;
        const iy = Math.sin(angle) * innerR;
        positions.push(ox, oy, 0, ix, iy, 0);
        minX = Math.min(minX, ox, ix);
        maxX = Math.max(maxX, ox, ix);
        minY = Math.min(minY, oy, iy);
        maxY = Math.max(maxY, oy, iy);
    }

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    for (let i = 0; i < positions.length; i += 3) {
        positions[i] -= cx;
        positions[i + 1] -= cy;
    }

    for (let i = 0; i < segments; i += 1) {
        const outer = i * 2;
        const inner = i * 2 + 1;
        const nextOuter = (i + 1) * 2;
        const nextInner = (i + 1) * 2 + 1;
        indices.push(outer, nextOuter, inner, inner, nextOuter, nextInner);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
}

/** 把 present 算好的相机姿态搬到 three 的相机上（这里不重算角度，只应用 FOV）。 */
function applyCamera(camera: THREE.PerspectiveCamera, vm: ViewModel): void {
    camera.position.set(vm.camera.position.x, vm.camera.position.y, vm.camera.position.z);
    camera.lookAt(vm.camera.target.x, vm.camera.target.y, vm.camera.target.z);
    if (Math.abs(camera.fov - vm.camera.fov) > 0.01) {
        camera.fov = vm.camera.fov;
        camera.updateProjectionMatrix();
    }
}
