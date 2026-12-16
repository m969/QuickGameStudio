/**
 * kernel · 擂台碰撞与解算
 *
 * 定位：把圆形实体收进古剑台边界，并从所有场景障碍物（建筑 / 牌坊立柱 / 岩石 / 残柱 / 断剑堆 / 灵泉池）
 *       中推出。障碍物布局来自 config.ts 的 OBSTACLES，与渲染层共用同一份坐标。
 */
import { ARENA_RADIUS, OBSTACLES, WALLS } from "./config.ts";
import type { Vec2 } from "./world.ts";

/** 把位置夹进圆形古剑台。 */
export function clampToArena(x: number, z: number, radius: number): Vec2 {
    const limit = ARENA_RADIUS - radius;
    const distance = Math.hypot(x, z);
    if (distance <= limit) return { x, z };
    const scale = limit / distance;
    return { x: x * scale, z: z * scale };
}

/**
 * 解析实体与古剑台边界、所有静态障碍物的碰撞：
 * 先夹边界，再对每个障碍把实体推到障碍外（两轮处理夹角情况），最后再夹一次边界。
 */
export function resolveArenaPosition(x: number, z: number, radius: number): Vec2 {
    let point = clampToArena(x, z, radius);

    for (let pass = 0; pass < 2; pass += 1) {
        for (const obstacle of OBSTACLES) {
            const dx = point.x - obstacle.x;
            const dz = point.z - obstacle.z;
            const distance = Math.hypot(dx, dz);
            const minimum = obstacle.radius + radius;
            if (distance >= minimum) continue;

            const nx = distance > 1e-6 ? dx / distance : 1;
            const nz = distance > 1e-6 ? dz / distance : 0;
            point = { x: obstacle.x + nx * minimum, z: obstacle.z + nz * minimum };
        }

        // 迷宫回廊墙段：把实体推到线段外侧（端点自带圆角）
        for (const wall of WALLS) {
            const abx = wall.x2 - wall.x1;
            const abz = wall.z2 - wall.z1;
            const len2 = abx * abx + abz * abz;
            let t = len2 > 1e-9 ? ((point.x - wall.x1) * abx + (point.z - wall.z1) * abz) / len2 : 0;
            t = Math.max(0, Math.min(1, t));
            const cx = wall.x1 + abx * t;
            const cz = wall.z1 + abz * t;
            const dx = point.x - cx;
            const dz = point.z - cz;
            const distance = Math.hypot(dx, dz);
            const minimum = wall.thickness / 2 + radius;
            if (distance >= minimum) continue;

            // 正好贴在中线上时沿墙法线推出
            const nx = distance > 1e-6 ? dx / distance : -abz / Math.max(Math.hypot(abx, abz), 1e-6);
            const nz = distance > 1e-6 ? dz / distance : abx / Math.max(Math.hypot(abx, abz), 1e-6);
            point = { x: cx + nx * minimum, z: cz + nz * minimum };
        }
        point = clampToArena(point.x, point.z, radius);
    }

    return point;
}
