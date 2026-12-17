// @vitest-environment happy-dom
import { createHash } from "node:crypto";
import { fileDigest } from "../src/features/project/library/libraryFileDigest";
import { readUploads, recoveryKey, trackUpload } from "../src/features/project/library/uploadRecovery";
import { afterEach, expect, it, vi } from "vitest";
import { selectBatchFile, submitBatchItem } from "../src/features/project/library/batchUpload";
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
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
it.each(["null", "pending", "denied", "mismatch", "invalid", "offline"])(
  "bounds %s receipt checks without claiming success or starting a POST", async kind => {
    vi.useFakeTimers();
    const selected = item();
    const fetcher = vi.fn(async () => {
      if (kind === "offline") throw Error("offline");
      if (kind === "denied") return json({ error: "denied" }, 403);
      return json({ operation: kind === "null" ? null : {
        operationId: kind === "mismatch" ? "another" : selected.id,
        state: kind === "pending" ? "pending" : "saved", sourceDocumentId: kind === "invalid" ? 0 : 8,
      } });
    });
    vi.stubGlobal("fetch", fetcher);
    const work = submitBatchItem({ ...selected, state: "unknown" }, 1, async () => 0);
    await vi.runAllTimersAsync();
    const result = await work;
    expect(result).toMatchObject({ state: "unknown", message: expect.stringContaining("无法确认") });
    expect(fetcher).toHaveBeenCalledTimes(kind === "denied" ? 1 : 4);
    if (kind === "pending") {
      const retry = submitBatchItem(result, 1, async () => 0, { retry: true });
      await vi.runAllTimersAsync();
      expect((await retry).pending).toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(8);
    }
    for (const call of vi.mocked(fetch).mock.calls) expect(call[1]?.method).toBe("GET");
  }
);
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

it.each([201, 500, 502])("recovers from unreadable HTTP %i, null and pending before success", async status => {
  vi.useFakeTimers();
  const selected = item();
  const fetcher = vi.fn().mockResolvedValueOnce(new Response("not JSON", { status }))
    .mockResolvedValueOnce(json({ operation: null }))
    .mockResolvedValueOnce(json({ operation: { operationId: selected.id, state: "pending" } }))
    .mockResolvedValueOnce(json({ operation: { operationId: selected.id, state: "saved", sourceDocumentId: 7 } }));
  vi.stubGlobal("fetch", fetcher);
  const work = submitBatchItem(selected, 1, async () => 0, { actorId: 3 });
  await vi.runAllTimersAsync();
  expect(await work).toMatchObject({ id: selected.id, state: "saved", sourceDocumentId: 7 });
  expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual(["POST", "GET", "GET", "GET"]);
  for (const [url, init] of fetcher.mock.calls.slice(1)) {
    expect(url).toContain("/uploads/" + selected.id);
    expect(init.headers["X-Upload-Actor"]).toBe("3");
  }
});

it("only resends after explicit retry and fresh lookup, reusing the same file parameters", async () => {
  vi.useFakeTimers();
  const selected = item();
  const fetcher = vi.fn().mockRejectedValueOnce(Error("connection reset"))
    .mockImplementation(async () => json({ operation: null }));
  vi.stubGlobal("fetch", fetcher);
  const work = submitBatchItem(selected, 1, async () => 7);
  await vi.runAllTimersAsync();
  const unresolved = await work;
  expect(unresolved.state).toBe("unknown");
  expect(fetcher).toHaveBeenCalledTimes(5);
  fetcher.mockResolvedValueOnce(json({ operation: null }))
    .mockResolvedValueOnce(json({ operationId: selected.id, item: { id: 17 } }, 201));
  expect((await submitBatchItem(unresolved, 1, async () => 9, { retry: true })).state).toBe("saved");
  expect(fetcher.mock.calls[5][1].method).toBe("GET");
  const original = fetcher.mock.calls[0][1].body;
  const retry = fetcher.mock.calls[6][1].body;
  for (const field of ["operationId", "title", "materialStage", "occurredAt", "projectId"])
    expect(retry.get(field)).toBe(original.get(field));
  expect(retry.get("expectedProjectVersion")).toBe("9");
  expect(await retry.get("file").text()).toBe("synthetic");
});

it("shows a specific conflict only after the original write is known to have failed", async () => {
  const selected = item();
  const fetcher = vi.fn().mockResolvedValueOnce(json({ error: "存在同名资料，请改名" }, 409))
    .mockResolvedValueOnce(json({ operation: { operationId: selected.id, state: "failed" } }));
  vi.stubGlobal("fetch", fetcher);
  expect(await submitBatchItem(selected, 1, async () => 0)).toMatchObject({
    id: selected.id, state: "failed", message: "存在同名资料，请改名",
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("restores only the matching project and account, without a cached file or cached success", () => {
  const selected = item();
  const key = recoveryKey(1, 3);
  expect(trackUpload(key, { ...selected, pending: true, state: "saved", sourceDocumentId: 45 }, true)).toBe(true);
  expect(readUploads(recoveryKey(2, 3))).toEqual([]);
  expect(readUploads(recoveryKey(1, 4))).toEqual([]);
  const [restored] = readUploads(key);
  expect(restored).toMatchObject({ id: selected.id, occurredAt: selected.occurredAt, stage: selected.stage,
    pending: true, state: "unknown" });
  expect(restored.file).toBeUndefined();
  expect(restored.sourceDocumentId).toBeUndefined();
  expect(sessionStorage.getItem(key)).not.toContain('"file"');
  expect(trackUpload(key, restored, false)).toBe(true);
  expect(sessionStorage.getItem(key)).toBeNull();
});

it("retains unfinished operations from multiple batches when later uploads are updated and removed", () => {
  const key = recoveryKey(5, 2);
  const uploads = Array.from({ length: 41 }, item);
  for (const row of uploads) expect(trackUpload(key, row, true)).toBe(true);
  expect(trackUpload(key, { ...uploads[2], pending: true }, true)).toBe(true);
  expect(trackUpload(key, uploads[20], false)).toBe(true);
  const restored = readUploads(key);
  expect(restored).toHaveLength(40);
  expect(restored.map(row => row.id).sort()).toEqual(uploads.filter((_, i) => i !== 20).map(row => row.id).sort());
  expect(restored.find(row => row.id === uploads[2].id)?.pending).toBe(true);
  sessionStorage.removeItem(key);
});

it("keeps retries read-only when a pending operation fails during the lookup", async () => {
  const selected = item();
  const pending = { ...selected, state: "unknown" as const, pending: true };
  const fetcher = vi.fn().mockResolvedValueOnce(json({ operation: { operationId: selected.id, state: "failed" } }));
  vi.stubGlobal("fetch", fetcher);
  const result = await submitBatchItem(pending, 1, async () => 3, { retry: true });
  expect(result).toMatchObject({ state: "failed", pending: false });
  expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual(["GET"]);
});

it.each(["absent", "rejected"])("matches server SHA-256 with %s native digest support", async mode => {
  const digest = vi.fn().mockRejectedValue(Error("unsupported"));
  vi.stubGlobal("crypto", mode === "absent" ? {} : { subtle: { digest } });
  // Both sides of the padding boundary, full blocks, and a file spanning a UI yield.
  for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 128, 1024 * 1024 + 73]) {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) bytes[i] = (i * 97 + 133) & 255;
    const expected = createHash("sha256").update(bytes).digest("hex");
    expect(await fileDigest(new File([bytes], "原件.docx"))).toBe(expected);
  }
  if (mode === "rejected") expect(digest).toHaveBeenCalled();
});

it("rejects incomplete file reads before a digest can be bound to the upload", async () => {
  const file = new File(["synthetic"], "incomplete.txt");
  vi.spyOn(file, "arrayBuffer").mockResolvedValueOnce(new ArrayBuffer(1));
  await expect(fileDigest(file)).rejects.toThrow("文件读取不完整");
});
