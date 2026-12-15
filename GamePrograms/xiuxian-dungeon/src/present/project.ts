/**
 * present · 投影
 *
 * 定位：把世界坐标算成 stage 内的屏幕像素，供"HUD 飘字 / 进度条 / 飞币"这类
 *       需要贴在物体上方的 2D 元素使用。
 *
 * 为什么放在 present 而不是 render：投影是纯数学（与相机姿态同源），
 * 一旦挪进 render，进度条的位置就会和相机各算一遍，两处必然漂移。
 *
 * 本文件零依赖：不引 three、不碰 DOM。
 */
import { CAMERA_FOV, type CameraPose, type Vec3 } from "./camera.ts";

/** stage 内的 CSS 像素坐标（左上角为原点）。 */
export interface ScreenPoint {
    x: number;
    y: number;
}

function sub(a: Vec3, b: Vec3): Vec3 {
    return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function dot(a: Vec3, b: Vec3): number {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vec3, b: Vec3): Vec3 {
    return {
        x: a.y * b.z - a.z * b.y,
        y: a.z * b.x - a.x * b.z,
        z: a.x * b.y - a.y * b.x,
    };
}

function normalize(v: Vec3): Vec3 {
    const length = Math.hypot(v.x, v.y, v.z) || 1;
    return { x: v.x / length, y: v.y / length, z: v.z / length };
}

/**
 * 世界点 → stage 像素坐标。
 *
 * 与 three 的相机行为对齐：相机看向 target、up 取世界 +Y，
 * 垂直视野 CAMERA_FOV，水平视野由宽高比推出来。
 * 点在相机背后（vz ≤ 0）时返回 null——此时没有"屏幕位置"可言。
 */
export function projectToScreen(point: Vec3, camera: CameraPose, width: number, height: number): ScreenPoint | null {
    const forward = normalize(sub(camera.target, camera.position));
    const right = normalize(cross(forward, { x: 0, y: 1, z: 0 }));
    const up = cross(right, forward);

    const delta = sub(point, camera.position);
    const vz = dot(delta, forward);
    if (vz <= 0.0001) return null;

    const tanHalfFov = Math.tan((CAMERA_FOV * Math.PI) / 360);
    const aspect = height === 0 ? 1 : width / height;

    const ndcX = dot(delta, right) / (vz * tanHalfFov * aspect);
    const ndcY = dot(delta, up) / (vz * tanHalfFov);

    return {
        x: (ndcX * 0.5 + 0.5) * width,
        y: (1 - (ndcY * 0.5 + 0.5)) * height,
    };
}
