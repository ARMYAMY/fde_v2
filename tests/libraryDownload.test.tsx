// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { fetchOriginalDownload } from "../src/features/project/library/downloadOriginal";
import { DownloadOriginalButton } from "../src/features/project/library/DownloadOriginalButton";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function original(bytes = "original", name = "原始 资料.MD") {
  return new Response(bytes, { headers: {
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    "content-length": String(new TextEncoder().encode(bytes).length),
  } });
}

it("takes the server filename and untouched bytes from a fresh authenticated request", async () => {
  const fetcher = vi.fn().mockResolvedValue(original("\uFEFF # 原始\r\n  "));
  vi.stubGlobal("fetch", fetcher);
  const result = await fetchOriginalDownload(12);
  expect(result.name).toBe("原始 资料.MD");
  expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(new TextEncoder().encode("\uFEFF # 原始\r\n  "));
  expect(fetcher).toHaveBeenCalledWith("/api/project-files/12/download", { credentials: "same-origin", cache: "no-store" });
});

it.each([401, 403, 404, 409, 500])("does not save an HTTP %s error body as a file", async status => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "服务端拒绝读取" }), { status })));
  await expect(fetchOriginalDownload(12)).rejects.toThrow("服务端拒绝读取");
});

it("uses the original size when the browser decodes a compressed transport", async () => {
  const response = original();
  response.headers.set("content-encoding", "gzip");
  response.headers.set("content-length", "28");
  response.headers.set("x-file-size", "8");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  expect((await fetchOriginalDownload(12)).blob.size).toBe(8);
});

it("rejects network, interrupted, truncated, HTML login and malformed filename responses", async () => {
  const interrupted = original();
  vi.spyOn(interrupted, "blob").mockRejectedValue(new Error("broken transport"));
  const fetcher = vi.fn()
    .mockRejectedValueOnce(new TypeError("network"))
    .mockResolvedValueOnce(interrupted)
    .mockResolvedValueOnce(new Response("short", { headers: { "content-disposition": "attachment; filename*=UTF-8''file.txt", "content-length": "99" } }))
    .mockResolvedValueOnce(new Response("<html>login</html>"))
    .mockResolvedValueOnce(new Response("x", { headers: { "content-disposition": "attachment; filename*=UTF-8''%FF", "content-length": "1" } }))
    .mockResolvedValueOnce(original("x", "../other.txt"));
  vi.stubGlobal("fetch", fetcher);
  for (const message of ["网络异常", "传输中断", "传输不完整", "未收到有效原文件", "原文件名无效", "原文件名无效"])
    await expect(fetchOriginalDownload(12)).rejects.toThrow(message);
});

it("keeps an actionable failure, retries the server, and disables local-only downloads", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('{"error":"权限已撤销"}', { status: 403 }))
    .mockResolvedValueOnce(original());
  vi.stubGlobal("fetch", fetcher);
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:synthetic-download");
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<DownloadOriginalButton sourceDocumentId={12} />));
    await act(async () => { host.querySelector("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("权限已撤销");
    expect(create).not.toHaveBeenCalled(); expect(click).not.toHaveBeenCalled();
    expect(host.querySelector("a")!.textContent).toContain("重试");
    await act(async () => { host.querySelector("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
    expect(fetcher).toHaveBeenCalledTimes(2); expect(click).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await act(async () => root.render(<DownloadOriginalButton />));
    expect(host.querySelector("button")!.disabled).toBe(true);
    expect(host.textContent).toContain("没有服务端原文件");
  } finally { await act(async () => root.unmount()); host.remove(); }
});
