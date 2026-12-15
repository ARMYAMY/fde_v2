import type { ProjectExportExecution } from "@contracts/projectExport";

export async function downloadMarkdown(
  input: ProjectExportExecution,
  signal: AbortSignal
) {
  const response = await fetch("/api/project-export/markdown", {
    method: "POST",
    credentials: "same-origin",
    signal,
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw Error(
      typeof detail?.error === "string"
        ? detail.error
        : "Markdown 导出失败，请重试"
    );
  }
  const disposition = response.headers.get("content-disposition") || "";
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (
    response.status !== 200 ||
    !encoded ||
    response.headers.get("content-type")?.split(";")[0] !== "text/markdown"
  )
    throw Error("未收到 Markdown 文件，请重新导出");
  const name = decodeURIComponent(encoded);
  const blob = await response.blob();
  signal.throwIfAborted();
  if (
    !name.endsWith(".md") ||
    /[\\/\r\n]/.test(name) ||
    !blob.size ||
    (!response.headers.has("content-encoding") &&
      response.headers.has("content-length") &&
      blob.size !== Number(response.headers.get("content-length")))
  )
    throw Error("Markdown 文件不完整，请重试");
  return { blob, name };
}
