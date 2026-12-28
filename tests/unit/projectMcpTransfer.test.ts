import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { TransferError, transferOriginal } from "../../scripts/project-mcp-download/transfer.mjs";

const origin = "https://fixture.invalid:8443";
const token = "synthetic-test-credential";
const source = "合成资料\r\n";
const input = { projectId: 8, sourceDocumentId: 51 };
const file = {
  fileName: "中文 #1.txt", fileSize: Buffer.byteLength(source),
  sha256: createHash("sha256").update(source).digest("hex"),
};
const grant = {
  ...input, ...file, version: 0, status: "issued",
  ticket: Buffer.alloc(32, 11).toString("base64url"),
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};

function binary(body: BodyInit = source, headers: Record<string, string> = {}) {
  return new Response(body, {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(file.fileName),
      "content-length": String(file.fileSize),
      "x-file-size": String(file.fileSize), "x-file-version": "0", "x-file-sha256": file.sha256,
      ...headers,
    },
  });
}

function application(change: Partial<typeof grant> = {}) {
  return Response.json({
    jsonrpc: "2.0", id: 2,
    result: { isError: false, content: [{ type: "text", text: JSON.stringify({ ...grant, ...change }) }] },
  });
}

// Only in-process responses. Invocations are numbered to catch hidden retries or skipped handshakes.
function endpoint(pickup = binary(), issue = application()) {
  const responses = [
    Response.json({
      jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } },
    }),
    new Response(null, { status: 202 }), issue, pickup,
  ];
  return vi.fn(async (_url: string, _init: RequestInit) => {
    const response = responses.shift();
    if (!response) throw Error("unexpected additional request");
    return response;
  });
}

async function options() {
  const directory = await mkdtemp(join(process.env.FDE_TEST_ROOT!, "mcp-transfer-"));
  return { origin, token, input, directory, onConflict: async () => "cancel" as const };
}

it("uses only the configured origin and returns a verified receipt after publishing the original", async () => {
  const opts = await options(), fetch = endpoint();
  const receipt = await transferOriginal(opts, fetch);
  expect(receipt).toEqual(file);
  expect(await readFile(join(opts.directory, file.fileName))).toEqual(Buffer.from(source));
  expect(await readdir(opts.directory)).toEqual([file.fileName]);
  const rpc = origin + "/api/mcp/rpc";
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([rpc, rpc, rpc, origin + "/api/mcp/project-files/redeem"]);
  for (const [, init] of fetch.mock.calls) {
    expect(init).toMatchObject({ method: "POST", redirect: "error", credentials: "omit", cache: "no-store" });
    const headers = new Headers(init.headers);
    expect(headers.get("Authorization")).toBe("Bearer " + token);
    expect(headers.get("Range")).toBeNull();
    expect(headers.get("Accept-Encoding")).toBe("identity");
    expect(String(init.body)).not.toContain(token);
  }
  const requests = fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
  expect(requests[0]).toMatchObject({ id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } });
  expect(requests[1]).toEqual({ jsonrpc: "2.0", method: "notifications/initialized" });
  expect(requests[2]).toEqual({
    jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "download_project_file", arguments: input },
  });
  expect(requests[3]).toEqual({ ticket: grant.ticket });
});

it("rejects non-origin configuration, unsafe credentials and forged inputs before sending anything", async () => {
  const opts = await options(), fetch = endpoint();
  for (const origin of ["http://fixture.invalid", "https://name:p@fixture.invalid", "https://fixture.invalid/?q",
    "https://fixture.invalid/..", "https://fixture.invalid#fragment", "https://fixture.invalid\\other"]) {
    await expect(transferOriginal({ ...opts, origin }, fetch)).rejects.toMatchObject({ code: "CONFIG" });
  }
  await expect(transferOriginal({ ...opts, token: "x\nx" }, fetch)).rejects.toMatchObject({ code: "CONFIG" });
  for (const bad of [{ ...input, actor: 3 }, { ...input, projectId: 0 }, { ...input, sourceDocumentId: 1.1 },
    { ...input, url: "https://elsewhere.invalid" }]) {
    await expect(transferOriginal({ ...opts, input: bad }, fetch)).rejects.toMatchObject({ code: "INPUT" });
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("fails closed on a mismatched grant, invalid RPC or oversized chunked JSON before redemption", async () => {
  const opts = await options();
  for (const issue of [
    application({ projectId: 4 }), application({ sourceDocumentId: 70 }), application({ fileName: "../x.txt" }),
    application({ version: -1 }), application({ fileSize: 50 * 1024 ** 2 + 1 }), application({ sha256: "wrong" }),
    application({ ticket: "x".repeat(43) }), application({ expiresAt: "bad" }),
    Response.json({ jsonrpc: "2.0", id: 1, result: {} }),
    Response.json({ jsonrpc: "2.0", id: 2, result: { isError: true, content: [{ text: token }] } }),
    Response.json({ jsonrpc: "2.0", id: 2, result: { isError: false, content: [{ type: "text", text: token }] } }),
    new Response(" ".repeat(65537) + await application().text(), { headers: { "Content-Type": "application/json" } }),
  ]) {
    const fetch = endpoint(binary(), issue);
    await expect(transferOriginal(opts, fetch)).rejects.toBeInstanceOf(TransferError);
    expect(fetch).toHaveBeenCalledTimes(3);
  }
  expect(await readdir(opts.directory)).toEqual([]);
});

it("rejects redirects, partial or changed versions, sizes, encodings and digests without saving", async () => {
  const opts = await options();
  for (const pickup of [
    Response.redirect("https://elsewhere.invalid/"), new Response(source, { status: 206 }),
    ...["content-length", "content-type", "content-encoding", "content-range", "content-disposition",
      "x-file-size", "x-file-version", "x-file-sha256"].map(name => binary(source, { [name]: "other" })),
  ]) {
    const fetch = endpoint(pickup);
    await expect(transferOriginal(opts, fetch)).rejects.toMatchObject({ code: "PROTOCOL" });
    expect(fetch).toHaveBeenCalledTimes(4);
  }
  expect(await readdir(opts.directory)).toEqual([]);
});

it("never passes raw replies, errors or credentials to stdio", async () => {
  const opts = await options();
  const sensitive = token + grant.ticket + source + opts.directory;
  const rejected = endpoint(binary(), Response.json({ jsonrpc: "2.0", id: 2,
    result: { isError: true, content: [{ type: "text", text: sensitive }] } }));
  const failure = await transferOriginal(opts, rejected).catch(error => error);
  expect(failure.code).toBe("REQUEST_FAILED");
  expect(failure.message).not.toContain(token);
  expect(rejected).toHaveBeenCalledTimes(3);
  const fail = async () => { throw new Error(sensitive); };
  for (const fetch of [fail, endpoint(new Response(sensitive, { status: 403 }))]) {
    const error = await transferOriginal(opts, fetch).catch(e => e);
    expect(error).toBeInstanceOf(TransferError);
    expect(error.code).toBe(fetch === fail ? "TRANSFER" : "DENIED");
    for (const secret of [token, grant.ticket, source, opts.directory]) {
      expect(String(error.message) + JSON.stringify(error)).not.toContain(secret);
    }
  }
});

it("after a broken stream requires a new invocation and a fresh grant, without reusing partial bytes", async () => {
  const opts = await options();
  const broken = new ReadableStream({
    start(stream) { stream.enqueue(new Uint8Array([1, 2])); },
    pull(stream) { stream.error(Error("simulated offline")); },
  });
  const first = endpoint(binary(broken));
  await expect(transferOriginal(opts, first)).rejects.toMatchObject({ code: "TRANSFER" });
  expect(first).toHaveBeenCalledTimes(4);
  expect(await readdir(opts.directory)).toEqual([]);
  const ticket = Buffer.alloc(32, 25).toString("base64url");
  const retry = endpoint(binary(), application({ ticket }));
  await expect(transferOriginal(opts, retry)).resolves.toEqual(file);
  expect(JSON.parse(String(retry.mock.calls[3][1].body))).toEqual({ ticket });
  expect(await readFile(join(opts.directory, file.fileName))).toEqual(Buffer.from(source));
});

it("keeps cancellation linked while waiting for a local name decision", async () => {
  const opts = await options(), controller = new AbortController();
  await transferOriginal(opts, endpoint());
  let cancelled = false;
  await expect(transferOriginal({
    ...opts, signal: controller.signal,
    async onConflict(_names, signal) {
      controller.abort();
      cancelled = signal.aborted;
      return "rename";
    },
  }, endpoint())).rejects.toMatchObject({ code: "CANCELLED" });
  expect(cancelled).toBe(true);
  expect(await readdir(opts.directory)).toEqual([file.fileName]);
});

it("cancels a pending request on explicit abort or timeout", async () => {
  const opts = await options();
  const waiting = vi.fn((_url: string, req: RequestInit) => new Promise<Response>((_, reject) => {
    req.signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  }));
  const controller = new AbortController();
  const cancelled = transferOriginal({ ...opts, signal: controller.signal }, waiting);
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ code: "CANCELLED" });
  vi.useFakeTimers();
  try {
    const timed = expect(transferOriginal(opts, waiting)).rejects.toMatchObject({ code: "TIMEOUT" });
    await vi.advanceTimersByTimeAsync(30_001);
    await timed;
  } finally {
    vi.useRealTimers();
  }
  expect(waiting).toHaveBeenCalledTimes(2);
});
