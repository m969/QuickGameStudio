import { defineConfig } from "vite";

/**
 * 开发时：vite 跑界面（1420），本地资源服务单独跑（4318）。
 * 把 /api 代理过去，前端就只认相对路径，生产环境交给同一进程托管也不改代码。
 */
export default defineConfig({
    clearScreen: false,
    server: {
        port: 1420,
        strictPort: true,
        proxy: {
            "/api": { target: "http://127.0.0.1:4318" },
        },
    },
});
