import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { submitRiskImageUpload } from "../../src/features/project/risk/riskImageUploads";

afterEach(() => vi.restoreAllMocks());
const bytes = new Uint8Array([1, 2, 3]);
const file = () => new File([bytes], "same.png", { type: "image/png" });
const receipt = (sha256 = createHash("sha256").update(bytes).digest("hex")) => ({
  state: "active", image: { key: "original", name: "same.png", size: bytes.length, mimeType: "image/png" },
  sha256, cleanupPending: false,
});
const attempt = () => submitRiskImageUpload("/images", { key: "original", name: "same.png", file: file() }, new AbortController().signal);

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
