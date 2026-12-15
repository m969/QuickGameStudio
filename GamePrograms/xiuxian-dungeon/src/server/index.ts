/**
 * server · 进程入口
 *
 * 定位：上线形态的入口。只做三件事：读环境变量、起 app、打印地址。
 *       真正的逻辑在 app.ts —— 这样开发期也能用同一份实现。
 *
 * 环境变量：
 *   PORT          监听端口，默认 4461（避开 vite dev 的 4460）
 *   HOST          监听地址，默认 127.0.0.1
 *   SERVE_CLIENT  "0" 时只跑内核算、不托管静态文件
 *
 * 运行：npm run serve（先 npm run build，否则没有 dist/ 可托管）
 */
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { applyTuning, type Tuning } from "../kernel/index.ts";
import { createAppServer } from "./app.ts";

// 工程根：本文件在 src/server/ 下，向上两级就是根。
const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const port = Number(process.env.PORT ?? 4461);
const host = process.env.HOST ?? "127.0.0.1";
const serveStatic = process.env.SERVE_CLIENT !== "0";

// 联机时服务端也算数值：必须读同一份调参文件，否则两边看到的伤害不一样。
try {
    const raw = await readFile(path.join(root, "public", "data", "tuning.json"), "utf8");
    applyTuning(JSON.parse(raw) as Tuning);
    console.log("[tuning] 已加载 public/data/tuning.json");
} catch {
    // 没有调参文件就用默认值，属正常情况。
}

const app = createAppServer({ root, serveStatic });
const { url } = await app.listen(port, host);

console.log("");
console.log("  仙途副本  server (authoritative kernel)");
console.log(`  ${url}`);
console.log(`  ${url}/api/stream   SSE 快照   ${url}/api/input   POST 意图`);
console.log(`  static client: ${serveStatic ? "由本进程托管 dist/" : "关闭（SERVE_CLIENT=0）"}`);
console.log("");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
        void app.close().then(() => process.exit(0));
    });
}
