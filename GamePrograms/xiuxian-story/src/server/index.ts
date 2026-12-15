/**
 * server · 进程入口
 *
 * 定位：只做三件事——读环境变量、起 app、打印地址。真正的逻辑在 app.ts。
 *
 * 环境变量：PORT（默认 4481）/ HOST（默认 127.0.0.1）/ SERVE_CLIENT（"0" 关闭静态托管）
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAppServer } from "./app.ts";

const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const port = Number(process.env.PORT ?? 4481);
const host = process.env.HOST ?? "127.0.0.1";
const serveStatic = process.env.SERVE_CLIENT !== "0";

const app = createAppServer({ root, serveStatic });
const { url } = await app.listen(port, host);

console.log("");
console.log("  问心  save server");
console.log(`  ${url}`);
console.log("  GET/PUT/DELETE /api/save   存档读写");
console.log("");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
        void app.close().then(() => process.exit(0));
    });
}
