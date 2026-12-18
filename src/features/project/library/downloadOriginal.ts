/** Fetch anew for each click; a preview or locally cached body is not an original. */
export class OriginalReadError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function fetchOriginalDownload(sourceDocumentId: number, signal?: AbortSignal) {
  let response: Response;
  try {
    response = await fetch(`/api/project-files/${sourceDocumentId}/download`, {
      credentials: "same-origin",
      cache: "no-store",
      ...(signal ? { signal } : {}),
    });
  } catch {
    throw new Error("网络异常，原文件未下载，请重试");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new OriginalReadError(response.status,
      typeof body?.error === "string" ? body.error : "原文件下载失败，请重试"
    );
  }
  const disposition = response.headers.get("content-disposition") || "";
  const encodedName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (!/^attachment\s*;/i.test(disposition) || !encodedName)
    throw new Error("未收到有效原文件，下载已取消，请重试");
  let name: string;
  try {
    name = decodeURIComponent(encodedName);
  } catch {
    throw new Error("原文件名无效，下载已取消");
  }
  if (
    !name ||
    [...name].some(char =>
      char === "/" || char === "\\" || char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
    )
  )
    throw new Error("原文件名无效，下载已取消");
  let blob: Blob;
  try {
    blob = await response.blob();
  } catch {
    throw new Error("原文件传输中断，未保存文件，请重试");
  }
  // A proxy may compress the response; Content-Length then measures wire bytes.
  const size =
    response.headers.get("x-file-size") ?? response.headers.get("content-length");
  if (size === null || !/^\d+$/.test(size) || blob.size !== Number(size))
    throw new Error("原文件传输不完整，未保存文件，请重试");
  return { blob, name };
}
