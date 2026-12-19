/**
 * SuperSplat splat-transform Generator 示例模块（供 WebMCP `create_from_generator` 使用）：
 * 参考图 D:/Program/ComfyUI_windows_portable/ComfyUI/output/gufeng_turnaround_shorts_00001_.png
 * 古风短装女修：白抹胸 + 墨青短裤 + 青色腰绳 / 玉坠 + 半透明水袖飘带 + 白色刺绣短靴 + 黑长发高髻玉饰。
 * 坐标系：Y 向上，角色正面朝 +Z，脚底 y=0，总高约 2.64 世界单位；输出约 1.7 万个高斯点。
 * 用法：把本文件全文作为 MCP 工具 create_from_generator 的 `source` 参数，再用 render_view / export_scene_to 预览与导出。
 */
export class Generator {
    static create() {
        const G = [];
        const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
        const mulberry32 = (seed) => {
            let a = seed >>> 0;
            return () => {
                a |= 0;
                a = (a + 0x6d2b79f5) | 0;
                let t = Math.imul(a ^ (a >>> 15), 1 | a);
                t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
                return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
            };
        };
        const rand = mulberry32(20261218);
        const noise = (amp) => (rand() * 2 - 1) * amp;

        // ---------- 向量工具 ----------
        const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
        const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
        const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
        const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        const length = (a) => Math.hypot(a[0], a[1], a[2]);
        const norm = (a) => {
            const l = length(a) || 1;
            return [a[0] / l, a[1] / l, a[2] / l];
        };
        const lerp = (a, b, t) => a + (b - a) * t;
        const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
        const vlerp = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

        // ---------- 调色板（sRGB 0..1，烘焙简单明暗） ----------
        const C = {
            skin: [0.93, 0.76, 0.66],
            skinShade: [0.84, 0.63, 0.55],
            hair: [0.085, 0.08, 0.1],
            hairHi: [0.27, 0.255, 0.33],
            white: [0.93, 0.955, 0.945],
            whiteShade: [0.84, 0.9, 0.89],
            tealDeep: [0.105, 0.3, 0.29],
            tealDark: [0.07, 0.21, 0.21],
            teal: [0.33, 0.62, 0.59],
            tealLight: [0.63, 0.86, 0.83],
            sleeve: [0.7, 0.91, 0.89],
            sleeveHi: [0.9, 0.97, 0.96],
            jade: [0.8, 0.94, 0.87],
            jadeDeep: [0.5, 0.78, 0.72],
            gold: [0.85, 0.72, 0.4],
            eyeWhite: [0.98, 0.98, 0.97],
            iris: [0.42, 0.25, 0.15],
            pupil: [0.045, 0.035, 0.035],
            lash: [0.07, 0.055, 0.06],
            brow: [0.17, 0.115, 0.095],
            lip: [0.86, 0.52, 0.5],
            blush: [0.98, 0.68, 0.66],
        };
        const LIGHT = norm([0.35, 0.55, 0.75]);
        const LIGHT2 = norm([-0.45, 0.35, 0.55]);

        const shade = (base, n, opts = {}) => {
            if (opts.unlit) {
                const g = opts.gain ?? 1;
                const j = noise(opts.noise ?? 0.02);
                return [clamp(base[0] * g + j, 0, 1), clamp(base[1] * g + j, 0, 1), clamp(base[2] * g + j, 0, 1)];
            }
            const nn = norm(n);
            const d = Math.max(0, dot(nn, LIGHT));
            const d2 = Math.max(0, dot(nn, LIGHT2)) * 0.18;
            const rim = Math.pow(1 - Math.abs(nn[2]), 3) * 0.08;
            const k = (opts.ambient ?? 0.66) + (opts.diffuse ?? 0.42) * d + d2 + rim + (opts.gain ?? 0);
            const j = noise(opts.noise ?? 0.022);
            return [clamp(base[0] * k + j, 0, 1), clamp(base[1] * k + j, 0, 1), clamp(base[2] * k + j, 0, 1)];
        };

        // ---------- 高斯写入 ----------
        const quatFromZ = (d) => {
            const dd = norm(d);
            if (dd[2] > -0.999999) {
                const qw = 1 + dd[2];
                const qx = -dd[1];
                const qy = dd[0];
                const qz = 0;
                const n = Math.hypot(qw, qx, qy, qz) || 1;
                return [qw / n, qx / n, qy / n, qz / n];
            }
            return [0, 1, 0, 0];
        };
        const push = (pos, color, scale, alpha = 0.95, dir = null) => {
            const q = dir ? quatFromZ(dir) : [1, 0, 0, 0];
            const a = clamp(alpha, 0.006, 0.995);
            const op = Math.log(a / (1 - a));
            const fc = (v) => (clamp(v, 0, 1) - 0.5) / 0.28209479177387814;
            G.push([
                pos[0], pos[1], pos[2],
                Math.log(scale[0]), Math.log(scale[1]), Math.log(scale[2]),
                q[0], q[1], q[2], q[3],
                fc(color[0]), fc(color[1]), fc(color[2]),
                op,
            ]);
        };

        // ---------- 基础几何：椭球 / 胶囊 / 轴环 / 椭圆环 / 曲线飘带 ----------
        const ellipsoid = (c, r, base, opts = {}) => {
            const lat = opts.lat ?? 16;
            const lon = opts.lon ?? 24;
            const p = 1.6075;
            const area =
                4 *
                Math.PI *
                Math.pow(
                    (Math.pow(r[0] * r[1], p) + Math.pow(r[0] * r[2], p) + Math.pow(r[1] * r[2], p)) / 3,
                    1 / p,
                );
            const count = Math.max(6, (lat + 1) * lon * 0.72);
            const spacing = Math.sqrt(area / count);
            const sigma = opts.s ?? clamp(spacing * (opts.sFactor ?? 0.82), 0.004, 0.06);
            for (let i = 0; i <= lat; i += 1) {
                const theta = -Math.PI / 2 + (Math.PI * i) / lat;
                const ct = Math.cos(theta);
                const st = Math.sin(theta);
                const rings = i === 0 || i === lat ? 1 : Math.max(3, Math.round(lon * Math.max(0.28, ct)));
                for (let j = 0; j < rings; j += 1) {
                    const phi = (2 * Math.PI * (j + (i % 2) * 0.5)) / rings;
                    const ux = ct * Math.cos(phi);
                    const uy = st;
                    const uz = ct * Math.sin(phi);
                    const pos = [c[0] + ux * r[0], c[1] + uy * r[1], c[2] + uz * r[2]];
                    if (opts.filter && !opts.filter(pos, ux, uy, uz)) continue;
                    const n = [ux / r[0], uy / r[1], uz / r[2]];
                    const col = opts.colorFn ? opts.colorFn(pos, n, phi, theta) : shade(base, n, opts);
                    push(pos, col, opts.scale ?? [sigma, sigma, sigma], opts.alpha ?? 0.94);
                }
            }
        };

        const capsule = (p1, p2, r1, r2, base, opts = {}) => {
            const axis = sub(p2, p1);
            const L = length(axis) || 1e-6;
            const dir = mul(axis, 1 / L);
            const ref = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
            const u = norm(cross(dir, ref));
            const w = cross(dir, u);
            const stepLen = opts.stepLen ?? 0.032;
            const sideLen = opts.sideLen ?? 0.028;
            const steps = opts.steps ?? Math.max(3, Math.round(L / stepLen));
            const sides = opts.sides ?? Math.max(8, Math.round((2 * Math.PI * ((r1 + r2) * 0.5)) / sideLen));
            const sigma =
                opts.s ?? clamp(Math.min(L / steps, (2 * Math.PI * ((r1 + r2) * 0.5)) / sides) * 0.86, 0.007, 0.03);
            for (let i = 0; i <= steps; i += 1) {
                const t = i / steps;
                const r = lerp(r1, r2, t);
                const center = add(p1, mul(dir, L * t));
                for (let j = 0; j < sides; j += 1) {
                    const a = (2 * Math.PI * j) / sides;
                    const n = add(mul(u, Math.cos(a)), mul(w, Math.sin(a)));
                    const pos = add(center, mul(n, r));
                    const col = shade(base, n, opts);
                    push(pos, col, opts.scale ?? [sigma * 0.92, sigma * 0.92, sigma * 1.16], opts.alpha ?? 0.94, dir);
                }
            }
        };

        const ringOnAxis = (center, dirIn, radius, tube, base, opts = {}) => {
            const dir = norm(dirIn);
            const ref = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
            const u = norm(cross(dir, ref));
            const w = cross(dir, u);
            const nMajor = opts.n ?? Math.max(14, Math.round((2 * Math.PI * radius) / 0.018));
            const mMinor = opts.m ?? 5;
            const sigma = opts.s ?? clamp(tube * 0.72, 0.006, 0.03);
            for (let i = 0; i < nMajor; i += 1) {
                const a = (2 * Math.PI * i) / nMajor;
                const radial = add(mul(u, Math.cos(a)), mul(w, Math.sin(a)));
                const ringCenter = add(center, mul(radial, radius));
                for (let j = 0; j < mMinor; j += 1) {
                    const b = (2 * Math.PI * j) / mMinor;
                    const tn = add(mul(radial, Math.cos(b)), mul(dir, Math.sin(b)));
                    const pos = add(ringCenter, mul(tn, tube));
                    push(pos, shade(base, tn, opts), [sigma, sigma, sigma], opts.alpha ?? 0.95);
                }
            }
        };

        const ellipseBand = (cx, cy, cz, rx, rz, tube, base, opts = {}) => {
            const n = opts.n ?? Math.max(24, Math.round((2 * Math.PI * Math.max(rx, rz)) / 0.018));
            const m = opts.m ?? 5;
            const sigma = opts.s ?? clamp(tube * 0.72, 0.006, 0.03);
            for (let i = 0; i < n; i += 1) {
                const a = (2 * Math.PI * i) / n;
                const nx = Math.cos(a);
                const nz = Math.sin(a);
                const px = cx + rx * nx;
                const pz = cz + rz * nz;
                for (let j = 0; j < m; j += 1) {
                    const b = (2 * Math.PI * j) / m;
                    const radial = tube * Math.cos(b);
                    const vertical = tube * Math.sin(b);
                    const pos = [px + nx * radial, cy + vertical, pz + nz * radial];
                    const nrm = norm([nx * Math.cos(b), Math.sin(b), nz * Math.cos(b)]);
                    push(pos, shade(base, nrm, opts), [sigma, sigma, sigma], opts.alpha ?? 0.95);
                }
            }
        };

        const crPoint = (pts, t) => {
            const n = pts.length;
            if (n === 2) return vlerp(pts[0], pts[1], t);
            const s = clamp(t, 0, 1) * (n - 1);
            const i = Math.min(n - 2, Math.floor(s));
            const u = s - i;
            const p0 = pts[Math.max(0, i - 1)];
            const p1 = pts[i];
            const p2 = pts[i + 1];
            const p3 = pts[Math.min(n - 1, i + 2)];
            const u2 = u * u;
            const u3 = u2 * u;
            return [
                0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * u + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * u2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * u3),
                0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * u + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * u2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * u3),
                0.5 * (2 * p1[2] + (-p0[2] + p2[2]) * u + (2 * p0[2] - 5 * p1[2] + 4 * p2[2] - p3[2]) * u2 + (-p0[2] + 3 * p1[2] - 3 * p2[2] + p3[2]) * u3),
            ];
        };

        const ribbon = (pts, widths, base, opts = {}) => {
            const n = pts.length;
            const wAt = (t) => {
                if (typeof widths === 'number') return widths;
                const s = clamp(t, 0, 1) * (widths.length - 1);
                const i = Math.min(widths.length - 2, Math.floor(s));
                return lerp(widths[i], widths[i + 1], s - i);
            };
            let estLen = 0;
            for (let i = 1; i < n; i += 1) estLen += length(sub(pts[i], pts[i - 1]));
            const steps = opts.steps ?? Math.max(8, Math.round(estLen / (opts.stepLen ?? 0.05)));
            const avgW = (typeof widths === 'number' ? widths : widths.reduce((a, b) => a + b, 0) / widths.length) || 0.04;
            const cols = opts.columns ?? clamp(Math.round(avgW / (opts.colLen ?? 0.026)), 1, 12);
            const side = norm(opts.side ?? [1, 0, 0]);
            const tangentSigma = opts.tangentSigma ?? clamp((estLen / steps) * 0.92, 0.015, 0.07);
            const sideSigma = opts.sideSigma ?? clamp((avgW / cols) * 0.9, 0.008, 0.04);
            const thickSigma = opts.thickSigma ?? 0.0065;
            const alpha0 = opts.alpha ?? 0.94;
            const alpha1 = opts.alphaTip ?? alpha0;
            const tipColor = opts.tipColor ?? base;
            const unlit = opts.unlit ?? true;
            for (let i = 0; i <= steps; i += 1) {
                const t = i / steps;
                const c = crPoint(pts, t);
                const ta = crPoint(pts, clamp(t - 0.02, 0, 1));
                const tb = crPoint(pts, clamp(t + 0.02, 0, 1));
                let tangent = sub(tb, ta);
                if (length(tangent) < 1e-6) tangent = [0, -1, 0];
                tangent = norm(tangent);
                const width = wAt(t);
                for (let j = 0; j < cols; j += 1) {
                    const u = cols === 1 ? 0 : (j / (cols - 1)) * 2 - 1;
                    const pos = add(c, mul(side, u * width * 0.5));
                    // 轻微折叠：让飘带有一点体积感
                    pos[2] += Math.sin(t * Math.PI * (opts.folds ?? 2) + u * 1.5) * (opts.fold ?? 0.006);
                    const col = mix3(base, tipColor, t);
                    const g = (opts.gain ?? 0.96) + noise(opts.noise ?? 0.025);
                    const shaded = unlit ? [clamp(col[0] * g, 0, 1), clamp(col[1] * g, 0, 1), clamp(col[2] * g, 0, 1)] : shade(col, [0, 0.3, 0.95], opts);
                    push(pos, shaded, [thickSigma, sideSigma, tangentSigma], lerp(alpha0, alpha1, t), tangent);
                }
            }
        };

        // =========================================================
        // 1. 双腿 + 白色刺绣短靴（脚底 y=0）
        // =========================================================
        for (const s of [-1, 1]) {
            const footX = s * 0.102;
            // 靴筒
            capsule([footX, 0.1, 0.0], [s * 0.098, 0.445, 0.0], 0.058, 0.063, C.white, { stepLen: 0.03, sideLen: 0.025 });
            // 靴面与鞋头
            ellipsoid([footX, 0.06, 0.05], [0.058, 0.052, 0.12], C.white, { lat: 12, lon: 18, s: 0.016 });
            ellipsoid([footX, 0.05, 0.145], [0.045, 0.041, 0.055], C.white, { lat: 10, lon: 14, s: 0.014 });
            ellipsoid([footX, 0.032, -0.055], [0.043, 0.028, 0.034], C.whiteShade, { lat: 8, lon: 12, s: 0.013 });
            // 靴口青色刺绣环 + 前侧青色纹饰
            ellipseBand(footX, 0.442, 0, 0.066, 0.066, 0.013, C.tealLight, { n: 26 });
            ellipseBand(footX, 0.4, 0, 0.064, 0.064, 0.008, C.teal, { n: 24, alpha: 0.85 });
            for (const [yy, sz] of [[0.34, 0.028], [0.25, 0.032], [0.16, 0.026]]) {
                ellipsoid([footX, yy, 0.06], [0.016, sz, 0.007], C.teal, { lat: 5, lon: 8, s: 0.01, unlit: true, alpha: 0.88 });
                ellipsoid([footX + s * 0.028, yy + 0.015, 0.046], [0.01, 0.016, 0.006], C.tealLight, { lat: 4, lon: 6, s: 0.008, unlit: true, alpha: 0.78 });
            }
            // 小腿（皮肤）+ 腿肚
            capsule([s * 0.095, 0.965, 0.002], [s * 0.099, 0.41, 0.0], 0.055, 0.041, C.skin, { stepLen: 0.032, sideLen: 0.026 });
            ellipsoid([s * 0.097, 0.78, -0.008], [0.058, 0.13, 0.053], C.skin, { lat: 12, lon: 16, s: 0.015 });
            // 膝盖
            ellipsoid([s * 0.096, 0.985, 0.008], [0.055, 0.056, 0.053], C.skin, { lat: 10, lon: 14, s: 0.014 });
            // 大腿
            capsule([s * 0.098, 1.44, 0.0], [s * 0.096, 1.0, 0.006], 0.082, 0.056, C.skin, { stepLen: 0.033, sideLen: 0.029 });
        }

        // =========================================================
        // 2. 髋部 / 墨青短裤 / 腰腹皮肤
        // =========================================================
        // 髋部皮肤打底
        ellipsoid([0, 1.47, 0], [0.16, 0.13, 0.105], C.skin, { lat: 12, lon: 18, s: 0.021 });
        // 短裤主体
        ellipsoid([0, 1.442, 0.0], [0.176, 0.145, 0.126], C.tealDeep, { lat: 18, lon: 26, s: 0.02, ambient: 0.7, diffuse: 0.36 });
        // 短裤裤腿
        for (const s of [-1, 1]) {
            capsule([s * 0.095, 1.42, 0.0], [s * 0.1, 1.26, 0.006], 0.098, 0.093, C.tealDeep, {
                steps: 8,
                sides: 20,
                s: 0.019,
                ambient: 0.7,
                diffuse: 0.36,
            });
            // 裤脚浅青滚边
            ellipseBand(s * 0.1, 1.26, 0.006, 0.094, 0.094, 0.009, C.tealLight, { n: 30, alpha: 0.85 });
            // 侧缝浅青装饰条
            ribbon(
                [[s * 0.172, 1.55, 0.015], [s * 0.181, 1.43, 0.015], [s * 0.186, 1.31, 0.01], [s * 0.18, 1.25, 0.008]],
                [0.022, 0.026, 0.024, 0.018],
                C.tealLight,
                { steps: 18, columns: 2, side: [0, 0, 1], unlit: true, gain: 0.9, alpha: 0.78, thickSigma: 0.006, sideSigma: 0.012, tangentSigma: 0.025 },
            );
            // 裤面浅色绣纹（小点）
            for (let k = 0; k < 4; k += 1) {
                const yy = 1.36 + k * 0.035;
                ellipsoid([s * (0.118 - k * 0.008), yy, 0.115 - k * 0.004], [0.014, 0.018, 0.006], C.tealLight, {
                    lat: 4, lon: 6, s: 0.01, unlit: true, alpha: 0.42,
                });
            }
        }
        // 短裤高腰腰头
        ellipseBand(0, 1.565, 0, 0.158, 0.113, 0.016, C.tealDark, { n: 40 });
        // 腰腹（露腰皮肤）
        ellipsoid([0, 1.705, 0.0], [0.122, 0.135, 0.092], C.skin, { lat: 16, lon: 24, s: 0.019 });
        ellipsoid([0, 1.79, 0.004], [0.127, 0.11, 0.095], C.skin, { lat: 14, lon: 22, s: 0.019 });
        // 肚脐
        ellipsoid([0, 1.665, 0.093], [0.009, 0.011, 0.005], C.skinShade, { lat: 5, lon: 8, s: 0.008, unlit: true, alpha: 0.6 });

        // =========================================================
        // 3. 白色抹胸 + 胸前青纹 + 裸肩 + 颈部
        // =========================================================
        // 抹胸主体
        ellipsoid([0, 1.885, 0.008], [0.152, 0.118, 0.12], C.white, { lat: 20, lon: 28, s: 0.018, ambient: 0.72, diffuse: 0.32 });
        // 胸部造型（白色布料覆盖）
        for (const s of [-1, 1]) {
            ellipsoid([s * 0.071, 1.862, 0.074], [0.086, 0.086, 0.089], C.white, {
                lat: 16, lon: 22, s: 0.016, ambient: 0.74, diffuse: 0.3,
            });
        }
        // 抹胸上沿青色花边 + 前胸波浪纹
        ellipseBand(0, 1.994, 0.006, 0.088, 0.064, 0.013, C.tealLight, { n: 34 });
        for (let k = -3; k <= 3; k += 1) {
            const x = k * 0.028;
            const y = 1.985 - Math.abs(k) * 0.004 + (k % 2 === 0 ? 0.004 : -0.002);
            const z = 0.103 * Math.sqrt(Math.max(0.08, 1 - (x / 0.15) ** 2 - ((y - 1.885) / 0.118) ** 2));
            ellipsoid([x, y, z + 0.008], [0.011, 0.008, 0.006], C.teal, { lat: 4, lon: 6, s: 0.009, unlit: true, alpha: 0.85 });
        }
        // 抹胸下沿白布缠绕带
        ellipseBand(0, 1.782, 0.006, 0.126, 0.096, 0.011, C.whiteShade, { n: 34, ambient: 0.72, diffuse: 0.3 });
        // 锁骨/肩部皮肤 + 颈部
        ellipsoid([0, 2.012, 0.0], [0.172, 0.056, 0.085], C.skin, { lat: 12, lon: 20, s: 0.018 });
        capsule([0, 2.055, 0.0], [0, 2.18, 0.008], 0.046, 0.042, C.skin, { steps: 8, sides: 18, s: 0.015 });

        // =========================================================
        // 4. 双臂 / 手 / 蕾丝袖口 / 半透明水袖飘带
        // =========================================================
        for (const s of [-1, 1]) {
            const shoulder = [s * 0.188, 2.0, 0.0];
            const elbow = [s * 0.246, 1.7, 0.015];
            const wrist = [s * 0.296, 1.42, 0.028];
            ellipsoid(shoulder, [0.062, 0.06, 0.06], C.skin, { lat: 12, lon: 16, s: 0.016 });
            capsule(shoulder, elbow, 0.056, 0.045, C.skin, { stepLen: 0.033, sideLen: 0.028 });
            ellipsoid(elbow, [0.045, 0.044, 0.043], C.skin, { lat: 10, lon: 14, s: 0.014 });
            capsule(elbow, wrist, 0.043, 0.031, C.skin, { stepLen: 0.032, sideLen: 0.026 });
            // 手掌 + 拇指
            ellipsoid([s * 0.307, 1.335, 0.034], [0.036, 0.064, 0.023], C.skin, { lat: 10, lon: 14, s: 0.013 });
            ellipsoid([s * 0.278, 1.355, 0.045], [0.016, 0.032, 0.015], C.skin, { lat: 8, lon: 10, s: 0.011 });

            // 上臂蕾丝臂环（白+青边）
            const armDir = norm(sub(elbow, shoulder));
            const cuffA = vlerp(shoulder, elbow, 0.32);
            ringOnAxis(cuffA, armDir, 0.056, 0.02, C.white, { n: 28, m: 5, ambient: 0.78, diffuse: 0.25 });
            ringOnAxis(vlerp(shoulder, elbow, 0.27), armDir, 0.057, 0.009, C.tealLight, { n: 26, m: 4 });
            ringOnAxis(vlerp(shoulder, elbow, 0.37), armDir, 0.055, 0.009, C.tealLight, { n: 26, m: 4 });
            // 前臂蕾丝袖口
            const foreDir = norm(sub(wrist, elbow));
            ringOnAxis(vlerp(elbow, wrist, 0.58), foreDir, 0.045, 0.02, C.white, { n: 26, m: 5, ambient: 0.78, diffuse: 0.25 });
            ringOnAxis(vlerp(elbow, wrist, 0.53), foreDir, 0.046, 0.008, C.tealLight, { n: 24, m: 4 });
            ringOnAxis(vlerp(elbow, wrist, 0.64), foreDir, 0.044, 0.008, C.tealLight, { n: 24, m: 4 });
            // 手腕细青带
            ringOnAxis(vlerp(elbow, wrist, 0.93), foreDir, 0.035, 0.009, C.teal, { n: 22, m: 4 });

            // 主水袖飘带（外层，半透明浅青，向下外飘）
            ribbon(
                [
                    [s * 0.235, 1.92, 0.0],
                    [s * 0.3, 1.8, -0.01],
                    [s * 0.38, 1.63, -0.03],
                    [s * 0.43, 1.42, -0.055],
                    [s * 0.4, 1.18, -0.085],
                    [s * 0.32, 0.95, -0.1],
                ],
                [0.05, 0.09, 0.15, 0.17, 0.12, 0.035],
                C.sleeve,
                {
                    steps: 48, columns: 6, side: [1, 0, 0], alpha: 0.36, alphaTip: 0.12, tipColor: C.sleeveHi,
                    unlit: true, gain: 1.0, folds: 3, fold: 0.01, noise: 0.012, thickSigma: 0.007, sideSigma: 0.034, tangentSigma: 0.034,
                },
            );
            // 内层薄纱（更浅、更靠后）
            ribbon(
                [
                    [s * 0.21, 1.9, -0.03],
                    [s * 0.3, 1.68, -0.055],
                    [s * 0.36, 1.4, -0.095],
                    [s * 0.32, 1.08, -0.12],
                ],
                [0.04, 0.085, 0.11, 0.035],
                C.sleeveHi,
                {
                    steps: 34, columns: 5, side: [1, 0, 0], alpha: 0.24, alphaTip: 0.08,
                    unlit: true, gain: 1.0, folds: 2, fold: 0.008, noise: 0.01, thickSigma: 0.006, sideSigma: 0.03, tangentSigma: 0.032,
                },
            );
            // 手腕下方细飘带
            ribbon(
                [
                    [s * 0.3, 1.43, 0.032],
                    [s * 0.285, 1.2, 0.0],
                    [s * 0.255, 0.94, -0.04],
                    [s * 0.225, 0.76, -0.06],
                ],
                [0.032, 0.045, 0.035, 0.014],
                C.tealLight,
                {
                    steps: 26, columns: 3, side: [1, 0, 0], alpha: 0.42, alphaTip: 0.16,
                    unlit: true, gain: 0.98, folds: 2, fold: 0.006, noise: 0.02, thickSigma: 0.006, sideSigma: 0.013, tangentSigma: 0.03,
                },
            );
            // 肘后短飘带（侧后方可见）
            ribbon(
                [
                    [s * 0.25, 1.74, -0.02],
                    [s * 0.31, 1.5, -0.09],
                    [s * 0.3, 1.22, -0.14],
                    [s * 0.25, 1.02, -0.15],
                ],
                [0.035, 0.07, 0.06, 0.02],
                C.tealLight,
                {
                    steps: 26, columns: 4, side: [0.35, 0, 0.94], alpha: 0.26, alphaTip: 0.08,
                    unlit: true, gain: 0.98, folds: 2, fold: 0.006, noise: 0.015, thickSigma: 0.005, sideSigma: 0.013, tangentSigma: 0.03,
                },
            );
        }

        // =========================================================
        // 5. 青色腰带 / 蝴蝶结 / 垂带 / 玉佩
        // =========================================================
        // 腰带环
        ellipseBand(0, 1.622, 0.003, 1.0 * 0.132, 0.104, 0.022, C.teal, { n: 46, ambient: 0.74, diffuse: 0.3 });
        ellipseBand(0, 1.638, 0.003, 0.133, 0.105, 0.008, C.tealLight, { n: 44, alpha: 0.7 });
        // 左前腰结（角色右侧 = -X）
        ellipsoid([-0.102, 1.615, 0.102], [0.036, 0.03, 0.028], C.teal, { lat: 10, lon: 14, s: 0.013, ambient: 0.75, diffuse: 0.3 });
        ellipsoid([-0.128, 1.63, 0.092], [0.026, 0.024, 0.02], C.tealLight, { lat: 8, lon: 12, s: 0.011 });
        ellipsoid([-0.075, 1.628, 0.1], [0.024, 0.022, 0.018], C.tealLight, { lat: 8, lon: 12, s: 0.011 });
        // 两条垂下的青色腰带
        ribbon(
            [
                [-0.108, 1.605, 0.105],
                [-0.125, 1.45, 0.118],
                [-0.135, 1.16, 0.122],
                [-0.118, 0.88, 0.112],
            ],
            [0.055, 0.072, 0.062, 0.026],
            C.teal,
            { steps: 38, columns: 4, side: [1, 0, 0], alpha: 0.93, alphaTip: 0.88, unlit: true, gain: 0.94, folds: 2, fold: 0.004, noise: 0.03, sideSigma: 0.022 },
        );
        ribbon(
            [
                [-0.065, 1.605, 0.108],
                [-0.05, 1.43, 0.115],
                [-0.04, 1.2, 0.115],
                [-0.055, 1.02, 0.105],
            ],
            [0.05, 0.065, 0.052, 0.024],
            C.tealLight,
            { steps: 32, columns: 4, side: [1, 0, 0], alpha: 0.86, alphaTip: 0.78, unlit: true, gain: 0.9, folds: 2, fold: 0.004, noise: 0.025, sideSigma: 0.02 },
        );
        // 右侧（角色左 +X）玉佩：细绳 + 玉璧 + 玉珠 + 流苏
        capsule([0.075, 1.61, 0.102], [0.09, 1.53, 0.118], 0.008, 0.008, C.teal, { steps: 5, sides: 8, s: 0.009 });
        ellipsoid([0.092, 1.505, 0.122], [0.032, 0.032, 0.011], C.jade, { lat: 10, lon: 16, s: 0.012, ambient: 0.8, diffuse: 0.25 });
        ellipsoid([0.092, 1.505, 0.129], [0.017, 0.017, 0.006], C.teal, { lat: 8, lon: 12, s: 0.01, unlit: true, alpha: 0.8 });
        ellipsoid([0.092, 1.462, 0.122], [0.012, 0.018, 0.01], C.jadeDeep, { lat: 6, lon: 8, s: 0.009 });
        ellipsoid([0.094, 1.428, 0.12], [0.011, 0.015, 0.01], C.jade, { lat: 6, lon: 8, s: 0.008 });
        ribbon(
            [[0.092, 1.415, 0.118], [0.086, 1.33, 0.115], [0.09, 1.24, 0.11]],
            [0.02, 0.026, 0.012],
            C.tealLight,
            { steps: 16, columns: 2, side: [1, 0, 0], alpha: 0.8, alphaTip: 0.5, unlit: true, gain: 0.95, noise: 0.02, thickSigma: 0.005, sideSigma: 0.01, tangentSigma: 0.022 },
        );

        // =========================================================
        // 6. 头部 / 五官 / 长发 / 发髻 / 玉饰
        // =========================================================
        const headC = [0, 2.335, 0];
        const headR = [0.164, 0.185, 0.155];
        // 脸与下巴
        ellipsoid(headC, headR, C.skin, { lat: 22, lon: 30, s: 0.0155, ambient: 0.72, diffuse: 0.34 });
        ellipsoid([0, 2.238, 0.03], [0.09, 0.088, 0.09], C.skin, { lat: 14, lon: 20, s: 0.0145, ambient: 0.72, diffuse: 0.34 });
        // 耳朵
        for (const s of [-1, 1]) {
            ellipsoid([s * 0.161, 2.32, 0.0], [0.021, 0.038, 0.025], C.skin, { lat: 8, lon: 12, s: 0.01, ambient: 0.7, diffuse: 0.3 });
        }
        // 面部贴片特征（放在脸表面 +Z 前）
        const faceZ = (x, y) => {
            const tx = x / headR[0];
            const ty = (y - headC[1]) / headR[1];
            const k = 1 - tx * tx - ty * ty;
            if (k > 0) return headR[2] * Math.sqrt(k);
            const ty2 = (y - 2.238) / 0.088;
            const tx2 = x / 0.09;
            const k2 = 1 - tx2 * tx2 - ty2 * ty2;
            return k2 > 0 ? 0.03 + 0.09 * Math.sqrt(k2) : 0.02;
        };
        const patch = (x, y, rx, ry, rz, color, alpha = 0.96, off = 0.004) => {
            const z = faceZ(x, y) + off;
            ellipsoid([x, y, z], [rx, ry, rz], color, { lat: 6, lon: 10, s: Math.min(rx, ry) * 0.55, unlit: true, alpha, noise: 0.005 });
        };
        for (const s of [-1, 1]) {
            const ex = s * 0.062;
            const ey = 2.342;
            // 眼白、虹膜、瞳孔、高光（细长一些，避免过大圆眼）
            patch(ex, ey, 0.028, 0.032, 0.006, C.eyeWhite, 0.96, 0.003);
            patch(ex - s * 0.0015, ey - 0.002, 0.024, 0.029, 0.006, C.iris, 0.97, 0.006);
            patch(ex - s * 0.0015, ey - 0.003, 0.0105, 0.0165, 0.005, C.pupil, 0.98, 0.009);
            patch(ex - s * 0.0095, ey + 0.010, 0.0055, 0.0065, 0.004, [1, 1, 1], 0.98, 0.012);
            patch(ex + s * 0.008, ey - 0.011, 0.0035, 0.004, 0.003, [1, 1, 1], 0.9, 0.012);
            // 上睫毛、眉毛
            patch(ex, ey + 0.031, 0.03, 0.0052, 0.005, C.lash, 0.95, 0.007);
            patch(ex + s * 0.028, ey + 0.026, 0.0085, 0.005, 0.004, C.lash, 0.9, 0.006);
            patch(ex, 2.425, 0.025, 0.004, 0.004, C.brow, 0.85, 0.005);
            // 腮红
            patch(s * 0.103, 2.288, 0.025, 0.012, 0.004, C.blush, 0.18, 0.002);
        }
        // 鼻子、嘴唇
        ellipsoid([0, 2.295, faceZ(0, 2.295) + 0.006], [0.01, 0.016, 0.01], C.skin, { lat: 6, lon: 10, s: 0.008, ambient: 0.74, diffuse: 0.32 });
        patch(0, 2.251, 0.016, 0.005, 0.005, C.lip, 0.88, 0.004);
        patch(-0.008, 2.254, 0.009, 0.0035, 0.004, C.lip, 0.72, 0.005);
        patch(0.008, 2.254, 0.009, 0.0035, 0.004, C.lip, 0.72, 0.005);

        // 头发帽子：包住头顶 / 后脑 / 两侧，避开正面脸部
        ellipsoid([0, 2.346, -0.012], [0.183, 0.2, 0.172], C.hair, {
            lat: 22, lon: 30, s: 0.016,
            ambient: 0.62, diffuse: 0.55,
            filter: (p) => p[1] > 2.468 || p[2] < 0.02 || Math.abs(p[0]) > 0.145,
        });
        // 后脑下层发丝覆盖（防止露出皮肤）
        ellipsoid([0, 2.31, -0.05], [0.165, 0.18, 0.14], C.hair, {
            lat: 16, lon: 22, s: 0.016, ambient: 0.58, diffuse: 0.52,
            filter: (p) => p[2] < 0.0,
        });

        // 后披长发：底板 + 多股长发丝直到腰/臀
        ribbon(
            [
                [0, 2.44, -0.118],
                [0, 2.2, -0.132],
                [0, 1.95, -0.128],
                [0, 1.74, -0.112],
            ],
            [0.27, 0.31, 0.29, 0.18],
            C.hair,
            { steps: 28, columns: 10, side: [1, 0, 0], alpha: 0.97, unlit: true, gain: 0.72, noise: 0.03, thickSigma: 0.012, sideSigma: 0.02, tangentSigma: 0.03 },
        );
        const strandCount = 22;
        for (let k = 0; k < strandCount; k += 1) {
            const u = k / (strandCount - 1) * 2 - 1; // -1..1
            const xb = u * 0.152;
            const wave = (k % 3 - 1) * 0.012;
            const lenDrop = 0.03 * ((k * 7) % 5) / 4;
            const tipY = 1.76 - ((k * 5) % 3) * 0.045 - lenDrop;
            const baseCol = k % 4 === 0 ? mix3(C.hair, C.hairHi, 0.42) : C.hair;
            ribbon(
                [
                    [xb * 0.72, 2.455, -0.1 - Math.abs(u) * 0.015],
                    [xb * 0.98 + wave, 2.24, -0.15 - Math.abs(u) * 0.008],
                    [xb * 1.1 + wave, 2.0, -0.145 + (k % 2) * 0.004],
                    [xb * 1.04 - wave, tipY, -0.125],
                ],
                [0.034, 0.045, 0.04, 0.014],
                baseCol,
                {
                    steps: 24, columns: 2, side: [1, 0, 0], alpha: 0.95, alphaTip: 0.85,
                    unlit: true, gain: k % 4 === 0 ? 0.95 : 0.74, noise: 0.04, folds: 1, fold: 0.002,
                    thickSigma: 0.008, sideSigma: 0.016, tangentSigma: 0.034,
                },
            );
        }

        // 额前刘海（两侧微分，露出额头与眉毛）
        for (const k of [-2, -1, 1, 2]) {
            const u = k / 2;
            const endY = 2.445 - Math.abs(u) * 0.04;
            const endX = u * 0.14;
            ribbon(
                [
                    [u * 0.035, 2.5, 0.045],
                    [u * 0.09, 2.48, 0.12],
                    [endX * 0.95, endY + 0.018, 0.147],
                    [endX, endY, 0.147],
                ],
                [0.03, 0.026, 0.017, 0.006],
                k === 1 ? mix3(C.hair, C.hairHi, 0.4) : C.hair,
                { steps: 14, columns: 2, side: [1, 0, 0], alpha: 0.95, alphaTip: 0.82, unlit: true, gain: 0.92, noise: 0.035, thickSigma: 0.007, sideSigma: 0.014, tangentSigma: 0.022 },
            );
        }
        // 中间一小缕细刘海
        ribbon(
            [[-0.012, 2.5, 0.06], [-0.026, 2.485, 0.132], [-0.02, 2.455, 0.15]],
            [0.016, 0.012, 0.005],
            mix3(C.hair, C.hairHi, 0.25),
            { steps: 8, columns: 1, side: [1, 0, 0], alpha: 0.92, alphaTip: 0.78, unlit: true, gain: 0.95, noise: 0.03, thickSigma: 0.006, sideSigma: 0.012, tangentSigma: 0.02 },
        );
        // 两侧鬓发（垂到胸前）
        for (const s of [-1, 1]) {
            ribbon(
                [
                    [s * 0.142, 2.43, 0.04],
                    [s * 0.165, 2.26, 0.066],
                    [s * 0.162, 2.12, 0.08],
                    [s * 0.145, 1.92, 0.075],
                ],
                [0.028, 0.038, 0.03, 0.01],
                C.hair,
                { steps: 26, columns: 3, side: [1, 0, 0], alpha: 0.95, alphaTip: 0.8, unlit: true, gain: 0.78, noise: 0.035, thickSigma: 0.008, sideSigma: 0.015, tangentSigma: 0.028 },
            );
            ribbon(
                [
                    [s * 0.16, 2.39, 0.012],
                    [s * 0.182, 2.22, 0.028],
                    [s * 0.178, 2.03, 0.042],
                    [s * 0.165, 1.9, 0.04],
                ],
                [0.018, 0.026, 0.022, 0.008],
                mix3(C.hair, C.hairHi, 0.38),
                { steps: 22, columns: 2, side: [1, 0, 0], alpha: 0.93, alphaTip: 0.75, unlit: true, gain: 0.95, noise: 0.03, thickSigma: 0.007, sideSigma: 0.012, tangentSigma: 0.026 },
            );
        }

        // 高发髻 + 玉饰发冠 + 长簪 + 垂落青色发带
        ellipsoid([0, 2.565, -0.02], [0.082, 0.072, 0.08], C.hair, { lat: 16, lon: 22, s: 0.015, ambient: 0.58, diffuse: 0.58 });
        ellipseBand(0, 2.535, -0.015, 0.078, 0.076, 0.012, C.hair, { n: 30, ambient: 0.6, diffuse: 0.5 });
        // 玉饰：额顶中央花钿/玉冠
        ellipsoid([0, 2.56, 0.068], [0.022, 0.025, 0.011], C.jade, { lat: 8, lon: 12, s: 0.01, ambient: 0.85, diffuse: 0.2 });
        ellipsoid([0, 2.56, 0.078], [0.009, 0.01, 0.005], C.gold, { lat: 6, lon: 8, s: 0.007, unlit: true });
        for (const s of [-1, 1]) {
            ellipsoid([s * 0.042, 2.575, 0.058], [0.02, 0.013, 0.008], C.jadeDeep, { lat: 8, lon: 12, s: 0.009, ambient: 0.8, diffuse: 0.2 });
            ellipsoid([s * 0.062, 2.545, 0.035], [0.018, 0.022, 0.008], C.jade, { lat: 8, lon: 12, s: 0.009, ambient: 0.8, diffuse: 0.2 });
            ellipsoid([s * 0.05, 2.592, 0.032], [0.014, 0.011, 0.007], C.tealLight, { lat: 6, lon: 8, s: 0.008, unlit: true });
        }
        // 发簪横穿（淡金 + 玉）
        capsule([-0.072, 2.575, 0.028], [0.072, 2.575, 0.028], 0.007, 0.007, C.gold, { steps: 8, sides: 8, s: 0.007, unlit: true, gain: 1.0 });
        ellipsoid([0.076, 2.575, 0.028], [0.014, 0.018, 0.014], C.jade, { lat: 6, lon: 10, s: 0.008, ambient: 0.8, diffuse: 0.2 });
        // 两侧垂落发饰 / 青色飘带
        for (const s of [-1, 1]) {
            ringOnAxis([s * 0.058, 2.578, 0.038], [0, 0, 1], 0.018, 0.007, C.tealLight, { n: 20, m: 4 });
            ribbon(
                [
                    [s * 0.066, 2.55, 0.02],
                    [s * 0.105, 2.44, 0.03],
                    [s * 0.125, 2.28, 0.035],
                    [s * 0.12, 2.12, 0.03],
                ],
                [0.018, 0.022, 0.02, 0.008],
                s < 0 ? C.tealLight : C.teal,
                { steps: 22, columns: 2, side: [1, 0, 0], alpha: 0.72, alphaTip: 0.45, unlit: true, gain: 0.92, noise: 0.02, thickSigma: 0.005, sideSigma: 0.009, tangentSigma: 0.022 },
            );
            // 发饰珠串
            for (let j = 0; j < 3; j += 1) {
                ellipsoid([s * 0.11, 2.49 - j * 0.045, 0.04], [0.011, 0.013, 0.01], j === 1 ? C.jade : C.jadeDeep, {
                    lat: 6, lon: 8, s: 0.008, ambient: 0.82, diffuse: 0.2,
                });
            }
        }
        // 后脑发带（青绿长带垂在长发后）
        for (const s of [-1, 1]) {
            ribbon(
                [
                    [s * 0.042, 2.52, -0.122],
                    [s * 0.056, 2.32, -0.165],
                    [s * 0.06, 2.1, -0.16],
                    [s * 0.045, 1.9, -0.145],
                ],
                [0.024, 0.028, 0.025, 0.01],
                C.tealLight,
                { steps: 22, columns: 2, side: [1, 0, 0], alpha: 0.78, alphaTip: 0.5, unlit: true, gain: 0.9, noise: 0.02, thickSigma: 0.005, sideSigma: 0.01, tangentSigma: 0.025 },
            );
        }

        // ---------- 返回标准 3DGS 生成器结构 ----------
        return {
            count: G.length,
            columnNames: [
                'x', 'y', 'z',
                'scale_0', 'scale_1', 'scale_2',
                'rot_0', 'rot_1', 'rot_2', 'rot_3',
                'f_dc_0', 'f_dc_1', 'f_dc_2',
                'opacity',
            ],
            getRow(i, row) {
                const g = G[i];
                row.x = g[0];
                row.y = g[1];
                row.z = g[2];
                row.scale_0 = g[3];
                row.scale_1 = g[4];
                row.scale_2 = g[5];
                row.rot_0 = g[6];
                row.rot_1 = g[7];
                row.rot_2 = g[8];
                row.rot_3 = g[9];
                row.f_dc_0 = g[10];
                row.f_dc_1 = g[11];
                row.f_dc_2 = g[12];
                row.opacity = g[13];
            },
        };
    }
}
