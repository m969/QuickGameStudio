import { defineConfig } from "vite";

/**
 * Hex 连阵 的 Vite 配置。
 *
 * - 端口固定 4540 且 strictPort：被占用时直接报错，避免静默换端口后与 README 对不上。
 * - /api 代理到在线房间服务端 4541：开发期跑 npm run dev 时，在大厅选择「在线对战」
 *   即可通过代理访问服务端，前端代码只写相对路径 /api/...。
 * - base 用相对路径：dist/ 丢到任意静态服务器（含子路径）都能打开；在线模式需要配合 npm run serve。
 */
export default defineConfig({
    base: "./",
    server: {
        port: 4540,
        strictPort: true,
        proxy: {
            "/api": "http://127.0.0.1:4541",
        },
    },
});
