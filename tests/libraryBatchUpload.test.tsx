// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { selectBatchFile, submitBatchItem } from "../src/features/project/library/batchUpload";
afterEach(() => vi.unstubAllGlobals());
const item = () => selectBatchFile(new File(["synthetic"], "fixture.txt"), "需求分析");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
it("distinguishes deliberate selections from stable retries and never reuploads confirmed success", async () => {
  const selected = item();
  expect(item().id).not.toBe(selected.id);
  const fetcher = vi.fn().mockResolvedValue(json({ operationId: selected.id, item: { id: 7 } }, 201));
  vi.stubGlobal("fetch", fetcher);
  const saved = await submitBatchItem(selected, 1, async () => 3);
  expect(saved.state).toBe("saved");
  expect(await submitBatchItem(saved, 1, async () => 4)).toEqual(saved);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("recovers a lost successful response by query without a second POST", async () => {
  const selected = item();
  const fetcher = vi.fn().mockRejectedValueOnce(Error("lost")).mockResolvedValueOnce(json({
    operation: { operationId: selected.id, state: "saved", sourceDocumentId: 8 },
  }));
  vi.stubGlobal("fetch", fetcher);
  expect(await submitBatchItem(selected, 1, async () => 0)).toMatchObject({ state: "saved", sourceDocumentId: 8 });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[1][0]).toContain("/uploads/" + selected.id);
});
it("keeps unknown null or inaccessible receipts unknown and does not POST", async () => {
  for (const response of [json({ operation: null }), json({ error: "denied" }, 403)]) {
    const fetcher = vi.fn().mockResolvedValue(response);
    vi.stubGlobal("fetch", fetcher);
    const result = await submitBatchItem({ ...item(), state: "unknown" }, 1, async () => 0);
    expect(result.state).toBe("unknown");
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
});
it("retries a definite failure with the exact ID, date, stage and a fresh version", async () => {
  const selected = { ...item(), state: "failed" as const };
  const fetcher = vi.fn().mockResolvedValueOnce(json({ operation: { operationId: selected.id, state: "failed" } }))
    .mockResolvedValueOnce(json({ operationId: selected.id, item: { id: 9 } },201));
  vi.stubGlobal("fetch", fetcher);
  expect((await submitBatchItem(selected, 1, async () => 6)).state).toBe("saved");
  const form = fetcher.mock.calls[1][1].body as FormData;
  expect(form.get("operationId")).toBe(selected.id);
  expect(form.get("occurredAt")).toBe(selected.occurredAt);
  expect(form.get("materialStage")).toBe(selected.stage);
  expect(form.get("expectedProjectVersion")).toBe("6");
});

it("preserves a definite pre-upload failure across lookup and version outages", async () => {
  const selected = item();
  const version = vi.fn().mockRejectedValueOnce(Error("version offline"))
    .mockRejectedValueOnce(Error("version still offline")).mockResolvedValue(4);
  const fetcher = vi.fn().mockRejectedValueOnce(Error("lookup offline"))
    .mockResolvedValueOnce(json({ operation: null })).mockResolvedValueOnce(json({ operation: null }))
    .mockResolvedValueOnce(json({ operationId: selected.id, item: { id: 9 } }, 201));
  vi.stubGlobal("fetch", fetcher);
  let current = selected;
  for (let attempt = 0; attempt < 3; attempt++) {
    current = await submitBatchItem(current, 1, version);
    expect(current).toMatchObject({ id: selected.id, state: "failed" });
    expect(fetcher.mock.calls.every(([, init]) => init.method !== "POST")).toBe(true);
  }
  expect(await submitBatchItem(current, 1, version)).toMatchObject({ id: selected.id, state: "saved" });
  const post = fetcher.mock.calls.filter(([, init]) => init.method === "POST");
  expect(post).toHaveLength(1);
  expect(post[0][1].body.get("operationId")).toBe(selected.id);
});

it("reports a plain-text 413 without querying an operation that never reached the application", async () => {
  const selected = item();
  const fetcher = vi.fn().mockResolvedValue(new Response("Request Entity Too Large", { status: 413 }));
  vi.stubGlobal("fetch", fetcher);
  expect(await submitBatchItem(selected, 1, async () => 0)).toMatchObject({
    id: selected.id, state: "failed", message: expect.stringContaining("50 MiB"),
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each([201, 502])("reconciles an unreadable HTTP %i upload response before reporting a result", async status => {
  const selected = item();
  const fetcher = vi.fn().mockResolvedValueOnce(new Response("not JSON", { status }))
    .mockResolvedValueOnce(json({ operation: null }));
  vi.stubGlobal("fetch", fetcher);
  expect(await submitBatchItem(selected, 1, async () => 0)).toMatchObject({ id: selected.id, state: "unknown" });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[1][0]).toContain("/uploads/" + selected.id);
});
