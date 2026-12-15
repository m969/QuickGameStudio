import { defineConfig } from "vite";

/**
 * 开发时：vite 跑界面（1421），本地配置服务单独跑（4317）。
 * `/api` 代理过去，前端只认相对路径。
 *
 * 端口与 AssetStudio（1420 / 4318）错开，两个编辑工具可以同时开着。
 */
export default defineConfig({
    clearScreen: false,
    server: {
        port: 1421,
        strictPort: true,
        proxy: {
            "/api": { target: "http://127.0.0.1:4317" },
        },
    },
});
