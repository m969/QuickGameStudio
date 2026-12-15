import { defineConfig } from "vite";

/**
 * __GAME_TITLE__ 的 Vite 配置。
 *
 * - 端口固定 __PORT__ 且 strictPort：被占用时直接报错，避免静默换端口后与 README 对不上。
 * - /api 代理到服务端 __SERVER_PORT__：开发期单独跑 npm run serve 时，
 *   打开 http://localhost:__PORT__/?net=server 即可走双进程，且前端不用写跨域地址。
 * - base 用相对路径：dist/ 丢到任意静态服务器（含子路径）都能打开。
 */
export default defineConfig({
    base: "./",
    server: {
        port: __PORT__,
        strictPort: true,
        proxy: {
            "/api": "http://127.0.0.1:__SERVER_PORT__",
        },
    },
    build: {
        // three 单包体积本来就大，放宽阈值避免每次构建刷一条无意义警告。
        chunkSizeWarningLimit: 900,
    },
});
