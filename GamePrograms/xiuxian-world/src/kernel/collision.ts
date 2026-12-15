/**
 * kernel · 碰撞与边界
 *
 * 定位：把"一个圆形实体站在 (x, z)"收进区域边界并推出圆形障碍。纯函数、无副作用。
 *       玩家与妖物移动后都走同一个 resolvePosition，保证与渲染看到的地形一致。
 */
import type { Vec2, ZoneDef } from "./content.ts";

/**
 * 把位置夹进区域边界内（扣掉实体半径）。
 * 半径大于半张地图时退回地图中心，避免 min > max 出现 NaN。
 */
export function clampToBounds(x: number, z: number, radius: number, zone: ZoneDef): Vec2 {
    const minX = zone.bounds.minX + radius;
    const maxX = zone.bounds.maxX - radius;
    const minZ = zone.bounds.minZ + radius;
    const maxZ = zone.bounds.maxZ - radius;

    return {
        x: minX <= maxX ? Math.min(Math.max(x, minX), maxX) : (zone.bounds.minX + zone.bounds.maxX) / 2,
        z: minZ <= maxZ ? Math.min(Math.max(z, minZ), maxZ) : (zone.bounds.minZ + zone.bounds.maxZ) / 2,
    };
}

/**
 * 解析圆形实体与静态障碍的碰撞：先夹边界，再对每个障碍把实体推到障碍外。
 * 做两轮推出，处理夹在两个重叠障碍之间的情况。
 */
export function resolvePosition(x: number, z: number, radius: number, zone: ZoneDef): Vec2 {
    let point = clampToBounds(x, z, radius, zone);

    for (let pass = 0; pass < 2; pass += 1) {
        for (const obstacle of zone.obstacles) {
            const dx = point.x - obstacle.x;
            const dz = point.z - obstacle.z;
            const distance = Math.hypot(dx, dz);
            const minimum = obstacle.r + radius;
            if (distance >= minimum) continue;

            // 正好在圆心时没有方向，固定向 +X 推出，避免除以 0。
            const nx = distance > 1e-6 ? dx / distance : 1;
            const nz = distance > 1e-6 ? dz / distance : 0;
            point = { x: obstacle.x + nx * minimum, z: obstacle.z + nz * minimum };
        }
        point = clampToBounds(point.x, point.z, radius, zone);
    }

    return point;
}

/** 两点间水平距离。 */
export function distance2D(ax: number, az: number, bx: number, bz: number): number {
    return Math.hypot(bx - ax, bz - az);
}
