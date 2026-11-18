import { describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import { documentError, parseDocumentId, withQuoteDownload } from "./quoteDownload";

describe("document HTTP boundary", () => {
  it("rejects partial, negative, fractional and unsafe identifiers", () => {
    for (const id of ["1junk", "1.2", "-1", "0", "01", "9007199254740992", "1e3"]) expect(parseDocumentId(id)).toBeNull();
    expect(parseDocumentId("123")).toBe(123);
  });
  it("preserves domain statuses and hides unexpected exception details", () => {
    expect(documentError(new TRPCError({ code: "NOT_FOUND", message: "不存在" })).status).toBe(404);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(documentError(new Error("secret /private/db.sqlite"))).toEqual({ status: 500, message: "文档生成失败，请稍后重试" });
    log.mockRestore();
  });
  it("bounds concurrent render work and releases slots after failure", async () => {
    let release!: () => void;
    const first = withQuoteDownload(9001, () => new Promise<void>(resolve => { release = resolve; }));
    let releaseSecond!: () => void;
    const second = withQuoteDownload(9002, () => new Promise<void>(resolve => { releaseSecond = resolve; }));
    const render = vi.fn(async () => "ok");
    await expect(withQuoteDownload(9003, render)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(render).not.toHaveBeenCalled();
    release(); releaseSecond(); await Promise.all([first, second]);
    await expect(withQuoteDownload(9003, async () => { throw new Error("render failed"); })).rejects.toThrow("render failed");
    await expect(withQuoteDownload(9003, render)).resolves.toBe("ok");
  });
  it("limits repeated downloads and expires the window", async () => {
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 10; i++) await withQuoteDownload(9010, async () => "ok");
      await expect(withQuoteDownload(9010, async () => "bad")).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
      vi.advanceTimersByTime(60_001);
      await expect(withQuoteDownload(9010, async () => "ok")).resolves.toBe("ok");
    } finally { vi.useRealTimers(); }
  });
});
