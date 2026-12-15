import { randomUUID } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ValidationError, validateWorldConfig } from "../kernel/model.ts";

// 本文件在 src/server/，工程根是上两级。
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MAX_JSON_BYTES = 1024 * 1024;
const DEFAULT_ORIGINS = new Set([
  "http://localhost:1421",
  "http://127.0.0.1:1421",
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(value));
}

function applyCors(request, response, allowedOrigins) {
  const origin = request.headers.origin;
  if (origin && !allowedOrigins.has(origin)) {
    sendJson(response, 403, { error: "请求来源不被本地配置服务允许" });
    return false;
  }
  if (origin) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
    response.setHeader("Access-Control-Allow-Methods", "GET, PUT, POST, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }
  if (request.method === "OPTIONS") {
    response.writeHead(204);
    response.end();
    return false;
  }
  return true;
}

async function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    request.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_JSON_BYTES) {
        settled = true;
        reject(new HttpError(413, "配置内容超过大小限制"));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    request.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

const configPath = (root) => path.join(root, "data", "world", "world.config.json");

async function readConfig(root) {
  return validateWorldConfig(JSON.parse(await readFile(configPath(root), "utf8")));
}

async function writeConfig(root, config) {
  const filename = configPath(root);
  await mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  await rename(temporary, filename);
}

export function createServer({ root = PROJECT_ROOT, allowedOrigins = DEFAULT_ORIGINS } = {}) {
  return createHttpServer(async (request, response) => {
    if (!applyCors(request, response, allowedOrigins)) return;
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method === "GET" && url.pathname === "/api/health") {
        sendJson(response, 200, { status: "ok" });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/world-config") {
        sendJson(response, 200, await readConfig(root));
        return;
      }
      if (request.method === "PUT" && url.pathname === "/api/world-config") {
        let parsed;
        try {
          parsed = JSON.parse((await readBody(request)).toString("utf8"));
        } catch (error) {
          if (error instanceof HttpError) throw error;
          throw new HttpError(400, "请求内容不是有效 JSON");
        }
        const config = validateWorldConfig(parsed);
        await writeConfig(root, config);
        sendJson(response, 200, config);
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/world-config/export") {
        const config = await readConfig(root);
        const filename = path.join(root, "export", "persistent-world-config.json");
        await mkdir(path.dirname(filename), { recursive: true });
        await writeFile(filename, `${JSON.stringify(config, null, 2)}\n`, "utf8");
        sendJson(response, 200, { path: "export/persistent-world-config.json" });
        return;
      }
      sendJson(response, 404, { error: "找不到本地配置接口" });
    } catch (error) {
      const status =
        error instanceof HttpError ? error.status : error instanceof ValidationError ? 400 : 500;
      if (status >= 500) console.error("本地配置服务错误：", error);
      sendJson(response, status, {
        error: error instanceof Error ? error.message : "发生未知服务错误",
      });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const server = createServer();
  server.listen(4317, "127.0.0.1", () => {
    console.log("持久世界配置服务已启动：http://127.0.0.1:4317");
  });
  server.on("error", (error) => {
    console.error("本地配置服务启动失败：", error);
    process.exitCode = 1;
  });
}
