import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { stream } from "hono/streaming";
import { z } from "zod";
import { getSessionUserFromRequest } from "../context";
import { LLM_CONFIG } from "../lib/llm";
import { textChatEndpoint } from "@contracts/textModel";

const requestSchema = z.object({
  model: z.string().optional(),
  messages: z.array(z.object({ role: z.enum(["system", "user", "assistant"]), content: z.string().min(1).max(150000) }).strict()).min(1).max(32),
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.number().int().min(1).max(32768).optional(),
  stream: z.boolean().optional(),
}).strict();
const active = new Set<number>();
export const textModelRoutes = new Hono();
textModelRoutes.use("*", bodyLimit({ maxSize: 1024 * 1024 }));
textModelRoutes.post("/chat", async c => {
  const user = await getSessionUserFromRequest(c.req.raw);
  if (!user) return c.json({ error: { message: "请先登录并完成账号审批" } }, 401);
  let input: z.infer<typeof requestSchema>;
  try { input = requestSchema.parse(await c.req.json()); }
  catch { return c.json({ error: { message: "模型请求格式或大小不符合要求" } }, 400); }
  if (!LLM_CONFIG.apiKey) return c.json({ error: { message: "服务器模型密钥未配置" } }, 503);
  if (active.has(user.id) || active.size >= 2) return c.json({ error: { message: "模型服务繁忙，请稍后重试" } }, 429);
  active.add(user.id);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180000);
  const cancel = () => controller.abort();
  c.req.raw.signal.addEventListener("abort", cancel, { once: true });
  const finish = () => { clearTimeout(timer); active.delete(user.id); c.req.raw.signal.removeEventListener("abort", cancel); };
  try {
    const response = await fetch(textChatEndpoint(LLM_CONFIG.baseUrl), {
      method: "POST", redirect: "error", signal: controller.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${LLM_CONFIG.apiKey}` },
      body: JSON.stringify({ ...input, model: LLM_CONFIG.model }),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      finish();
      return c.json({ error: { message: `模型服务暂不可用（HTTP ${response.status}）` } }, 502);
    }
    c.header("Content-Type", input.stream ? "text/event-stream" : "application/json");
    c.header("Cache-Control", "no-store");
    return stream(c, async output => {
      output.onAbort(cancel);
      const reader = response.body!.getReader();
      let bytes = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          bytes += value.length;
          if (bytes > 8 * 1024 * 1024) throw new Error("Model response limit exceeded");
          await output.write(value);
        }
      } finally { controller.abort(); await reader.cancel().catch(() => undefined); reader.releaseLock(); finish(); }
    });
  } catch {
    finish();
    return c.json({ error: { message: "模型连接失败或超时，请稍后重试" } }, 503);
  }
});
