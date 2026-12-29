import type { Context } from "hono";
import { TRPCError } from "@trpc/server";
import { beginPickup } from "../application/mcp/tool";
import { redeemLibraryDownload } from "../application/project/mcp/libraryTransfer";
import { agentErrorStatus } from "../services/quoteAgentTools";
import type { AgentEnv } from "./mcp";

type Pickup = ReturnType<typeof beginPickup>;
type FileResult = Awaited<ReturnType<typeof redeemLibraryDownload>>;
const badRequest = () => new TRPCError({ code: "BAD_REQUEST" });

async function readTicket(request: Request) {
  const { headers, body } = request;
  const origin = headers.get("origin");
  const site = headers.get("sec-fetch-site");
  if ((origin !== null && origin !== new URL(request.url).origin) ||
      (site !== null && site !== "same-origin" && site !== "none"))
    throw new TRPCError({ code: "FORBIDDEN" });
  if (!body || request.url.includes("?") || headers.has("range") || headers.has("if-range") ||
      headers.has("content-encoding") || Number(headers.get("content-length")) > 1024 ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers.get("content-type") ?? "")) throw badRequest();

  const bytes = new Uint8Array(1024);
  const reader = body.getReader();
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > bytes.length - length) {
        void reader.cancel().catch(() => undefined);
        throw badRequest();
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  // Accept only the helper's single ASCII field. JSON.parse alone collapses duplicate keys.
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, length));
  const match = /^[ \t\r\n]*\{[ \t\r\n]*"ticket"[ \t\r\n]*:[ \t\r\n]*"([A-Za-z0-9_-]{43})"[ \t\r\n]*\}[ \t\r\n]*$/.exec(text);
  if (!match) throw badRequest();
  return { ticket: match[1]! };
}

function attachment(c: Context<AgentEnv>, file: FileResult, pickup: Pickup) {
  const outgoing = c.env?.outgoing;
  const signal = c.req.raw.signal;
  let settled = false;
  function settle(outcome: Parameters<FileResult["finish"]>[0]) {
    if (settled) return;
    settled = true;
    signal.removeEventListener("abort", cancel);
    outgoing?.off("finish", sent);
    outgoing?.off("close", cancel);
    outgoing?.off("error", fail);
    try {
      file.finish(outcome);
    } finally {
      pickup.complete(outcome === "server_finished" || outcome === "stream_closed" ? "success" : "error");
    }
  }
  function sent() { settle("server_finished"); }
  function cancel() { settle("cancelled"); }
  function fail() { settle("failed"); }

  try {
    outgoing?.once("finish", sent);
    outgoing?.once("close", cancel);
    outgoing?.once("error", fail);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted || outgoing?.destroyed || outgoing?.writableEnded) {
      cancel();
      throw new TRPCError({ code: "CLIENT_CLOSED_REQUEST" });
    }
    const filename = encodeURIComponent(file.fileName)
      .replace(/['()*]/g, ch => "%" + ch.charCodeAt(0).toString(16).toUpperCase());
    let offset = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (settled) return controller.error(new Error("Transfer closed"));
        if (offset === file.bytes.length) {
          controller.close();
          // Node can read ahead. Only its response finish event confirms server completion.
          if (!outgoing) settle("stream_closed");
          return;
        }
        const chunk = file.bytes.subarray(offset, offset + 64 * 1024);
        offset += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel,
    }, { highWaterMark: 0 });
    return new Response(stream, { headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": "attachment; filename*=UTF-8''" + filename,
      "Content-Length": String(file.fileSize),
      "X-File-Size": String(file.fileSize),
      "X-File-SHA256": file.sha256,
      "X-File-Version": String(file.version),
      "Cache-Control": "private, no-store, no-transform",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) {
    fail();
    throw error;
  }
}

export async function redeemProjectFile(c: Context<AgentEnv>) {
  let pickup: Pickup | undefined;
  try {
    const actor = c.get("principal");
    pickup = beginPickup(actor, c.get("resolveCurrent"));
    const input = await readTicket(c.req.raw);
    const file = await redeemLibraryDownload(Object.freeze({ ...actor.user }), input, pickup.context, c.req.raw.signal);
    // Hand off both receipts together, including response construction failures.
    const active = pickup;
    pickup = undefined;
    return attachment(c, file, active);
  } catch (error) {
    const status = agentErrorStatus(error) as 400 | 401 | 403 | 409 | 412 | 429 | 500 | 503;
    pickup?.complete(status === 401 || status === 403 ? "denied" : "error");
    return c.json({ error: "取件未完成，请核对权限后重新申请" }, status);
  }
}
