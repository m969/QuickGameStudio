import { defineConfig } from "vite";

/**
 * 修仙路 的 Vite 配置。
 *
 * - 端口固定 4470 且 strictPort：被占用时直接报错，避免静默换端口后与 README 对不上。
 * - /api 代理到存档服务 4471：npm run dev 会同时起 vite 与存档服务，
 *   前端只写 /api/... 相对路径，不需要跨域地址，也不需要改端口。
 * - base 用相对路径：dist/ 丢到任意静态服务器（含子路径）都能打开。
 */
export default defineConfig({
    base: "./",
    server: {
        port: 4470,
        strictPort: true,
        proxy: {
            "/api": "http://127.0.0.1:4471",
        },
    },
});
