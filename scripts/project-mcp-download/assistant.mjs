import { isAbsolute } from "node:path";
import { parseDownloadInput, transferOriginal, TransferError } from "./transfer.mjs";

const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const idField = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const tool = {
  name: "download_project_file",
  description: "把获授权的项目原件保存到本机。未指定目录时询问用户，同名只在确认后另存。",
  inputSchema: {
    type: "object", additionalProperties: false, required: ["projectId", "sourceDocumentId"],
    properties: { projectId: idField, sourceDocumentId: idField },
  },
};

// Elicitation belongs to the local client. No model arguments or remote response
// can supply an origin, a credential, a directory or an overwrite decision.
export function createAssistant({ origin, token, directory }, write, transfer = transferOriginal) {
  let initialized = false, forms = false, active, pending, serial = 0, closed = false;
  const send = message => { if (!closed) write(message); };
  const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
  const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });
  const result = (id, text, isError = true) => reply(id, { content: [{ type: "text", text }], isError });

  function ask(message, key, field, signal) {
    signal.throwIfAborted();
    const id = "save-" + ++serial;
    return new Promise(resolve => {
      function done(value) {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        pending = undefined;
        resolve(value);
      }
      const cancel = () => done(null);
      const timer = setTimeout(cancel, 120_000);
      signal.addEventListener("abort", cancel, { once: true });
      pending = { id, done };
      send({ jsonrpc: "2.0", id, method: "elicitation/create", params: {
        message, requestedSchema: { type: "object", properties: { [key]: field }, required: [key] },
      } });
    });
  }

  async function download(id, input, signal) {
    let folder = directory;
    if (!folder) {
      if (!forms) return result(id, "请在本机指定 FDE_MCP_DOWNLOAD_DIR，或使用支持表单询问的客户端。");
      const answer = await ask("请指定现有本地目录以保存项目原件。", "directory",
        { type: "string", title: "目录绝对路径", minLength: 1, maxLength: 4096 }, signal);
      folder = answer?.directory;
      if (!folder) return result(id, "已取消下载。");
    }
    if (typeof folder !== "string" || !isAbsolute(folder) || /^[/\\]{2}/.test(folder) ||
        folder.includes("\0") || folder.split(/[/\\]/).includes(".."))
      return result(id, "请选择本机上的绝对目录。");
    const saved = await transfer({
      origin, token, input, directory: folder, signal,
      async onConflict({ suggestedName }, transferSignal) {
        if (!forms) {
          active.conflictWithoutForm = true;
          return "cancel";
        }
        const answer = await ask("已有同名文件，是否保留原文件并另存为「" + suggestedName + "」？",
          "rename", { type: "boolean", title: "确认另存", default: false }, transferSignal);
        return answer?.rename === true ? "rename" : "cancel";
      },
    });
    // Deliberately project a receipt, never the grant, full local path or bytes.
    return result(id, JSON.stringify({ status: "saved", fileName: saved.fileName,
      fileSize: saved.fileSize, sha256: saved.sha256 }), false);
  }

  async function receive(message) {
    if (closed) return;
    if (message?.jsonrpc !== "2.0" || Array.isArray(message)) return fail(null, -32600, "Invalid Request");
    const { id, method, params } = message;
    if (method === undefined) {
      if (pending && id === pending.id) {
        const answer = message.result;
        pending.done(!message.error && answer?.action === "accept" ? answer.content : null);
      }
      return;
    }
    if (id === undefined) {
      if (method === "notifications/cancelled" && active && params?.requestId === active.id)
        active.controller.abort();
      return;
    }
    if (typeof id !== "string" && !Number.isSafeInteger(id)) return fail(null, -32600, "Invalid Request");
    if (method === "ping") return reply(id, {});
    if (method === "initialize" && !initialized) {
      const version = versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0];
      const capability = params?.capabilities?.elicitation;
      forms = version !== "2025-03-26" && !!capability &&
        (Object.keys(capability).length === 0 || !!capability.form);
      initialized = true;
      return reply(id, { protocolVersion: version, capabilities: { tools: {} },
        serverInfo: { name: "fde-project-download", version: "1.0" } });
    }
    if (!initialized) return fail(id, -32600, "Initialize first");
    if (method === "tools/list") return reply(id, { tools: [tool] });
    if (method !== "tools/call") return fail(id, -32601, "Method not found");
    const input = params?.name === tool.name ? parseDownloadInput(params?.arguments) : null;
    if (!input) return fail(id, -32602, "请仅提供项目编号和资料编号。");
    if (active) return result(id, "已有下载进行中，请稍后再试。");
    const controller = new AbortController();
    active = { id, controller };
    try {
      await download(id, input, controller.signal);
    } catch (error) {
      if (active.conflictWithoutForm && error instanceof TransferError && error.code === "CANCELLED")
        result(id, "已有同名文件，已保留原文件。请改选目录或使用支持表单的客户端确认另存。");
      else result(id, error instanceof TransferError ? error.message : "下载未完成，请核对后重新申请。");
    } finally {
      active = undefined;
    }
  }

  function close() {
    closed = true;
    active?.controller.abort();
  }
  return { receive, close };
}
