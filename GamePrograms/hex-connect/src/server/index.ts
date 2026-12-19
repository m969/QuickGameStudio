/**
 * server · 进程入口
 *
 * 定位：上线形态的入口：读环境变量、起 app、打印地址；真正逻辑在 app.ts。
 *
 * 环境变量：
 *   PORT                          监听端口，默认 4541（避开 vite dev 的 4540）
 *   HOST                          监听地址，默认 127.0.0.1（同网段联机用 0.0.0.0）
 *   SERVE_CLIENT                  "0" 时不托管 dist/ 静态文件
 *   PINPLAY_URL                   接入的 PinPlay 服务地址，默认 http://localhost:3001
 *   PINPLAY_GAME_ID               登记的游戏 id，默认 hex-connect
 *   PINPLAY_GAME_VERSION          登记的版本，默认 0.1.0
 *   PINPLAY_WEBHOOK_SECRET        登记得到的 HMAC 回调密钥（未配置时回调禁用并告警）
 *   PINPLAY_ABORT_GRACE_SECONDS   双方都曾在线后同时断线多久触发 session.aborted，默认 90
 *
 * 运行：npm run serve（先 npm run build，否则没有 dist/ 可托管）
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAppServer } from "./app.ts";
import { loadPinPlayConfig } from "./pinplay.ts";

const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const port = Number(process.env.PORT ?? 4541);
const host = process.env.HOST ?? "127.0.0.1";
const serveStatic = process.env.SERVE_CLIENT !== "0";

const pinplay = loadPinPlayConfig();
const app = createAppServer({ root, serveStatic, pinplay });
const { url } = await app.listen(port, host);

console.log("");
console.log("  Hex 连阵  server (online rooms + PinPlay)");
console.log(`  ${url}`);
console.log(`  ${url}/api/stream?room=&sid=   SSE 房间快照（独立在线对战）`);
console.log(`  ${url}/api/input?room=&sid=    POST 意图（独立在线对战）`);
console.log(`  ${url}/play?pinplay_ticket=    PinPlay 第三方入口`);
console.log(`  PinPlay: ${pinplay.url} · gameId=${pinplay.gameId} v${pinplay.gameVersion} · 回调=${pinplay.webhookSecret ? "已启用" : "禁用（未配置 PINPLAY_WEBHOOK_SECRET）"}`);
console.log(`  static client: ${serveStatic ? "由本进程托管 dist/" : "关闭（SERVE_CLIENT=0）"}`);
console.log("");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
        void app.close().then(() => process.exit(0));
    });
}
