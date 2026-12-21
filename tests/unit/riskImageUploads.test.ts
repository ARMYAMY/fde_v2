import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { dismissImageUpload, forgetImageUploads, readImageUploadReceipts, readRiskImageOperation,
  rememberImageUploads, riskImageSizeError, submitRiskImageUpload } from "../../src/features/project/risk/riskImageUploads";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const bytes = new Uint8Array([1, 2, 3]);
const file = () => new File([bytes], "same.png", { type: "image/png" });
const receipt = (sha256 = createHash("sha256").update(bytes).digest("hex")) => ({
  state: "active", image: { key: "original", name: "same.png", size: bytes.length, mimeType: "image/png" },
  sha256, cleanupPending: false,
});
const attempt = () => submitRiskImageUpload("/images", { key: "original", name: "same.png", file: file() }, new AbortController().signal);

it("accepts nonempty files up to and including 10 MiB at the size check", () => {
  expect(riskImageSizeError({ size: 1 })).toBeUndefined();
  expect(riskImageSizeError({ size: 10 * 1024 * 1024 })).toBeUndefined();
});

it.each([0, 10 * 1024 * 1024 + 1])("rejects %i bytes before any operation lookup or POST", async size => {
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(Error("unexpected request"));
  const invalid = new File([new Uint8Array(size)], "invalid.png", { type: "image/png" });
  await expect(submitRiskImageUpload("/images", { key: "original", name: invalid.name, file: invalid },
    new AbortController().signal)).rejects.toThrow(size ? "超过10MB" : "文件为空");
  expect(fetch).not.toHaveBeenCalled();
});

it("an active receipt never bypasses server validation of an explicitly retried file", async () => {
  const fetch = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(receipt("different-content")))
    .mockResolvedValueOnce(Response.json({ error: "同一上传编号不能用于不同图片" }, { status: 409 }));
  await expect(attempt()).rejects.toThrow("同一上传编号不能用于不同图片");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][1]?.method).toBe("POST");
});

it("a dropped POST response is reconciled only against the same persisted file digest", async () => {
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(null))
    .mockRejectedValueOnce(new TypeError("lost response"))
    .mockResolvedValueOnce(Response.json(receipt()));
  await expect(attempt()).resolves.toEqual(receipt());
});

it("an explicit non-JSON rejection is not mistaken for a dropped successful response", async () => {
  const fetch = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(receipt()))
    .mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));
  await expect(attempt()).rejects.toThrow("HTTP 403");
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("an old active receipt with different content cannot turn a network failure into success", async () => {
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(receipt("old-content")))
    .mockRejectedValueOnce(new TypeError("lost response"))
    .mockResolvedValueOnce(Response.json(receipt("old-content")));
  await expect(attempt()).rejects.toThrow("lost response");
});

it("reconciles an HTML 500 after commit with one exact lookup and no new upload", async () => {
  const fetch = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(null))
    .mockResolvedValueOnce(new Response("<html>error</html>", { status: 500 }))
    .mockResolvedValueOnce(Response.json(receipt()));
  await expect(attempt()).resolves.toEqual(receipt());
  expect(fetch.mock.calls.map(([url, init]) => [url, init?.method ?? "GET"])).toEqual([
    ["/images/operations/original", "GET"], ["/images/uploads", "POST"], ["/images/operations/original", "GET"],
  ]);
});

it.each([
  null, receipt("wrong"), { ...receipt(), state: "failed" },
  { ...receipt(), image: { ...receipt().image, key: "another" } },
  { ...receipt(), image: { ...receipt().image, size: 4 } },
  { ...receipt(), image: { ...receipt().image, mimeType: "image/jpeg" } },
])("preserves HTTP 500 when the persisted operation does not prove success (%#)", async result => {
  const fetch = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(null))
    .mockResolvedValueOnce(new Response("error", { status: 500 }))
    .mockResolvedValueOnce(Response.json(result));
  await expect(attempt()).rejects.toThrow("图片上传失败（HTTP 500）");
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("does not claim success on an invalid 2xx or server rejection", async () => {
  const fetch = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(null))
    .mockResolvedValueOnce(Response.json({ ...receipt(), state: "uploading" }))
    .mockResolvedValueOnce(Response.json(null))
    .mockResolvedValueOnce(Response.json(null))
    .mockResolvedValueOnce(Response.json({ error: "上传被拒绝" }, { status: 503 }));
  await expect(attempt()).rejects.toThrow("未收到匹配的图片上传回执");
  await expect(attempt()).rejects.toThrow("上传被拒绝");
  expect(fetch).toHaveBeenCalledTimes(5);
});

it("does not repost an upload still covered by its server lease", async () => {
  const current = { ...receipt(), state: "uploading" };
  const fetch = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(current))
    .mockResolvedValueOnce(Response.json(current));
  await expect(attempt()).rejects.toThrow("服务端仍在处理图片");
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/images/operations/original", "/images/operations/original/recover"]);
});

it.each(["uploading", "failed", "active", "deleted"])("automatic lookup of %s is read-only", async state => {
  const saved = { ...receipt(), state };
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(saved));
  await expect(readRiskImageOperation("/images", "original", new AbortController().signal)).resolves.toEqual(saved);
  expect(fetch.mock.calls.map(([url, init]) => [url, init?.method ?? "GET"])).toEqual([["/images/operations/original", "GET"]]);
});

it("never reconciles another operation or treats a missing receipt as success", async () => {
  const signal = new AbortController().signal;
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(null)).mockResolvedValueOnce(Response.json(receipt()));
  await expect(readRiskImageOperation("/images", "missing", signal)).resolves.toBeNull();
  await expect(readRiskImageOperation("/images", "other", signal)).rejects.toThrow("未收到匹配");
});

it("dismisses only the selected browser receipt, keeping unconfirmed keys until reconciled", () => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
  const legacy = { name: "same.png", key: crypto.randomUUID() };
  const other = { ...legacy, key: crypto.randomUUID(), retry: "uncertain" };
  const rejected = { ...legacy, key: crypto.randomUUID(), retry: "rejected" };
  const seed = JSON.stringify([legacy, legacy, { key: "..", name: "bad" }, other, rejected]);
  data.set("scope", seed);
  data.set("elsewhere", seed);
  dismissImageUpload("scope", legacy.key);
  dismissImageUpload("scope", rejected.key);
  expect(readImageUploadReceipts("scope")).toEqual([{ ...legacy, dismissed: true }, other, { ...rejected, dismissed: true }]);
  const next = { ...legacy, key: crypto.randomUUID() };
  rememberImageUploads("scope", [next]);
  dismissImageUpload("scope", other.key);
  forgetImageUploads("scope", [legacy.key, rejected.key]);
  expect(readImageUploadReceipts("scope")).toEqual([{ ...other, dismissed: true }, next]);
  expect(data.get("elsewhere")).toBe(seed);
});

it("never overwrites other receipts if storage reads fail during a mutation", () => {
  const setItem = vi.fn();
  const getItem = vi.fn(() => { throw Error("offline storage"); });
  vi.stubGlobal("localStorage", { getItem, setItem });
  const image = { key: crypto.randomUUID(), name: "same.png" };
  expect(readImageUploadReceipts("scope")).toEqual([]);
  expect(() => dismissImageUpload("scope", image.key)).toThrow("offline storage");
  expect(() => rememberImageUploads("scope", [image])).toThrow("offline storage");
  forgetImageUploads("scope", [image.key]);
  expect(setItem).not.toHaveBeenCalled();
});

it("keeps dismissal idempotent for a receipt already removed elsewhere", () => {
  const setItem = vi.fn();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem });
  dismissImageUpload("scope", crypto.randomUUID());
  expect(setItem).not.toHaveBeenCalled();
});
