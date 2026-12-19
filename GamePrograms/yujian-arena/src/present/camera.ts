/**
 * present · 相机公式（越肩第三人称）
 *
 * 定位：TPS 相机姿态的**唯一**计算落点（纯函数、零依赖、不引 three）。
 *       本工程不采用 TEMPLATE-SPEC §4 的固定 45° 俯视公式：那是"3D 固定俯视模板"的条款；
 *       修仙射击需要越肩跟随，因此沿用同一条设计原则——相机公式只写在 present，render 只应用结果。
 *
 * 约定：yaw = 0 时视线朝 +Z；正 yaw 向左转；pitch 正数抬头。
 *       屏幕右侧向量 = (-cos yaw, 0, sin yaw)，与内核法宝出膛偏移使用同一推导。
 */

/** 三维点，纯数据（与 three 的 Vector3 结构兼容，但本层不依赖 three）。 */
export interface Vec3 {
    x: number;
    y: number;
    z: number;
}

/** 一帧相机姿态：位置 + lookAt 目标 + 垂直视野（度）。 */
export interface CameraPose {
    position: Vec3;
    target: Vec3;
    fov: number;
}

/** 需要相机跟随的玩家姿态。 */
export interface CameraSubject {
    x: number;
    z: number;
    yaw: number;
    pitch: number;
}

/** 相机可调常量：改手感只动这里。 */
export const TPS_CAMERA = {
    /** 常规垂直视野（度）。 */
    baseFov: 62,
    /** 镜头距离（身后）。 */
    distance: 6.4,
    /** 相机相对角色胸口的高度。 */
    height: 1.25,
    /** 越肩右移距离。 */
    shoulder: 1.05,
    /** 角色胸口（相机环绕中心）高度。 */
    pivotHeight: 1.45,
    /** 相机最低高度，防止低头时钻进地面。 */
    minY: 0.35,
} as const;

/** 竖屏时水平视野更窄：按宽高比补一点垂直视野，差异只在这里体现。 */
function fovFor(aspect: number): number {
    const safeAspect = Math.min(Math.max(aspect, 0.45), 2.4);
    return TPS_CAMERA.baseFov + Math.max(0, 1 - safeAspect) * 10;
}

/**
 * 计算越肩第三人称相机。
 * 位置 = 胸口 + 高度 - forward * 距离 + right * 越肩；视线方向严格沿 forward。
 */
export function cameraPose(subject: CameraSubject, opts: { aspect: number }): CameraPose {
    const cosPitch = Math.cos(subject.pitch);
    const fx = Math.sin(subject.yaw) * cosPitch;
    const fy = Math.sin(subject.pitch);
    const fz = Math.cos(subject.yaw) * cosPitch;
    // 屏幕右侧方向：forward × up
    const rx = -Math.cos(subject.yaw);
    const rz = Math.sin(subject.yaw);

    const pivotY = TPS_CAMERA.pivotHeight;
    let py = pivotY + TPS_CAMERA.height - fy * TPS_CAMERA.distance;
    if (py < TPS_CAMERA.minY) py = TPS_CAMERA.minY;

    const px = subject.x + rx * TPS_CAMERA.shoulder - fx * TPS_CAMERA.distance;
    const pz = subject.z + rz * TPS_CAMERA.shoulder - fz * TPS_CAMERA.distance;

    return {
        position: { x: px, y: py, z: pz },
        target: { x: px + fx * 12, y: py + fy * 12, z: pz + fz * 12 },
        fov: fovFor(opts.aspect),
    };
}
