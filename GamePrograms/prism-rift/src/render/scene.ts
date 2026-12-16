/**
 * render · 3D 场景（自定义 Shader + 全屏后处理）
 *
 * 定位：五层架构里唯一 import three、唯一写 GLSL 的地方（TEMPLATE-SPEC §3）。
 *       职责是"把 ViewModel 摆进场景并用自定义材质 / 后处理渲染"，不含任何规则计算：
 *       位置、朝向、相机姿态、脉冲强度、表现时钟全部由 present 算好。
 *
 * Shader 资产（全部在本文件内联，便于注释即文档）：
 *   - 场地：极坐标环 + 径向光缝 + 呼吸波 + 拾取扩散波（fragment 程序化花纹）
 *   - 主角棱镜：法线方向正弦位移的晶体顶点动画 + 菲涅尔虹彩
 *   - 目标碎片：菲涅尔高光 + 脉冲条纹
 *   - 火花：InstancedMesh + 实例化 Shader（固定容量池，不每帧新建 Mesh）
 *   - 后处理：渲染到 WebGLRenderTarget，再走全屏 ShaderMaterial（色散 / 廉价辉光 / 暗角 / 扫描线 / 脉冲闪光）
 *
 * 输入：
 *   createScene(canvas)               创建渲染器与场景，加一次地面/实体/后处理
 *   scene.render(vm, dt)              每帧应用视图数据
 *   scene.pickGround(clientX, clientY) 屏幕坐标 → 地面 y=0 上的世界点（client 做拾取用）
 *   scene.resize(width, height)       画布尺寸变化
 *
 * 副作用：持有 WebGL 上下文、渲染目标与 GPU 资源；dispose() 释放。
 */
import * as THREE from "three";
import { ARENA_RADIUS, PICKUP, PLAYER } from "../kernel/index.ts";
import { MAX_SPARKS, SPARK_LIFE, SPARK_SIZE, type ViewModel } from "../present/presenter.ts";
import { MAX_PIXEL_RATIO, PALETTE } from "./palette.ts";

/** 场景句柄：client 只依赖这五个成员。 */
export interface SceneHandle {
    resize(width: number, height: number): void;
    render(vm: ViewModel, dt: number): void;
    /** 屏幕像素坐标 → 地面上的世界点；射线打不到地面时返回 null。 */
    pickGround(clientX: number, clientY: number): { x: number; z: number } | null;
    dispose(): void;
}

/** 场地 Shader：极坐标程序化纹理，响应时间与拾取脉冲。 */
const ARENA_VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const ARENA_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uTime;
uniform float uPulse;
uniform float uRadius;
uniform vec3 uBase;
uniform vec3 uGlow;
uniform vec3 uRim;
varying vec3 vWorld;

void main() {
    vec2 p = vWorld.xz;
    float r = length(p) / uRadius;
    float angle = atan(p.y, p.x);

    // 同心环纹：沿半径向内滚动
    float rings = smoothstep(0.78, 1.0, sin(r * 44.0 - uTime * 2.6) * 0.5 + 0.5);
    // 径向光缝：12 条缓慢旋转的分隔线
    float spokes = smoothstep(0.88, 1.0, sin(angle * 12.0 + uTime * 0.35) * 0.5 + 0.5)
        * smoothstep(0.12, 0.9, r);
    // 中心呼吸波
    float breathe = 0.5 + 0.5 * sin(uTime * 1.5 - r * 9.0);
    // 拾取脉冲：一圈向外扩散的亮环
    float waveRadius = (1.0 - uPulse) * 1.15;
    float wave = exp(-pow((r - waveRadius) * 10.0, 2.0)) * uPulse;

    vec3 col = mix(uBase, uGlow, breathe * 0.35 + rings * 0.3 + spokes * 0.2);
    col += uRim * (rings * 0.45 + spokes * 0.35 + breathe * 0.1);
    col += uRim * wave * 1.6;

    // 场地边缘柔光，让圆形边界更明确
    float edge = smoothstep(0.82, 1.0, r);
    col = mix(col, uRim, edge * 0.35);

    gl_FragColor = vec4(col, 1.0);
}
`;

/** 晶体类 Shader 的顶点：法线方向正弦位移，产生"能量晶体"的呼吸形变。 */
const CRYSTAL_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uPulse;
uniform float uWobble;
varying vec3 vNormal;
varying vec3 vWorld;
varying vec3 vLocal;

void main() {
    vLocal = position;
    vNormal = normalize(normalMatrix * normal);
    float wave = sin(position.y * 6.0 + uTime * 2.8 + position.x * 4.0) * (uWobble + uPulse * 0.06);
    vec3 displaced = position + normal * wave;
    vec4 world = modelMatrix * vec4(displaced, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
}
`;

/** 主角棱镜的片元：菲涅尔边缘高光 + 随时间流动的虹彩色相。 */
const PLAYER_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uTime;
uniform float uPulse;
uniform float uHue;
uniform vec3 uColorA;
uniform vec3 uColorB;
varying vec3 vNormal;
varying vec3 vWorld;
varying vec3 vLocal;

vec3 spectrum(float t) {
    return 0.5 + 0.5 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67)));
}

void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(cameraPosition - vWorld);
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.2);
    vec3 iridescent = spectrum(fract(uHue + vLocal.y * 0.22 + uTime * 0.06)) * 0.55;
    vec3 base = mix(uColorA, uColorB, fresnel) * 0.65;
    vec3 color = iridescent + base;
    color += vec3(0.95, 1.0, 1.0) * fresnel * (0.85 + uPulse * 0.9);
    color += uColorB * uPulse * 0.5;
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 目标碎片的片元：旋转条纹 + 菲涅尔高光。 */
const PICKUP_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uTime;
uniform float uPulse;
uniform vec3 uColorA;
uniform vec3 uColorB;
varying vec3 vNormal;
varying vec3 vWorld;
varying vec3 vLocal;

void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(cameraPosition - vWorld);
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.0);
    float stripes = 0.5 + 0.5 * sin(vLocal.y * 22.0 + uTime * 5.0 + uPulse * 4.0);
    vec3 color = mix(uColorA, uColorB, stripes);
    color += vec3(1.0, 0.96, 0.8) * fresnel * (0.9 + uPulse * 0.8);
    color += uColorA * uPulse * 0.6;
    gl_FragColor = vec4(color, 1.0);
}
`;

/** 火花实例 Shader 顶点：使用 InstancedMesh 的 instanceMatrix，只做定位。 */
const SPARK_VERTEX = /* glsl */ `
void main() {
    vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
}
`;

const SPARK_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec3 uColor;
void main() {
    gl_FragColor = vec4(uColor * 1.8, 1.0);
}
`;

/** 后处理全屏顶点：直接输出 NDC。 */
const POST_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/** 后处理片元：RGB 色散 + 邻域辉光 + 暗角 + 扫描线 + 拾取闪光。 */
const POST_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D tDiffuse;
uniform float uTime;
uniform float uPulse;
uniform vec2 uResolution;
varying vec2 vUv;

void main() {
    vec2 center = vUv - 0.5;
    float dist = length(center);

    // 色散：离画面中心越远 RGB 偏移越大，拾取脉冲时整体增强
    vec2 dir = normalize(center + vec2(0.00001));
    float aberration = (0.0018 + uPulse * 0.012) * (0.4 + dist * 1.6);
    vec3 color;
    color.r = texture2D(tDiffuse, vUv + dir * aberration).r;
    color.g = texture2D(tDiffuse, vUv).g;
    color.b = texture2D(tDiffuse, vUv - dir * aberration).b;

    // 廉价辉光：四向邻域采样叠回，避免额外 GPU 模糊 pass
    vec2 px = 1.0 / uResolution;
    vec3 glow = vec3(0.0);
    glow += texture2D(tDiffuse, vUv + vec2(px.x, 0.0) * 4.0).rgb;
    glow += texture2D(tDiffuse, vUv + vec2(-px.x, 0.0) * 4.0).rgb;
    glow += texture2D(tDiffuse, vUv + vec2(0.0, px.y) * 4.0).rgb;
    glow += texture2D(tDiffuse, vUv + vec2(0.0, -px.y) * 4.0).rgb;
    color += glow * (0.10 + uPulse * 0.14);

    // 暗角
    float vignette = 1.0 - smoothstep(0.28, 0.95, dist);
    color *= mix(0.52, 1.0, vignette);

    // 轻微扫描线 + 时间抖动，强化"棱镜能量场"质感
    color *= 0.96 + 0.04 * sin(vUv.y * uResolution.y * 1.2 + uTime * 1.5);

    // 拾取瞬间的冷色闪光
    color += vec3(0.25, 0.35, 0.45) * uPulse * 0.35;

    gl_FragColor = vec4(color, 1.0);
}
`;

/** 创建渲染器、场景、自定义 Shader 材质与后处理管线。 */
export function createScene(canvas: HTMLCanvasElement): SceneHandle {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    const pixelRatio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    renderer.setPixelRatio(pixelRatio);
    // 自定义 Shader 自己控制颜色；不做色调映射，保持霓虹色饱和度。
    renderer.toneMapping = THREE.NoToneMapping;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(PALETTE.background);

    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);

    // ---------- 场地：极坐标程序化 Shader ----------
    const arenaMaterial = new THREE.ShaderMaterial({
        vertexShader: ARENA_VERTEX,
        fragmentShader: ARENA_FRAGMENT,
        uniforms: {
            uTime: { value: 0 },
            uPulse: { value: 0 },
            uRadius: { value: ARENA_RADIUS },
            uBase: { value: new THREE.Color(PALETTE.arenaBase) },
            uGlow: { value: new THREE.Color(PALETTE.arenaGlow) },
            uRim: { value: new THREE.Color(PALETTE.arenaRim) },
        },
    });
    const arena = new THREE.Mesh(new THREE.CircleGeometry(ARENA_RADIUS, 96), arenaMaterial);
    arena.rotation.x = -Math.PI / 2;
    scene.add(arena);

    // 场地外圈的细亮边，强化边界
    const rimMaterial = new THREE.ShaderMaterial({
        vertexShader: /* glsl */ `
            void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
        `,
        fragmentShader: /* glsl */ `
            precision highp float;
            uniform vec3 uColor;
            void main() { gl_FragColor = vec4(uColor * 1.4, 1.0); }
        `,
        uniforms: { uColor: { value: new THREE.Color(PALETTE.arenaRim) } },
        side: THREE.DoubleSide,
    });
    const rim = new THREE.Mesh(new THREE.RingGeometry(ARENA_RADIUS - 0.04, ARENA_RADIUS + 0.16, 96), rimMaterial);
    rim.rotation.x = -Math.PI / 2;
    rim.position.y = 0.02;
    scene.add(rim);

    // ---------- 主角：棱镜晶体 ----------
    const playerMaterial = new THREE.ShaderMaterial({
        vertexShader: CRYSTAL_VERTEX,
        fragmentShader: PLAYER_FRAGMENT,
        uniforms: {
            uTime: { value: 0 },
            uPulse: { value: 0 },
            uWobble: { value: 0.045 },
            uHue: { value: 0 },
            uColorA: { value: new THREE.Color(PALETTE.playerA) },
            uColorB: { value: new THREE.Color(PALETTE.playerB) },
        },
    });
    const player = new THREE.Mesh(new THREE.OctahedronGeometry(PLAYER.size * 0.62, 0), playerMaterial);
    scene.add(player);

    // ---------- 目标：棱镜碎片 ----------
    const pickupMaterial = new THREE.ShaderMaterial({
        vertexShader: CRYSTAL_VERTEX,
        fragmentShader: PICKUP_FRAGMENT,
        uniforms: {
            uTime: { value: 0 },
            uPulse: { value: 0 },
            uWobble: { value: 0.03 },
            uHue: { value: 0 },
            uColorA: { value: new THREE.Color(PALETTE.pickupA) },
            uColorB: { value: new THREE.Color(PALETTE.pickupB) },
        },
    });
    const pickup = new THREE.Mesh(new THREE.OctahedronGeometry(PICKUP.radius * 1.05, 0), pickupMaterial);
    scene.add(pickup);

    // ---------- 火花池：InstancedMesh + 实例化 Shader ----------
    const sparkMaterial = new THREE.ShaderMaterial({
        vertexShader: SPARK_VERTEX,
        fragmentShader: SPARK_FRAGMENT,
        uniforms: { uColor: { value: new THREE.Color(PALETTE.spark) } },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
    });
    const sparkGeometry = new THREE.IcosahedronGeometry(SPARK_SIZE, 0);
    const sparkMesh = new THREE.InstancedMesh(sparkGeometry, sparkMaterial, MAX_SPARKS);
    sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    sparkMesh.count = 0;
    sparkMesh.frustumCulled = false;
    scene.add(sparkMesh);

    // ---------- 后处理：渲染到 RenderTarget，再全屏 ShaderMaterial ----------
    const renderTarget = new THREE.WebGLRenderTarget(1, 1, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
    });
    const postMaterial = new THREE.ShaderMaterial({
        vertexShader: POST_VERTEX,
        fragmentShader: POST_FRAGMENT,
        uniforms: {
            tDiffuse: { value: renderTarget.texture },
            uTime: { value: 0 },
            uPulse: { value: 0 },
            uResolution: { value: new THREE.Vector2(1, 1) },
        },
        depthTest: false,
        depthWrite: false,
    });
    const postScene = new THREE.Scene();
    const postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const postQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), postMaterial);
    postQuad.frustumCulled = false;
    postScene.add(postQuad);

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
        const targetWidth = Math.max(1, Math.round(viewWidth * pixelRatio));
        const targetHeight = Math.max(1, Math.round(viewHeight * pixelRatio));
        renderTarget.setSize(targetWidth, targetHeight);
        postMaterial.uniforms.uResolution.value.set(targetWidth, targetHeight);
    }

    function render(vm: ViewModel, dt: number): void {
        visualClock += dt;
        applyCamera(camera, vm);

        // 统一时间 / 脉冲：驱动所有 Shader 与后处理
        const hue = (vm.hud.score * 0.13) % 1;
        arenaMaterial.uniforms.uTime.value = vm.time;
        arenaMaterial.uniforms.uPulse.value = vm.pulse;
        playerMaterial.uniforms.uTime.value = vm.time;
        playerMaterial.uniforms.uPulse.value = vm.pulse;
        playerMaterial.uniforms.uHue.value = hue;
        pickupMaterial.uniforms.uTime.value = vm.time;
        pickupMaterial.uniforms.uPulse.value = vm.pulse;
        postMaterial.uniforms.uTime.value = vm.time;
        postMaterial.uniforms.uPulse.value = vm.pulse;

        player.position.set(vm.player.x, vm.player.y, vm.player.z);
        player.rotation.y = vm.player.heading + vm.time * 0.8;
        player.rotation.x = Math.sin(vm.time * 1.2) * 0.25;

        pickup.position.set(vm.pickup.x, vm.pickup.y, vm.pickup.z);
        pickup.rotation.y = vm.pickup.spin;
        pickup.rotation.x = Math.sin(vm.time * 2.1) * 0.35;

        updateSparks(vm, scratch);

        // 第一遍：场景 → RenderTarget；第二遍：全屏后处理 → 画布
        renderer.setRenderTarget(renderTarget);
        renderer.render(scene, camera);
        renderer.setRenderTarget(null);
        renderer.render(postScene, postCamera);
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
        arena.geometry.dispose();
        arenaMaterial.dispose();
        rim.geometry.dispose();
        rimMaterial.dispose();
        player.geometry.dispose();
        playerMaterial.dispose();
        pickup.geometry.dispose();
        pickupMaterial.dispose();
        sparkGeometry.dispose();
        sparkMaterial.dispose();
        postQuad.geometry.dispose();
        postMaterial.dispose();
        renderTarget.dispose();
        renderer.dispose();
    }

    return { resize, render, pickGround, dispose };
}

/** 把 present 算好的相机姿态搬到 three 的相机上（这里不重算角度）。 */
function applyCamera(camera: THREE.PerspectiveCamera, vm: ViewModel): void {
    camera.position.set(vm.camera.position.x, vm.camera.position.y, vm.camera.position.z);
    camera.lookAt(vm.camera.target.x, vm.camera.target.y, vm.camera.target.z);
}
