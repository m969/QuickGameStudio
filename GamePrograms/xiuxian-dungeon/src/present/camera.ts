/**
 * present · 相机公式
 *
 * 定位：固定 45° 斜俯视。相机位置**只能由公式给出**（TEMPLATE-SPEC 相机条款），
 *       战斗里 target 跟随玩家，角度与高度都是常量——不跟手抖动，也不让玩家把视角拧歪。
 *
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
export const CAMERA_FOV = 52;

/**
 * 相机高度（世界单位）。定 24 的推敲：
 * 45° 俯视 + FOV 52 时，水平可见半宽 = h·√2·tan(26°)·aspect（竖屏 aspect≈0.462）≈ h·0.316，
 * 取 h=24 得到约 ±7.6 的半宽——擂台半径 8，刚好把整场收进画面，角色也比 h=30 时大四分之一。
 */
export const CAMERA_HEIGHT = 24;

/** 设计分辨率：舞台锁定这个比例，相机的高度与取景在所有设备上一致。 */
export const DESIGN_WIDTH = 390;
export const DESIGN_HEIGHT = 844;
export const DESIGN_ASPECT = DESIGN_WIDTH / DESIGN_HEIGHT;

/**
 * 严格 45° 等距相机：水平偏移 = 高度 / √2。
 * 因此 hypot(dx, dz) 恒等于 position.y - target.y，俯角与方位角都锁定在 45°。
 */
export function cameraPose(target: Vec3, height = CAMERA_HEIGHT): CameraPose {
    const horizontal = height / Math.SQRT2;
    return {
        position: { x: target.x + horizontal, y: target.y + height, z: target.z + horizontal },
        target,
    };
}

/**
 * 跟随玩家：target 略高于地面（0.6），让角色站在画面中心偏下一点，前方留出更多可视区域。
 */
export function cameraTargetFor(x: number, z: number): Vec3 {
    return { x, y: 0.6, z };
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
