import { TRPCError } from "@trpc/server";

// Current deployment runs one Node process. Multiple workers need shared counters.
const requests = new Map<number, number[]>();
let active = 0;
const WINDOW_MS = 60_000;
export function acquireKnowledgeRequest(userId: number): () => void {
  const now = Date.now();
  for (const [id, times] of requests) {
    const recent = times.filter(time => time > now - WINDOW_MS);
    if (recent.length) requests.set(id, recent); else requests.delete(id);
  }
  const recent = requests.get(userId) ?? [];
  if (recent.length >= 10) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "知识问答每分钟最多10次，请稍后重试" });
  if (active >= 2) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "知识问答繁忙，请稍后重试" });
  requests.set(userId, [...recent, now]);
  active++;
  let released = false;
  return () => { if (!released) { released = true; active--; } };
}
