/**
 * present · 相机公式
 *
 * 定位：固定斜俯视的相机位置**只能由公式给出**（TEMPLATE-SPEC §4 相机公式），
 *       任何手调偏移都会让"等距"这个前提失效，进而让点击拾取与视觉错位。
 *
 * 这个文件是纯函数、零依赖：不引 three、不碰 DOM，因此能在没有 WebGL 的环境里验证。
 */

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

/** 相机垂直视野（度）。改它就要重新看一遍横屏取景。 */
export const CAMERA_FOV = 50;

/**
 * 相机高度的上下限。本作是横屏探索 MMO，取比模板更远的 18 高度，
 * 让一屏能看到更多地形与妖物；竖屏兜底时再抬高到 26。
 */
const MIN_HEIGHT = 18;
const MAX_HEIGHT = 26;

/**
 * 由画布宽高比算相机高度。
 *
 * 横屏（aspect >= 1）维持 18 的探索视角；竖屏（aspect < 1）水平视野窄，
 * 同样高度会裁掉两侧，所以抬高相机。差异只允许出现在这个函数里。
 */
export function cameraHeightFor(aspect: number): number {
    const safe = Math.min(Math.max(aspect, 0.45), 2.2);
    const height = MIN_HEIGHT + Math.max(0, 1 - safe) * 8;
    return Math.min(Math.max(height, MIN_HEIGHT), MAX_HEIGHT);
}

/**
 * 严格 45° 等距相机：水平偏移 = 高度 / √2。
 *
 * 这样 `hypot(dx, dz)` 恒等于 `position.y - target.y`，即俯角恰好 45°、
 * 水平方位角恰好 45°。render 层只负责把结果搬到 three 的相机上，不再二次计算。
 */
export function cameraPose(target: Vec3, height: number): CameraPose {
    const horizontal = height / Math.SQRT2;
    return {
        position: { x: target.x + horizontal, y: target.y + height, z: target.z + horizontal },
        target,
    };
}

/**
 * 相机摘要：把"是否严格 45°"压成一个可打印的字符串。
 * 调试或审查时对一眼，就知道视角有没有被悄悄拧歪。
 */
export function cameraDigest(pose: CameraPose): string {
    const dx = pose.position.x - pose.target.x;
    const dz = pose.position.z - pose.target.z;
    const flat = Math.hypot(dx, dz);
    const rise = pose.position.y - pose.target.y;
    return `azimuth=${Math.round((Math.atan2(dx, dz) * 180) / Math.PI)}° pitch=${Math.round((Math.atan2(rise, flat) * 180) / Math.PI)}° distance=${flat.toFixed(2)}`;
}
