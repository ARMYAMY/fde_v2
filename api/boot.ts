import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { HttpBindings } from "@hono/node-server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { appRouter } from "./router";
import { createContext } from "./context";
import { env } from "./lib/env";

const app = new Hono<{ Bindings: HttpBindings }>();

app.use(bodyLimit({ maxSize: 50 * 1024 * 1024 }));

// tRPC handler — handles both /api/trpc (batch) and /api/trpc/* (individual queries)
// Using app.all (not app.use) for explicit route matching
const trpcHandler = async (c: any) => {
  return fetchRequestHandler({
    endpoint: "/api/trpc",
    req: c.req.raw,
    router: appRouter,
    createContext,
  });
};

// Match both /api/trpc and /api/trpc/xxx paths
app.all("/api/trpc", trpcHandler);
app.all("/api/trpc/*", trpcHandler);

// 404 fallback for unmatched /api/* paths
app.all("/api/*", (c) => c.json({ error: "Not Found" }, 404));

export default app;

if (env.isProduction) {
  const { serve } = await import("@hono/node-server");
  const { serveStaticFiles } = await import("./lib/vite");
  serveStaticFiles(app);

  const port = parseInt(process.env.PORT || "3000");
  serve({ fetch: app.fetch, port }, () => {
    console.log(`Server running on http://localhost:${port}/`);
  });

  // v2.1：补偿扫描——每 30 秒找"有材料包但无总结"的拜访，自动补建分析任务（self-healing）
  const { compensateMissingAnalyses } = await import("./services/analysisService");
  const compensate = () =>
    compensateMissingAnalyses()
      .then((n) => {
        if (n > 0) console.log(`[compensate] 补建 ${n} 个分析任务`);
      })
      .catch((err) => console.error("[compensate] error:", err));
  setTimeout(compensate, 10_000); // 启动后先跑一轮
  setInterval(compensate, 30_000);
}
