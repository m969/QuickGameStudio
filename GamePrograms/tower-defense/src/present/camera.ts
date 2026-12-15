/**
 * present · 相机公式
 *
 * 定位：固定 45° 斜俯视。相机位置**只能由公式给出**（TEMPLATE-SPEC 相机条款），
 *       高度由画布宽高比与地图尺寸反算——竖屏要抬高才装得下整座 12×12 地图。
 *
 * 与 island-tycoon 的区别：那款地面远大于可建区、可以拖视野平移；
 *       本款整张地图就是全部视野，**相机中心固定**，没有平移。
 *
 * 这个文件是纯函数、零依赖：不引 three、不碰 DOM。
 */
import { GRID_SIZE } from "../kernel/index.ts";

/** 三维点，纯数据（与 three 的 Vector3 结构兼容，但本层不依赖 three）。 */
export interface Vec3 {
    x: number;
    y: number;
    z: number;
}

/** 一帧相机姿态：位置 + lookAt 目标。 */
export interface CameraPose {
    position: Vec3;
    target: Vec3;
}

/** 相机垂直视野（度）。改它就要重新看一遍竖屏取景。 */
export const CAMERA_FOV = 50;

/**
 * 设计分辨率：舞台（hud.css 的 #stage）锁定这个宽高比，游戏内部坐标与 UI 位置在所有设备上一致。
 * 改这里必须同步改 hud.css 的 --design-w / --design-h。
 */
export const DESIGN_WIDTH = 390;
export const DESIGN_HEIGHT = 844;
export const DESIGN_ASPECT = DESIGN_WIDTH / DESIGN_HEIGHT;

/**
 * 取景基准：地图在屏幕上的半宽（世界单位）。
 * 等距投影下边长 S 的方形落成宽 S·√2 的菱形，所以半宽 = S·√2/2。
 */
const HALF_WIDTH = (GRID_SIZE * Math.SQRT2) / 2;

/** 相机高度的上下限：下限避免太贴脸，上限避免竖屏时退成一个小点。 */
const MIN_HEIGHT = 10;
const MAX_HEIGHT = 45;

function clamp(value: number, min: number, max: number): number {
    return value < min ? min : value > max ? max : value;
}

/**
 * 由宽高比算相机高度。
 *
 * 推导：相机到目标的距离 d = h·√2；水平可见半宽 = d·tan(FOV/2)·aspect。
 * 令它 ≥ 地图半宽，解出 h = HALF_WIDTH / (√2 · tan(FOV/2) · aspect)。
 *
 * 因为舞台锁定了设计比例，调用方传进来的 aspect 恒等于 DESIGN_ASPECT，
 * 所以这个函数实际返回一个常量。保留公式而不是写死数字，是为了：
 *   ① 改设计分辨率时自动跟着变；② 公式本身就是"为什么是这个高度"的说明。
 */
export function cameraHeightFor(aspect: number): number {
    const safe = aspect > 0 ? aspect : DESIGN_ASPECT;
    const tanHalfFov = Math.tan((CAMERA_FOV * Math.PI) / 360);
    const height = HALF_WIDTH / (Math.SQRT2 * tanHalfFov * safe);
    return clamp(height, MIN_HEIGHT, MAX_HEIGHT);
}

/**
 * 严格 45° 等距相机：水平偏移 = 高度 / √2。
 * 因此 hypot(dx, dz) 恒等于 position.y - target.y，俯角与方位角都锁定在 45°。
 */
export function cameraPose(target: Vec3, height: number): CameraPose {
    const horizontal = height / Math.SQRT2;
    return {
        position: { x: target.x + horizontal, y: target.y + height, z: target.z + horizontal },
        target,
    };
}

/** 地图中心（相机瞄准的基准格坐标）。 */
export const MAP_CENTER: Vec3 = { x: GRID_SIZE / 2, y: 0.6, z: GRID_SIZE / 2 };

/**
 * 构图补偿：底部建造栏比顶部 HUD 高，地图居中会被压掉下面几行。
 * 把 lookAt 目标沿世界 +z 挪一点，画面内容整体上移，让整座地图的完整性优先。
 * 竖屏挪得多、横屏挪得少；这是唯一允许的构图修正项。
 */
export function cameraTargetFor(center: Vec3, aspect: number): Vec3 {
    const bias = aspect < 1 ? 1 : 0.45;
    return { x: center.x, y: center.y, z: center.z + bias };
}

/** 相机摘要：审查时对一眼就知道视角有没有被拧歪。 */
export function cameraDigest(pose: CameraPose): string {
    const dx = pose.position.x - pose.target.x;
    const dz = pose.position.z - pose.target.z;
    const flat = Math.hypot(dx, dz);
    const rise = pose.position.y - pose.target.y;
    const azimuth = Math.round((Math.atan2(dx, dz) * 180) / Math.PI);
    const pitch = Math.round((Math.atan2(rise, flat) * 180) / Math.PI);
    return `azimuth=${azimuth}° pitch=${pitch}° distance=${flat.toFixed(2)}`;
}
