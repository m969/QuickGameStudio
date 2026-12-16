/**
 * kernel · 擂台碰撞与解算
 *
 * 定位：把圆形实体收进古剑台边界，并从所有场景障碍物（建筑 / 牌坊立柱 / 岩石 / 残柱 / 断剑堆 / 灵泉池）
 *       中推出。障碍物布局来自 config.ts 的 OBSTACLES，与渲染层共用同一份坐标。
 */
import { ARENA_RADIUS, OBSTACLES } from "./config.ts";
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
        point = clampToArena(point.x, point.z, radius);
    }

    return point;
}
