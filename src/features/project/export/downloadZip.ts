import type { ProjectExportExecution } from "@contracts/projectExport";

export async function downloadZip(input: ProjectExportExecution, signal: AbortSignal) {
  const response = await fetch("/api/project-export/zip", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    body: JSON.stringify(input),
    signal,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Error(typeof body?.error === "string" ? body.error : "资料包生成失败，请刷新后重试");
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  const encoded = disposition.match(/^attachment;\s*filename\*=UTF-8''([^;]+)/i)?.[1];
  const size = Number(response.headers.get("x-file-size"));
  if (response.status !== 200 || !encoded || response.headers.get("content-type") !== "application/zip" ||
      !Number.isSafeInteger(size) || size < 22) throw Error("资料包响应无效，请重新导出");
  const name = decodeURIComponent(encoded);
  if (!name.endsWith(".zip") || /[\\/]/.test(name)) throw Error("资料包名称无效");
  // Let the browser back the Blob with disk. No ArrayBuffer or client-side ZIP copies.
  const blob = await response.blob().catch(() => {
    throw Error("资料包传输中断，请重新导出");
  });
  signal.throwIfAborted();
  if (blob.size !== size) throw Error("资料包下载不完整，请重新导出");
  return { blob, name };
}
