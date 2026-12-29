import { Buffer } from "node:buffer";
import { maxBytes, saveOriginal, validFileName } from "./save.mjs";

const protocol = "2025-11-25";
const jsonLimit = 64 * 1024;
const messages = {
  CONFIG: "请检查下载助手的 HTTPS 站点和个人令牌配置。",
  INPUT: "请提供有效的项目编号和资料编号。",
  AUTH: "身份验证失败，请检查个人令牌。",
  DENIED: "申请或取件未获准，请核对资料和访问权限后重新申请。",
  REQUEST_FAILED: "下载申请未完成，请核对资料和权限后稍后重试。",
  CONFLICT: "资料版本或完整性已变化，请核对最新资料后重新申请。",
  BUSY: "下载服务繁忙，请稍后重新申请。",
  PROTOCOL: "下载响应不符合约定，已停止取件。",
  TIMEOUT: "下载超时，请重新申请。",
  CANCELLED: "已取消下载。",
  TRANSFER: "传输中断，请核对网络后重新申请。",
  SAVE: "文件未能保存，请检查目标目录和可用空间。",
  CLEANUP: "请先在本机核对目标文件和临时文件，再决定是否重试。",
};

// No raw server, filesystem, fetch or abort messages may reach the stdio client.
export class TransferError extends Error {
  constructor(code) {
    const key = typeof code === "string" && Object.hasOwn(messages, code) ? code : "TRANSFER";
    super(messages[key]);
    this.name = "TransferError";
    this.code = key;
  }
}

function fail(code = "PROTOCOL") {
  throw new TransferError(code);
}

function trustedOrigin(origin, token) {
  if (typeof origin !== "string" || !/^https:\/\/(?:[a-z0-9._-]+|\[[a-f0-9:.]+\])(?::\d{1,5})?\/?$/i.test(origin) ||
      typeof token !== "string" || !/^[A-Za-z0-9._-]{1,256}$/.test(token) ||
      process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") fail("CONFIG");
  try {
    return new URL(origin).origin;
  } catch {
    fail("CONFIG");
  }
}

export function parseDownloadInput(input) {
  if (!input || Array.isArray(input) || typeof input !== "object" || Object.keys(input).length !== 2 ||
      !Object.hasOwn(input, "projectId") || !Object.hasOwn(input, "sourceDocumentId")) return null;
  const { projectId, sourceDocumentId } = input;
  if (![projectId, sourceDocumentId].every(n => Number.isSafeInteger(n) && n > 0)) return null;
  return { projectId, sourceDocumentId };
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    fail();
  }
}

async function rpcResult(response, id, touch) {
  if (!response.body || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type")) ||
      Number(response.headers.get("content-length")) > jsonLimit) fail();
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    touch();
    length += chunk.byteLength;
    if (length > jsonLimit) fail();
    chunks.push(chunk);
  }
  const reply = parse(Buffer.concat(chunks).toString("utf8"));
  if (reply?.jsonrpc !== "2.0" || reply.id !== id || "error" in reply || !reply.result) fail();
  return reply.result;
}

function parseGrant(result, input) {
  // RPC deliberately redacts business errors, including quota and service failures.
  if (result.isError === true) fail("REQUEST_FAILED");
  const blocks = result.content;
  if (result.isError !== false || !Array.isArray(blocks) || blocks.length !== 1 ||
      blocks[0]?.type !== "text" || typeof blocks[0].text !== "string") fail();
  const grant = parse(blocks[0].text);
  if (grant?.status !== "issued" || Object.keys(grant).length !== 9 ||
      grant.projectId !== input.projectId || grant.sourceDocumentId !== input.sourceDocumentId ||
      !Number.isSafeInteger(grant.version) || grant.version < 0 || !validFileName(grant.fileName) ||
      !Number.isSafeInteger(grant.fileSize) || grant.fileSize <= 0 || grant.fileSize > maxBytes ||
      typeof grant.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(grant.sha256) ||
      typeof grant.ticket !== "string" || grant.ticket.length !== 43 ||
      Buffer.from(grant.ticket, "base64url").toString("base64url") !== grant.ticket ||
      typeof grant.expiresAt !== "string" || !Number.isFinite(Date.parse(grant.expiresAt)) ||
      new Date(grant.expiresAt).toISOString() !== grant.expiresAt) fail();
  return grant;
}

function checkAttachment(response, grant) {
  const h = response.headers;
  if (!response.body || h.has("content-range") ||
      h.get("content-type")?.toLowerCase() !== "application/octet-stream" ||
      !/^attachment\s*;/i.test(h.get("content-disposition")) ||
      h.get("content-length") !== String(grant.fileSize) ||
      h.get("x-file-size") !== String(grant.fileSize) ||
      h.get("x-file-version") !== String(grant.version) ||
      h.get("x-file-sha256") !== grant.sha256) fail();
}

// One invocation, one grant, one full-body attempt. A retry always starts a fresh handshake.
export async function transferOriginal({ origin, token, input, directory, signal, onConflict }, fetchImpl = globalThis.fetch) {
  const site = trustedOrigin(origin, token);
  const args = parseDownloadInput(input);
  if (!args) fail("INPUT");
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const deadline = setTimeout(cancel, 300_000);
  let idle;
  function touch() {
    clearTimeout(idle);
    idle = setTimeout(cancel, 30_000);
  }

  async function post(path, request, success = 200) {
    controller.signal.throwIfAborted();
    touch();
    const rpc = path === "/api/mcp/rpc";
    const response = await fetchImpl(site + path, {
      method: "POST", redirect: "error", credentials: "omit", cache: "no-store",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        "Accept-Encoding": "identity",
        Accept: rpc ? "application/json, text/event-stream" : "application/octet-stream",
        ...(rpc && request.method !== "initialize" ? { "MCP-Protocol-Version": protocol } : {}),
      },
      body: JSON.stringify(request),
      signal: controller.signal,
    });
    if (response.redirected || (response.url && response.url !== site + path)) fail();
    if (response.status !== success) {
      const codes = { 401: "AUTH", 403: "DENIED", 409: "CONFLICT", 429: "BUSY", 503: "BUSY" };
      fail(codes[response.status] ?? (response.status >= 500 ? "TRANSFER" : "PROTOCOL"));
    }
    if ((response.headers.get("content-encoding") ?? "identity").toLowerCase() !== "identity") fail();
    return response;
  }

  const rpc = (method, params, id) => post("/api/mcp/rpc", { jsonrpc: "2.0", id, method, params }, id ? 200 : 202);
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    if (signal?.aborted) fail("CANCELLED");
    const init = await rpcResult(await rpc("initialize", {
      protocolVersion: protocol, capabilities: {}, clientInfo: { name: "fde-project-download", version: "1.0" },
    }, 1), 1, touch);
    if (init.protocolVersion !== protocol || !init.capabilities?.tools) fail();
    const accepted = await rpc("notifications/initialized");
    await accepted.body?.cancel();
    const reply = await rpcResult(await rpc("tools/call", {
      name: "download_project_file", arguments: args,
    }, 2), 2, touch);
    const grant = parseGrant(reply, args);
    const response = await post("/api/mcp/project-files/redeem", { ticket: grant.ticket });
    checkAttachment(response, grant);
    const body = response.body.pipeThrough(new TransformStream({
      transform(chunk, stream) { touch(); stream.enqueue(chunk); },
      flush() { clearTimeout(idle); },
    }), { signal: controller.signal });
    const { fileName, fileSize, sha256 } = grant;
    return await saveOriginal({
      directory, grant: { fileName, fileSize, sha256 }, body, signal: controller.signal, onConflict,
    });
  } catch (error) {
    if (error?.code === "CLEANUP_FAILED") fail("CLEANUP");
    if (signal?.aborted) fail("CANCELLED");
    if (controller.signal.aborted) fail("TIMEOUT");
    if (error instanceof TransferError) fail(error.code);
    if (error?.code === "CANCELLED") fail("CANCELLED");
    if (error?.code === "INTEGRITY") fail("CONFLICT");
    if (error?.code === "SAVE_FAILED") fail("SAVE");
    fail("TRANSFER");
  } finally {
    signal?.removeEventListener("abort", cancel);
    clearTimeout(deadline);
    clearTimeout(idle);
    cancel();
  }
}
