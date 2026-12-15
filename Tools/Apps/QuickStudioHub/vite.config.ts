import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * QuickStudioHub 的 Vite 配置。
 *
 * 端口 4320（与 AssetStudio 1420 / ConfigStudio 1421 错开），/api 代理到本地服务的 4319；
 * 前端代码里一律用相对路径 /api/... 请求，构建产物换成别的宿主也不用改代码。
 */
export default defineConfig({
    plugins: [react()],
    clearScreen: false,
    server: {
        port: 4320,
        strictPort: true,
        proxy: {
            "/api": "http://127.0.0.1:4319",
        },
    },
});
