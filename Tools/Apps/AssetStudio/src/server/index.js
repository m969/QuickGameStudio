import { randomUUID } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { access, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ASSET_ID_PATTERN, ValidationError, isRecord, validateAssetDocument } from "../kernel/model.ts";

// 本文件在 src/server/，工程根是上两级。
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_GLB_BYTES = 100 * 1024 * 1024;
const DEFAULT_ORIGINS = new Set([
  "http://localhost:1420",
  "http://127.0.0.1:1420",
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function validateGlb(buffer) {
  if (
    buffer.length < 20 ||
    buffer.length > MAX_GLB_BYTES ||
    buffer.readUInt32LE(0) !== 0x46546c67 ||
    buffer.readUInt32LE(4) !== 2 ||
    buffer.readUInt32LE(8) !== buffer.length ||
    buffer.readUInt32LE(12) % 4 !== 0 ||
    buffer.readUInt32LE(16) !== 0x4e4f534a ||
    20 + buffer.readUInt32LE(12) > buffer.length
  ) {
    throw new HttpError(400, "文件不是有效的 GLB 2.0，或超过 100 MB 限制");
  }
  const jsonChunk = buffer.toString("utf8", 20, 20 + buffer.readUInt32LE(12));
  const jsonEnd = 20 + buffer.readUInt32LE(12);
  if (jsonEnd !== buffer.length) {
    if (
      jsonEnd + 8 > buffer.length ||
      buffer.readUInt32LE(jsonEnd) % 4 !== 0 ||
      buffer.readUInt32LE(jsonEnd + 4) !== 0x004e4942 ||
      jsonEnd + 8 + buffer.readUInt32LE(jsonEnd) !== buffer.length
    ) {
      throw new HttpError(400, "GLB 的二进制数据块格式无效");
    }
  }
  let document;
  try {
    document = JSON.parse(jsonChunk);
  } catch {
    throw new HttpError(400, "GLB 的 JSON 数据块格式无效");
  }
  if (!isRecord(document) || !isRecord(document.asset) || document.asset.version !== "2.0") {
    throw new HttpError(400, "GLB 缺少 glTF 2.0 资源声明");
  }
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(value));
}

async function readRequestBody(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;

    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        if (!settled) {
          settled = true;
          reject(new HttpError(413, "请求内容超过大小限制"));
        }
        request.resume();
        return;
      }
      if (!settled) chunks.push(chunk);
    });
    request.on("end", () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });
    request.on("error", (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
  });
}

async function readDocument(root, id) {
  const type = id.startsWith("character.") ? "characters" : "weapons";
  const filename = path.join(root, "data", type, `${id}.json`);
  const contents = await readFile(filename, "utf8");
  return validateAssetDocument(JSON.parse(contents), id);
}

async function writeDocument(root, document) {
  const type = document.type === "character" ? "characters" : "weapons";
  const filename = path.join(root, "data", type, `${document.id}.json`);
  await mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  await rename(temporary, filename);
}

async function readCatalog(root) {
  const assets = [];
  for (const [type, directory] of [
    ["character", "characters"],
    ["weapon", "weapons"],
  ]) {
    let entries;
    try {
      entries = await readdir(path.join(root, "data", directory));
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
    const filenames = entries.filter((filename) => filename.endsWith(".json"));
    for (const filename of filenames) {
      const id = filename.slice(0, -".json".length);
      const document = await readDocument(root, id);
      if (document.type !== type) {
        throw new Error(`资源文件 ${filename} 的类型与目录不匹配`);
      }
      assets.push(document);
    }
  }
  return assets.sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
}

async function readGlb(request) {
  const contentType = request.headers["content-type"];
  if (contentType !== "model/gltf-binary") {
    throw new HttpError(415, "模型上传仅接受 model/gltf-binary");
  }
  const buffer = await readRequestBody(request, MAX_GLB_BYTES);
  validateGlb(buffer);
  return buffer;
}

function applyCors(request, response, allowedOrigins) {
  const origin = request.headers.origin;
  if (origin && !allowedOrigins.has(origin)) {
    sendJson(response, 403, { error: "请求来源不被本地资源服务允许" });
    return false;
  }

  if (origin) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
    response.setHeader("Access-Control-Allow-Methods", "GET, PUT, POST, OPTIONS");
    response.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type",
    );
  }

  if (request.method === "OPTIONS") {
    response.writeHead(204);
    response.end();
    return false;
  }
  return true;
}

export function createServer({
  root = PROJECT_ROOT,
  allowedOrigins = DEFAULT_ORIGINS,
} = {}) {
  return createHttpServer(async (request, response) => {
    if (!applyCors(request, response, allowedOrigins)) return;

    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const pathname = url.pathname;

      if (request.method === "GET" && pathname === "/api/health") {
        sendJson(response, 200, { status: "ok" });
        return;
      }
      if (request.method === "GET" && pathname === "/api/catalog") {
        sendJson(response, 200, await readCatalog(root));
        return;
      }

      const itemMatch = pathname.match(/^\/api\/items\/([^/]+)$/);
      if (request.method === "PUT" && itemMatch) {
        const id = decodeURIComponent(itemMatch[1]);
        const body = await readRequestBody(request, MAX_JSON_BYTES);
        let parsed;
        try {
          parsed = JSON.parse(body.toString("utf8"));
        } catch {
          throw new HttpError(400, "请求内容不是有效 JSON");
        }
        const document = validateAssetDocument(parsed, id);
        if (document.model) {
          await access(path.join(root, document.model), constants.F_OK);
        }
        await writeDocument(root, document);
        sendJson(response, 200, document);
        return;
      }

      const modelMatch = pathname.match(/^\/api\/models\/([^/]+)$/);
      if (modelMatch) {
        const id = decodeURIComponent(modelMatch[1]);
        if (!ASSET_ID_PATTERN.test(id)) {
          throw new HttpError(400, "资源 ID 无效");
        }
        const document = await readDocument(root, id);
        const modelPath = path.join(root, "assets", id, "model.glb");

        if (request.method === "GET") {
          let contents;
          try {
            contents = await readFile(modelPath);
          } catch (error) {
            if (error?.code === "ENOENT") {
              throw new HttpError(404, "该资源尚未导入 GLB 模型");
            }
            throw error;
          }
          response.writeHead(200, {
            "Content-Type": "model/gltf-binary",
            "Content-Length": contents.length,
            "Cache-Control": "no-store",
          });
          response.end(contents);
          return;
        }
        if (request.method === "PUT") {
          const contents = await readGlb(request);
          await mkdir(path.dirname(modelPath), { recursive: true });
          await writeFile(modelPath, contents);
          const updated = {
            ...document,
            model: `assets/${id}/model.glb`,
          };
          await writeDocument(root, updated);
          sendJson(response, 200, updated);
          return;
        }
      }

      if (request.method === "POST" && pathname === "/api/export") {
        const assets = await readCatalog(root);
        const warnings = [];
        for (const asset of assets) {
          if (!asset.model) {
            warnings.push(`${asset.id} 尚未绑定 GLB 模型`);
            continue;
          }
          try {
            await access(path.join(root, asset.model), constants.F_OK);
          } catch {
            warnings.push(`${asset.id} 的模型文件不存在`);
          }
        }

        const manifest = {
          schemaVersion: 1,
          generatedAt: new Date().toISOString(),
          assets,
        };
        const manifestPath = path.join(root, "export", "manifest.json");
        await mkdir(path.dirname(manifestPath), { recursive: true });
        await writeFile(
          manifestPath,
          `${JSON.stringify(manifest, null, 2)}\n`,
          "utf8",
        );
        sendJson(response, 200, {
          path: "export/manifest.json",
          warnings,
        });
        return;
      }

      sendJson(response, 404, { error: "找不到请求的本地资源接口" });
    } catch (error) {
      const status =
        error instanceof HttpError ? error.status : error instanceof ValidationError ? 400 : 500;
      if (status >= 500) console.error("本地资源服务错误：", error);
      sendJson(response, status, {
        error: error instanceof Error ? error.message : "发生未知服务错误",
      });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const server = createServer();
  server.listen(4318, "127.0.0.1", () => {
    console.log("本地资源服务已启动：http://127.0.0.1:4318");
  });
  server.on("error", (error) => {
    console.error("本地资源服务启动失败：", error);
    process.exitCode = 1;
  });
}
