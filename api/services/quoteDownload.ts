import { TRPCError } from "@trpc/server";

// Shared by both document routes: reject work before allocating PDF canvases.
const requests = new Map<number, { start: number; count: number }>();
let active = 0;
export async function withQuoteDownload<T>(userId: number, run: () => Promise<T>): Promise<T> {
  const now = Date.now();
  for (const [id, entry] of requests) if (now - entry.start >= 60_000) requests.delete(id);
  const entry = requests.get(userId) ?? { start: now, count: 0 };
  if (entry.count >= 10 || active >= 2 || (!requests.has(userId) && requests.size >= 1000)) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "文档生成繁忙或下载过于频繁，请稍后重试" });
  }
  entry.count++;
  requests.set(userId, entry);
  active++;
  try { return await run(); }
  finally { active--; }
}

export function parseDocumentId(value: string): number | null {
  if (!/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

export function documentError(error: unknown): { status: 400 | 403 | 404 | 409 | 412 | 429 | 500; message: string } {
  if (error instanceof TRPCError) {
    const status = { BAD_REQUEST: 400, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409, PRECONDITION_FAILED: 412, TOO_MANY_REQUESTS: 429 } as const;
    if (error.code in status) return { status: status[error.code as keyof typeof status], message: error.message };
  }
  console.error("[quote-download] document generation failed", error);
  return { status: 500, message: "文档生成失败，请稍后重试" };
}
