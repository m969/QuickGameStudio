/**
 * server · 进程入口
 *
 * 定位：上线形态的入口。只做三件事：读环境变量、起 app、打印地址。
 *       真正的逻辑在 app.ts —— 这样开发期也能用同一份实现。
 *
 * 环境变量：
 *   PORT          监听端口，默认 __SERVER_PORT__（避开 vite dev 的 __PORT__）
 *   HOST          监听地址，默认 127.0.0.1
 *   SERVE_CLIENT  "0" 时只跑内核算、不托管静态文件
 *
 * 运行：npm run serve（先 npm run build，否则没有 dist/ 可托管）
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAppServer } from "./app.ts";

// 工程根：本文件在 src/server/ 下，向上两级就是根。
const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const port = Number(process.env.PORT ?? __SERVER_PORT__);
const host = process.env.HOST ?? "127.0.0.1";
const serveStatic = process.env.SERVE_CLIENT !== "0";

const app = createAppServer({ root, serveStatic });
const { url } = await app.listen(port, host);

console.log("");
console.log("  __GAME_TITLE__  server (authoritative kernel)");
console.log(`  ${url}`);
console.log(`  ${url}/api/stream   SSE 快照   ${url}/api/input   POST 意图`);
console.log(`  static client: ${serveStatic ? "由本进程托管 dist/" : "关闭（SERVE_CLIENT=0）"}`);
console.log("");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
        void app.close().then(() => process.exit(0));
    });
}
