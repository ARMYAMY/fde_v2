import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { createAssistant } from "../../scripts/project-mcp-download/assistant.mjs";
import { transferOriginal, TransferError } from "../../scripts/project-mcp-download/transfer.mjs";

const options = { origin: "https://synthetic.invalid", token: "synthetic-credential" };
const folder = resolve(process.env.FDE_TEST_ROOT!, "chosen");
const input = { projectId: 2, sourceDocumentId: 4 };
const saved = { fileName: "说明 (2).txt", fileSize: 4, sha256: "c".repeat(64) };
const call = (args: object = input, id = 3) => ({
  jsonrpc: "2.0", id, method: "tools/call", params: { name: "download_project_file", arguments: args },
});

async function client(transfer: typeof transferOriginal, directory?: string, forms = true) {
  const messages: Record<string, unknown>[] = [];
  const { receive, close } = createAssistant({ ...options, directory }, value => messages.push(value), transfer);
  const latest = () => messages[messages.length - 1];
  await receive({ jsonrpc: "2.0", method: "initialize", id: 1,
    params: { protocolVersion: "2025-11-25", capabilities: forms ? { elicitation: { form: {} } } : {} } });
  await receive({ jsonrpc: "2.0", method: "notifications/initialized" });
  const answer = (content: object, id = latest().id) =>
    receive({ jsonrpc: "2.0", id, result: { action: "accept", content } });
  return { receive, close, messages, latest, answer };
}

it("advertises only the two business IDs and refuses model-provided identity, ticket and destination", async () => {
  const transfer = vi.fn<typeof transferOriginal>();
  const { receive, latest } = await client(transfer);
  await receive({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  expect(latest()).toMatchObject({ result: { tools: [{ name: "download_project_file", inputSchema: {
    additionalProperties: false, required: ["projectId", "sourceDocumentId"],
  } }] } });
  for (const extra of ["directory", "origin", "userId", "token", "ticket", "overwrite"]) {
    await receive(call({ ...input, [extra]: "untrusted" }));
    expect(latest()).toMatchObject({ error: { code: -32602 } });
  }
  expect(transfer).not.toHaveBeenCalled();
});

it("asks before any request and confirms a proposed alternate name; returns only the saved receipt", async () => {
  const transfer = vi.fn<typeof transferOriginal>(async args => {
    expect(args.directory).toBe(folder);
    expect(args.input).toEqual(input);
    const choice = await args.onConflict({ fileName: "说明.txt", suggestedName: saved.fileName }, args.signal!);
    expect(choice).toBe("rename");
    return { ...saved, ticket: "unexposed-ticket" };
  });
  const { receive, latest, answer, messages } = await client(transfer);
  const task = receive(call());
  expect(latest()).toMatchObject({ method: "elicitation/create", params: {
    requestedSchema: { required: ["directory"] },
  } });
  await answer({ directory: folder }, "unrelated-id");
  expect(transfer).not.toHaveBeenCalled();
  await answer({ directory: folder });
  expect(latest()).toMatchObject({ method: "elicitation/create", params: {
    requestedSchema: { required: ["rename"] },
  } });
  await answer({ rename: true });
  await task;
  expect(latest()).toMatchObject({ id: 3, result: { isError: false,
    content: [{ type: "text", text: JSON.stringify({ status: "saved", ...saved }) }] } });
  expect(JSON.stringify(messages)).not.toContain("unexposed-ticket");
  expect(JSON.stringify(messages)).not.toContain(options.token);
  expect(JSON.stringify(latest())).not.toContain("chosen");
});

it("does not invent a default directory, accept a second call or use a cancelled answer", async () => {
  const transfer = vi.fn<typeof transferOriginal>();
  const unsupported = await client(transfer, undefined, false);
  await unsupported.receive(call());
  expect(unsupported.latest()).toMatchObject({ result: { isError: true } });
  const { receive, latest, answer } = await client(transfer);
  const first = receive(call());
  const formId = latest().id;
  await receive(call(input, 4));
  expect(latest()).toMatchObject({ id: 4, result: { isError: true } });
  await receive({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 3 } });
  await first;
  await answer({ directory: folder }, formId);
  expect(transfer).not.toHaveBeenCalled();
});

it("keeps private failure details out of stdio even with a configured directory", async () => {
  const transfer = vi.fn<typeof transferOriginal>()
    .mockRejectedValueOnce(new Error("internal secret"))
    .mockRejectedValueOnce(new TransferError("AUTH"));
  const { receive, latest, messages } = await client(transfer, folder);
  await receive(call());
  expect(latest()).toMatchObject({ result: { isError: true } });
  await receive(call(input, 4));
  expect(latest()).toMatchObject({ result: { isError: true,
    content: [{ text: new TransferError("AUTH").message }] } });
  expect(JSON.stringify(messages)).not.toContain("internal secret");
});
