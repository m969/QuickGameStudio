/**
 * server · 进程入口
 *
 * 定位：上线形态的入口。做三件事：加载内容表、起 HTTP 应用、打印地址。
 *       真正的逻辑在 app.ts / worldHost.ts —— 这样开发期也能用同一份实现。
 *
 * 环境变量：
 *   PORT          监听端口，默认 4491（避开 vite dev 的 4490）
 *   HOST          监听地址，默认 127.0.0.1；联机给同网段队友访问时设 0.0.0.0
 *   SERVE_CLIENT  "0" 时只跑权威世界、不托管静态文件
 *
 * 运行：npm run serve（先 npm run build，否则没有 dist/ 可托管）
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAppServer } from "./app.ts";
import { loadServerContent } from "./contentLoader.ts";

// 工程根：本文件在 src/server/ 下，向上两级就是根。
const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const port = Number(process.env.PORT ?? 4491);
const host = process.env.HOST ?? "127.0.0.1";
const serveStatic = process.env.SERVE_CLIENT !== "0";

const content = await loadServerContent(root);
const app = createAppServer({ root, serveStatic, content });
const { url } = await app.listen(port, host);

console.log("");
console.log("  问道九州  server (authoritative world)");
console.log(`  ${url}`);
console.log(`  ${url}/api/stream   SSE 快照   ${url}/api/input   POST 意图   ${url}/api/health 健康检查`);
console.log(`  static client: ${serveStatic ? "由本进程托管 dist/" : "关闭（SERVE_CLIENT=0）"}`);
console.log("");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
        void app.close().then(() => process.exit(0));
    });
}
