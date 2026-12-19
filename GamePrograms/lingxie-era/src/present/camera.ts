/**
 * present · 相机公式
 *
 * 定位：固定斜俯视的相机位置**只能由公式给出**（TEMPLATE-SPEC §4 相机公式），
 *       任何手调偏移都会让"等距"这个前提失效，进而让点击拾取与视觉错位。
 *       本作是横屏固定 45° 俯视探索视角，视野比 60 秒小游戏更大。
 * 这个文件是纯函数、零依赖：不引 three、不碰 DOM。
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

/** 相机垂直视野（度）。 */
export const CAMERA_FOV = 50;

/** 相机高度的上下限：下限保住跟随视野，上限防止竖屏时退到看不见细节。 */
const MIN_HEIGHT = 21;
const MAX_HEIGHT = 30;

/**
 * 由画布宽高比算相机高度。
 *
 * 横屏（aspect >= 1）维持 21 的探索视角；竖屏水平视野窄，抬高相机保证左右可视范围。
 * 差异只允许出现在这个函数里。
 */
export function cameraHeightFor(aspect: number): number {
    const safe = Math.min(Math.max(aspect, 0.45), 2.2);
    const height = MIN_HEIGHT + Math.max(0, 1 - safe) * 9;
    return Math.min(Math.max(height, MIN_HEIGHT), MAX_HEIGHT);
}

/**
 * 严格 45° 等距相机：水平偏移 = 高度 / √2。
 * 这样 `hypot(dx, dz)` 恒等于 `position.y - target.y`，俯角恰好 45°、水平方位角恰好 45°。
 */
export function cameraPose(target: Vec3, height: number): CameraPose {
    const horizontal = height / Math.SQRT2;
    return {
        position: { x: target.x + horizontal, y: target.y + height, z: target.z + horizontal },
        target,
    };
}

/** 相机摘要：把"是否严格 45°"压成一个可打印的字符串，便于审查。 */
export function cameraDigest(pose: CameraPose): string {
    const dx = pose.position.x - pose.target.x;
    const dz = pose.position.z - pose.target.z;
    const flat = Math.hypot(dx, dz);
    const rise = pose.position.y - pose.target.y;
    return `azimuth=${Math.round((Math.atan2(dx, dz) * 180) / Math.PI)}° pitch=${Math.round((Math.atan2(rise, flat) * 180) / Math.PI)}° distance=${flat.toFixed(2)}`;
}
