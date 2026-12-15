/**
 * 前端与服务端之间的全部 HTTP 调用。
 *
 * 一律使用相对路径 /api/...，由 vite 的 proxy 转发到 127.0.0.1:4319（见 vite.config.ts）。
 * 出错时抛出带服务端错误文本的异常，由界面统一展示。
 */

import type {
  GfResult,
  Overview,
  Rule,
  RulesDocumentPayload,
  SaveRulesResult,
} from "./types.ts";

/** 统一请求封装：非 2xx 时把服务端 { error } 转成异常抛出。 */
async function request<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, init);
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? `请求失败：${response.status}`);
  return payload as T;
}

/** 读取三个槽位的总览与索引文档校验结果。 */
export function fetchOverview(): Promise<Overview> {
  return request<Overview>("/api/overview");
}

/** 只读校验：执行 node Tools/gf.mjs docs --check。 */
export function runCheck(): Promise<GfResult> {
  return request<GfResult>("/api/check", { method: "POST" });
}

/** 重新派生索引表：执行 node Tools/gf.mjs docs，并回读校验结果。 */
export function runDocs(): Promise<GfResult & { docsIndex: GfResult }> {
  return request<GfResult & { docsIndex: GfResult }>("/api/docs", { method: "POST" });
}

/** 在系统文件管理器中打开仓库内目录。 */
export function openDirectory(path: string): Promise<{ ok: boolean; opened: string }> {
  return request<{ ok: boolean; opened: string }>("/api/open", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path }),
  });
}

/** 读取两份 rules.json（仓库级 + GamePrograms 槽位级）。 */
export function fetchRules(): Promise<{ documents: RulesDocumentPayload[] }> {
  return request<{ documents: RulesDocumentPayload[] }>("/api/rules");
}

/** 写回某一份 rules.json 的 rules 数组。服务端会做 id 唯一 / level 合法 / 必填校验。 */
export function saveRules(path: string, rules: Rule[]): Promise<SaveRulesResult> {
  return request<SaveRulesResult>("/api/rules", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path, rules }),
  });
}
