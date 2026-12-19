/**
 * render · 3D 场景（卡通第三人称射击）
 *
 * 定位：五层架构里唯一 import three、唯一写 GLSL 的地方（TEMPLATE-SPEC §3）。
 *       职责只有"把 ViewModel 摆到场景里并渲染"，不含任何规则计算：
 *       位置、朝向、相机姿态、子弹插值全部由 present 算好。
 *
 * 美术要素：
 *   - 赛璐璐三阶明暗 Toon 材质 + 反壳描边 + 硬边高光 + 边缘光（沿用卡通沙盘取向）
 *   - 卡通渐变天空 + 太阳圆盘 + 云团
 *   - 程序化圆形能量竞技场：色块 / 拼缝 / 中心徽记 / 外圈亮边（Shader）
 *   - 掩体：中心能量塔 + 4 个低箱 + 4 根立柱（与 kernel/config.ts 的 OBSTACLES 共用数据）
 *   - Q 版能量射手：大头小身 + 夸张能量枪，8 套配色
 *   - 能量弹：InstancedMesh 弹体 + 拉伸光晕尾迹；火花池固定容量 InstancedMesh
 *
 * 输入：
 *   createScene(canvas)         创建渲染器与场景
 *   scene.render(vm, dt)        每帧应用视图数据
 *   scene.project(x, y, z)      世界坐标 → 屏幕像素（HUD 姓名牌用）
 *   scene.resize(width, height) 画布尺寸变化
 *
 * 副作用：持有 WebGL 上下文与 GPU 资源；dispose() 释放。
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { ARENA_RADIUS, BOLT, MAX_BULLETS, OBSTACLES } from "../kernel/index.ts";
import {
    MAX_SPARKS,
    PLAYER_PALETTES,
    SPARK_LIFE,
    SPARK_SIZE,
    type ViewModel,
} from "../present/presenter.ts";
import { MAX_PIXEL_RATIO, PALETTE, RIM_COLOR } from "./palette.ts";

/** 场景句柄：client 只依赖这四个成员。 */
export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel, dt: number): void;
    /** 世界坐标 → 屏幕像素坐标（与画布 CSS 像素一致）。 */
    project(x: number, y: number, z: number): { x: number; y: number; visible: boolean };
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

    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 反壳描边顶点：沿视空间法线外扩，厚度不随距离剧烈变化。 */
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

/** 天空穹顶：局部方向即世界方向（穹顶跟随相机平移）。 */
const SKY_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** 天空片元：地平线暖光 → 中空浅蓝 → 天顶深蓝，加一个卡通太阳圆盘。 */
const SKY_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec3 uTop;
uniform vec3 uMid;
uniform vec3 uBottom;
uniform vec3 uSunDir;
varying vec3 vDir;

void main() {
    float h = vDir.y;
    vec3 color = mix(uBottom, uMid, smoothstep(-0.08, 0.22, h));
    color = mix(color, uTop, smoothstep(0.22, 0.85, h));
    float sun = smoothstep(0.992, 0.996, dot(normalize(vDir), normalize(uSunDir)));
    color = mix(color, vec3(1.0, 0.96, 0.78), sun);
    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 竞技场地面：世界坐标传片元，画极坐标拼缝 / 色带 / 中心徽记 / 外圈亮边。 */
const GROUND_VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const GROUND_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec3 uBaseA;
uniform vec3 uBaseB;
uniform vec3 uLine;
uniform vec3 uAccent;
uniform float uTime;
varying vec3 vWorld;

void main() {
    vec2 p = vWorld.xz;
    float r = length(p);
    float ang = atan(p.y, p.x);

    // 7 单位宽的同心环带交替色块（环线少一点，远处不闪）
    float ringCoord = r / 7.0;
    float band = step(0.5, fract(ringCoord * 0.5));
    vec3 color = mix(uBaseA, uBaseB, band);

    // 同心缝线
    float ringDist = min(fract(ringCoord), 1.0 - fract(ringCoord));
    float ringLine = 1.0 - smoothstep(0.0, 0.05, ringDist);

    // 8 道放射缝线（中心徽记内不画）
    float sector = ang / (6.2831853 / 8.0);
    float sectorDist = min(fract(sector), 1.0 - fract(sector));
    float spoke = (1.0 - smoothstep(0.0, 0.04, sectorDist)) * smoothstep(4.2, 5.2, r);

    color = mix(color, uLine, max(ringLine, spoke) * 0.85);

    // 中心徽记：内圈 + 两道金环
    float emblemRing = 1.0 - smoothstep(0.05, 0.10, abs(r - 2.7));
    float emblemRing2 = 1.0 - smoothstep(0.04, 0.08, abs(r - 3.2));
    color = mix(color, uAccent, max(emblemRing, emblemRing2) * 0.8);
    if (r < 4.2) color = mix(color, uBaseB * 0.82, 0.55);

    // 外圈金色亮边
    float edge = smoothstep(27.0, 27.5, r);
    color = mix(color, uAccent, edge);

    // 极淡的能量脉冲从中心向外扩散
    float pulse = smoothstep(0.72, 0.78, sin(r * 0.55 - uTime * 2.4) * 0.5 + 0.5);
    color = mix(color, uAccent, pulse * 0.05 * smoothstep(4.2, 8.0, r));

    color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 创建卡通材质。 */
function createToonMaterial(
    base: number,
    shadow: number,
    options: { specular?: number; rimStrength?: number } = {}
): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: TOON_VERTEX,
        fragmentShader: TOON_FRAGMENT,
        uniforms: {
            uBase: { value: new THREE.Color(base) },
            uShadow: { value: new THREE.Color(shadow) },
            uRim: { value: new THREE.Color(RIM_COLOR) },
            uLightDir: { value: new THREE.Vector3(PALETTE.sunDir.x, PALETTE.sunDir.y, PALETTE.sunDir.z) },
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

/** 一名玩家在场景里的模型句柄。 */
interface CharacterRig {
    root: THREE.Group;
    gun: THREE.Group;
    guardRing: THREE.Mesh;
    shadow: THREE.Mesh;
}

/** 创建渲染器与场景。所有几何体一次性建好，运行期只改 transform / 实例矩阵。 */
export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer.toneMapping = THREE.NoToneMapping;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(PALETTE.skyMid);
    const camera = new THREE.PerspectiveCamera(64, 1, 0.1, 320);

    // 共享描边材质：所有物体共用一档
    const outlineMaterial = createOutlineMaterial(0.045);
    function addOutline(mesh: THREE.Mesh, thickness?: number): void {
        const material = thickness === undefined ? outlineMaterial : createOutlineMaterial(thickness);
        const outline = new THREE.Mesh(mesh.geometry, material);
        outline.renderOrder = -1;
        mesh.add(outline);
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
    const sky = new THREE.Mesh(new THREE.SphereGeometry(160, 32, 16), skyMaterial);
    sky.frustumCulled = false;
    scene.add(sky);

    // ---------- 竞技场地面（Shader） ----------
    const groundMaterial = new THREE.ShaderMaterial({
        vertexShader: GROUND_VERTEX,
        fragmentShader: GROUND_FRAGMENT,
        uniforms: {
            uBaseA: { value: new THREE.Color(PALETTE.groundA) },
            uBaseB: { value: new THREE.Color(PALETTE.groundB) },
            uLine: { value: new THREE.Color(PALETTE.groundLine) },
            uAccent: { value: new THREE.Color(PALETTE.groundAccent) },
            uTime: { value: 0 },
        },
    });
    const groundGeometry = new THREE.CircleGeometry(ARENA_RADIUS + 0.3, 96);
    const ground = new THREE.Mesh(groundGeometry, groundMaterial);
    ground.rotation.x = -Math.PI / 2;
    scene.add(ground);

    // 浮空平台底座 + 描边
    const baseGeometry = new THREE.CylinderGeometry(ARENA_RADIUS + 0.7, ARENA_RADIUS - 2.0, 2.2, 72);
    const baseMaterial = createToonMaterial(PALETTE.base, PALETTE.baseShadow, { rimStrength: 0.12 });
    // 底座顶面略低于地面（y=-0.06），避免与地面圆盘共面产生 Z-fighting
    const base = new THREE.Mesh(baseGeometry, baseMaterial);
    base.position.y = -1.16;
    scene.add(base);
    const baseOutline = new THREE.Mesh(baseGeometry, outlineMaterial);
    baseOutline.position.y = -1.16;
    scene.add(baseOutline);

    // 外圈金色亮边
    const edgeRing = new THREE.Mesh(
        new THREE.TorusGeometry(ARENA_RADIUS - 0.35, 0.11, 8, 96),
        new THREE.MeshBasicMaterial({ color: PALETTE.groundAccent })
    );
    edgeRing.rotation.x = Math.PI / 2;
    edgeRing.position.y = 0.06;
    scene.add(edgeRing);

    // ---------- 云团（远景装饰，低模球拼装） ----------
    const cloudMaterial = createToonMaterial(0xffffff, 0xcfe2ff, { rimStrength: 0.05 });
    const cloudGeometry = new THREE.SphereGeometry(1, 14, 10);
    const cloudSpecs: Array<{ angle: number; radius: number; y: number; scale: number }> = [
        { angle: 0.3, radius: 62, y: -6, scale: 5.5 },
        { angle: 1.15, radius: 58, y: -3, scale: 4.2 },
        { angle: 2.0, radius: 66, y: -8, scale: 6.4 },
        { angle: 2.85, radius: 60, y: -4, scale: 4.8 },
        { angle: 3.65, radius: 64, y: -7, scale: 5.8 },
        { angle: 4.5, radius: 57, y: -2.5, scale: 4.4 },
        { angle: 5.3, radius: 65, y: -8, scale: 6.2 },
        { angle: 6.0, radius: 61, y: -5, scale: 5.0 },
    ];
    for (const spec of cloudSpecs) {
        const cloud = new THREE.Group();
        const cx = Math.cos(spec.angle) * spec.radius;
        const cz = Math.sin(spec.angle) * spec.radius;
        cloud.position.set(cx, spec.y, cz);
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

    // ---------- 掩体（数据来自 kernel/config.ts 的 OBSTACLES） ----------
    const crateMaterial = createToonMaterial(PALETTE.crateBase, PALETTE.crateShadow, { rimStrength: 0.2 });
    const crateBandMaterial = createToonMaterial(PALETTE.crateBand, 0xa84a2a, { rimStrength: 0.15 });
    const pillarMaterial = createToonMaterial(PALETTE.pillarBase, PALETTE.pillarShadow, { rimStrength: 0.22 });
    const pylonMaterial = createToonMaterial(PALETTE.pylonBase, PALETTE.pylonShadow, {
        specular: 0.35,
        rimStrength: 0.28,
    });
    const pylonCoreMaterial = new THREE.MeshBasicMaterial({ color: PALETTE.pylonCore });
    const pylonRingMaterial = new THREE.MeshBasicMaterial({ color: PALETTE.pylonRing });

    for (const obstacle of OBSTACLES) {
        if (obstacle.kind === "crate") {
            const size = obstacle.r * 1.8;
            const geometry = new RoundedBoxGeometry(size, obstacle.h, size, 2, 0.16);
            const crate = new THREE.Mesh(geometry, crateMaterial);
            crate.position.set(obstacle.x, obstacle.h / 2, obstacle.z);
            crate.rotation.y = (obstacle.x + obstacle.z) * 0.07;
            addOutline(crate);
            scene.add(crate);

            // 顶部能量色带，方便远处识别
            const band = new THREE.Mesh(new RoundedBoxGeometry(size * 0.82, 0.16, size * 1.02, 2, 0.05), crateBandMaterial);
            band.position.set(0, obstacle.h * 0.18, 0);
            crate.add(band);
        } else if (obstacle.kind === "pillar") {
            const geometry = new THREE.CylinderGeometry(obstacle.r * 0.9, obstacle.r * 1.05, obstacle.h, 8);
            const pillar = new THREE.Mesh(geometry, pillarMaterial);
            pillar.position.set(obstacle.x, obstacle.h / 2, obstacle.z);
            addOutline(pillar);
            scene.add(pillar);

            const cap = new THREE.Mesh(new THREE.CylinderGeometry(obstacle.r * 0.7, obstacle.r * 0.9, 0.2, 8), crateBandMaterial);
            cap.position.set(obstacle.x, obstacle.h + 0.08, obstacle.z);
            addOutline(cap);
            scene.add(cap);
        } else {
            // 中心能量塔：底座 + 柱身 + 发光核心 + 金环
            const group = new THREE.Group();
            group.position.set(obstacle.x, 0, obstacle.z);

            const pedestalGeometry = new THREE.CylinderGeometry(obstacle.r, obstacle.r * 1.05, 0.5, 16);
            const pedestal = new THREE.Mesh(pedestalGeometry, pylonMaterial);
            pedestal.position.y = 0.25;
            addOutline(pedestal);
            group.add(pedestal);

            const columnGeometry = new THREE.CylinderGeometry(0.95, 1.25, 2.1, 10);
            const column = new THREE.Mesh(columnGeometry, pylonMaterial);
            column.position.y = 1.45;
            addOutline(column);
            group.add(column);

            const core = new THREE.Mesh(new THREE.SphereGeometry(0.78, 16, 12), pylonCoreMaterial);
            core.position.y = 2.35;
            group.add(core);

            const ringTop = new THREE.Mesh(new THREE.TorusGeometry(1.35, 0.1, 8, 28), pylonRingMaterial);
            ringTop.rotation.x = Math.PI / 2;
            ringTop.position.y = 2.25;
            group.add(ringTop);

            const ringLow = new THREE.Mesh(new THREE.TorusGeometry(1.55, 0.09, 8, 28), pylonRingMaterial);
            ringLow.rotation.x = Math.PI / 2;
            ringLow.position.y = 0.85;
            group.add(ringLow);

            scene.add(group);
        }
    }

    // ---------- 玩家模型（按配色索引预建 8 套，运行期只切显隐与变换） ----------
    const darkMetalMaterial = createToonMaterial(PALETTE.darkMetalBase, PALETTE.darkMetalShadow, {
        specular: 0.35,
        rimStrength: 0.18,
    });
    const accentMaterial = createToonMaterial(PALETTE.accentBase, PALETTE.accentShadow, {
        specular: 0.4,
        rimStrength: 0.25,
    });
    const visorMaterial = new THREE.MeshBasicMaterial({ color: PALETTE.visor });
    const visorShineMaterial = new THREE.MeshBasicMaterial({ color: PALETTE.visorShine });
    const blobShadowMaterial = new THREE.MeshBasicMaterial({
        color: PALETTE.blobShadow,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
    });
    const guardRingMaterial = new THREE.MeshBasicMaterial({
        color: PALETTE.guardRing,
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
    });

    const legGeometry = new THREE.CylinderGeometry(0.14, 0.17, 0.58, 8);
    const torsoGeometry = new RoundedBoxGeometry(0.72, 0.64, 0.5, 2, 0.16);
    const headGeometry = new THREE.SphereGeometry(0.4, 18, 14);
    const armGeometry = new THREE.SphereGeometry(0.2, 12, 10);
    const visorGeometry = new RoundedBoxGeometry(0.54, 0.18, 0.14, 2, 0.055);
    const eyeGeometry = new THREE.SphereGeometry(0.055, 8, 6);
    const antennaGeometry = new THREE.ConeGeometry(0.1, 0.3, 8);
    const packGeometry = new RoundedBoxGeometry(0.44, 0.42, 0.2, 2, 0.07);
    const gunBodyGeometry = new RoundedBoxGeometry(0.28, 0.3, 0.68, 2, 0.07);
    const gunBarrelGeometry = new THREE.CylinderGeometry(0.1, 0.13, 0.62, 10);
    const gunCoreGeometry = new THREE.SphereGeometry(0.13, 12, 8);
    const guardGeometry = new THREE.TorusGeometry(0.85, 0.05, 6, 28);
    const shadowGeometry = new THREE.CircleGeometry(0.8, 20);

    function createCharacter(colorIndex: number): CharacterRig {
        const palette = PLAYER_PALETTES[colorIndex % PLAYER_PALETTES.length] ?? PLAYER_PALETTES[0];
        const baseMat = createToonMaterial(palette.base, palette.shadow, { specular: 0.3, rimStrength: 0.26 });
        const energyMat = new THREE.MeshBasicMaterial({ color: palette.base });

        const root = new THREE.Group();
        root.visible = false;

        // 双腿
        for (const side of [-1, 1]) {
            const leg = new THREE.Mesh(legGeometry, darkMetalMaterial);
            leg.position.set(side * 0.2, 0.31, 0);
            addOutline(leg);
            root.add(leg);
        }

        // 圆角方块躯干 + 胸口能量核心
        const torso = new THREE.Mesh(torsoGeometry, baseMat);
        torso.position.y = 0.92;
        addOutline(torso);
        root.add(torso);

        const chestCore = new THREE.Mesh(gunCoreGeometry, energyMat);
        chestCore.position.set(0, 1.0, 0.31);
        chestCore.scale.setScalar(0.78);
        root.add(chestCore);

        // 大头 + 面罩 + 发光眼睛 + 天线
        const head = new THREE.Mesh(headGeometry, baseMat);
        head.position.y = 1.64;
        addOutline(head);
        root.add(head);

        const visor = new THREE.Mesh(visorGeometry, visorMaterial);
        visor.position.set(0, 1.67, 0.34);
        root.add(visor);

        for (const side of [-1, 1]) {
            const eye = new THREE.Mesh(eyeGeometry, visorShineMaterial);
            eye.position.set(side * 0.14, 1.68, 0.42);
            root.add(eye);
        }

        const antenna = new THREE.Mesh(antennaGeometry, accentMaterial);
        antenna.position.set(0.2, 2.03, 0);
        antenna.rotation.z = -0.2;
        addOutline(antenna);
        root.add(antenna);

        // 双臂
        for (const side of [-1, 1]) {
            const arm = new THREE.Mesh(armGeometry, baseMat);
            arm.position.set(side * 0.48, 1.0, 0.05);
            arm.scale.set(0.72, 1, 0.82);
            addOutline(arm);
            root.add(arm);
        }

        // 背包 + 双推进器（TPS 镜头最常看到背面，给点细节）
        const pack = new THREE.Mesh(packGeometry, darkMetalMaterial);
        pack.position.set(0, 1.02, -0.36);
        addOutline(pack);
        root.add(pack);
        for (const side of [-1, 1]) {
            const thruster = new THREE.Mesh(gunCoreGeometry, energyMat);
            thruster.position.set(side * 0.12, 0.93, -0.47);
            thruster.scale.setScalar(0.55);
            root.add(thruster);
        }

        // 能量枪：挂在屏幕右侧（本地 -X 方向）并随俯仰转动
        const gun = new THREE.Group();
        gun.position.set(-0.58, 1.12, 0.12);
        const gunBody = new THREE.Mesh(gunBodyGeometry, darkMetalMaterial);
        gunBody.position.set(0, 0, 0.34);
        addOutline(gunBody);
        gun.add(gunBody);

        const barrel = new THREE.Mesh(gunBarrelGeometry, accentMaterial);
        barrel.rotation.x = Math.PI / 2;
        barrel.position.set(0, 0.02, 0.96);
        addOutline(barrel);
        gun.add(barrel);

        const gunCore = new THREE.Mesh(gunCoreGeometry, energyMat);
        gunCore.position.set(0, 0.02, 0.56);
        gun.add(gunCore);

        const muzzle = new THREE.Mesh(gunCoreGeometry, energyMat);
        muzzle.position.set(0, 0.02, 1.24);
        muzzle.scale.setScalar(0.85);
        gun.add(muzzle);
        root.add(gun);

        // 重生保护光环
        const guardRing = new THREE.Mesh(guardGeometry, guardRingMaterial);
        guardRing.rotation.x = Math.PI / 2;
        guardRing.position.y = 0.09;
        root.add(guardRing);

        scene.add(root);

        // 脚下投影贴片（独立于角色显隐）
        const shadow = new THREE.Mesh(shadowGeometry, blobShadowMaterial);
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = 0.03;
        shadow.visible = false;
        scene.add(shadow);

        return { root, gun, guardRing, shadow };
    }

    const characters: CharacterRig[] = [];
    for (let i = 0; i < PLAYER_PALETTES.length; i += 1) characters.push(createCharacter(i));

    // ---------- 能量弹池：弹体 + 拉伸光晕（都是 InstancedMesh） ----------
    const bulletCoreGeometry = new THREE.IcosahedronGeometry(BOLT.radius * 0.78, 1);
    const bulletCoreMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const bulletCores = new THREE.InstancedMesh(bulletCoreGeometry, bulletCoreMaterial, MAX_BULLETS);
    bulletCores.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    bulletCores.count = 0;
    bulletCores.frustumCulled = false;
    scene.add(bulletCores);

    const bulletHaloGeometry = new THREE.IcosahedronGeometry(BOLT.radius * 1.55, 1);
    const bulletHaloMaterial = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.32,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    const bulletHalos = new THREE.InstancedMesh(bulletHaloGeometry, bulletHaloMaterial, MAX_BULLETS);
    bulletHalos.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    bulletHalos.count = 0;
    bulletHalos.frustumCulled = false;
    scene.add(bulletHalos);

    // ---------- 火花池：固定容量 InstancedMesh ----------
    const sparkGeometry = new THREE.OctahedronGeometry(SPARK_SIZE, 0);
    const sparkMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const sparkMesh = new THREE.InstancedMesh(sparkGeometry, sparkMaterial, MAX_SPARKS);
    sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    sparkMesh.count = 0;
    sparkMesh.frustumCulled = false;
    scene.add(sparkMesh);

    // 复用临时对象，避免每帧 new
    const dummy = new THREE.Object3D();
    const tempColor = new THREE.Color();
    const tempDir = new THREE.Vector3();
    const zAxis = new THREE.Vector3(0, 0, 1);
    const projectVector = new THREE.Vector3();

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
        camera.updateMatrixWorld();
        sky.position.copy(camera.position);

        groundMaterial.uniforms.uTime.value = vm.time;

        updateCharacters(vm);
        updateBullets(vm);
        updateSparks(vm);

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
            if (!player.alive) continue;

            rig.root.visible = true;
            rig.shadow.visible = true;

            // 待机轻微呼吸 + 冲刺前倾
            const bob = Math.sin(vm.time * 4 + player.colorIndex * 1.3) * 0.025;
            rig.root.position.set(player.x, bob, player.z);
            rig.root.rotation.y = player.yaw;
            rig.root.rotation.x = player.dashTime > 0 ? 0.22 : 0;
            rig.gun.rotation.x = -player.pitch;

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
        const count = Math.min(vm.bullets.length, MAX_BULLETS);
        for (let i = 0; i < count; i += 1) {
            const bullet = vm.bullets[i];
            const speed = Math.max(Math.hypot(bullet.vx, bullet.vy, bullet.vz), 0.001);
            tempDir.set(bullet.vx / speed, bullet.vy / speed, bullet.vz / speed);

            // 弹体：微微脉动的小球
            const coreScale = 1 + Math.sin(vm.time * 22 + bullet.id) * 0.12;
            dummy.position.set(bullet.x, bullet.y, bullet.z);
            dummy.quaternion.identity();
            dummy.scale.setScalar(coreScale);
            dummy.updateMatrix();
            bulletCores.setMatrixAt(i, dummy.matrix);

            // 光晕：沿速度方向拉长成尾迹
            dummy.position.set(bullet.x - tempDir.x * 0.34, bullet.y - tempDir.y * 0.34, bullet.z - tempDir.z * 0.34);
            dummy.quaternion.setFromUnitVectors(zAxis, tempDir);
            dummy.scale.set(1, 1, 2.6);
            dummy.updateMatrix();
            bulletHalos.setMatrixAt(i, dummy.matrix);

            tempColor.setHex(bullet.baseColor);
            bulletCores.setColorAt(i, tempColor);
            tempColor.offsetHSL(0, -0.2, 0.18);
            bulletHalos.setColorAt(i, tempColor);
        }

        bulletCores.count = count;
        bulletHalos.count = count;
        bulletCores.instanceMatrix.needsUpdate = true;
        bulletHalos.instanceMatrix.needsUpdate = true;
        if (count > 0) {
            if (bulletCores.instanceColor) bulletCores.instanceColor.needsUpdate = true;
            if (bulletHalos.instanceColor) bulletHalos.instanceColor.needsUpdate = true;
        }
    }

    function updateSparks(vm: ViewModel): void {
        const count = Math.min(vm.sparks.length, MAX_SPARKS);
        for (let i = 0; i < count; i += 1) {
            const spark = vm.sparks[i];
            const fade = Math.max(spark.life / SPARK_LIFE, 0);
            dummy.position.set(spark.x, spark.y, spark.z);
            dummy.quaternion.identity();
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
        scene.traverse((object) => {
            const mesh = object as THREE.Mesh;
            if (mesh.geometry) mesh.geometry.dispose();
        });
        renderer.dispose();
    }

    return { resize, render, project, dispose };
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
