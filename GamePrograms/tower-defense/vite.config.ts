import { defineConfig } from "vite";

/**
 * 守卫防线 的 Vite 配置。
 *
 * - 端口固定 4360 且 strictPort：被占用时直接报错，避免静默换端口后与 README 对不上。
 * - host: true 同时监听 IPv4 与 IPv6 回环：否则只绑 [::1] 时，用 localhost 解析到 127.0.0.1 的客户端（如 PlayStudio 的 iframe）会连接被拒。
 * - /api 代理到服务端 4361：开发期单独跑 npm run serve 时，
 *   打开 http://localhost:4360/?net=server 即可走双进程，且前端不用写跨域地址。
 * - base 用相对路径：dist/ 丢到任意静态服务器（含子路径）都能打开。
 */
export default defineConfig({
    base: "./",
    server: {
        host: true,
        port: 4360,
        strictPort: true,
        proxy: {
            "/api": "http://127.0.0.1:4361",
        },
    },
    build: {
        // three 单包体积本来就大，放宽阈值避免每次构建刷一条无意义警告。
        chunkSizeWarningLimit: 900,
    },
});
