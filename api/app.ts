import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { HttpBindings } from "@hono/node-server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { appRouter } from "./router";
import { createContext } from "./context";
import { projectFiles } from "./routes/projectFiles";
import { openjiuwenDataRoutes } from "./routes/openjiuwenData";
import { aiRoutes } from "./routes/ai";
import { mcpRoutes } from "./routes/mcp";
import { quoteConfirmationRoutes } from "./routes/quoteConfirmation";
import { quoteContractRoutes } from "./routes/quoteContract";
import { quoteDocumentRoutes } from "./routes/quoteDocument";
import { authRoutes } from "./routes/auth";

/** Same production HTTP routes, without binding a port or starting workers. */
export function createApp() {
  const app = new Hono<{ Bindings: HttpBindings }>();
  const normalBodyLimit = bodyLimit({ maxSize: 50 * 1024 * 1024 });
  // Transcription authenticates first and bounds upload bytes/time itself.
  app.use((c, next) => c.req.path === "/api/ai/transcribe" ? next() : normalBodyLimit(c, next));
  const trpcHandler = (c: Context<{ Bindings: HttpBindings }>) =>
    fetchRequestHandler({
      endpoint: "/api/trpc",
      req: c.req.raw,
      router: appRouter,
      createContext: opts => createContext(opts, c.env?.incoming?.socket?.remoteAddress),
    });
  app.all("/api/trpc", trpcHandler);
  app.all("/api/trpc/*", trpcHandler);
  app.route("/api/auth", authRoutes);
  app.route("/api/project-files", projectFiles);
  app.route("/api/openjiuwen-data", openjiuwenDataRoutes);
  app.route("/api/ai", aiRoutes);
  app.route("/api/mcp", mcpRoutes);
  app.route("/api/quote-confirmation", quoteConfirmationRoutes);
  app.route("/api/quote-contract", quoteContractRoutes);
  app.route("/api/quote-document", quoteDocumentRoutes);

  // 接收 GitHub OAuth 重定向并无缝转接至前端 Hash 路由
  app.get("/auth/github/callback", c => {
    return c.html(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>GitHub 授权登录跳转中...</title>
  <script>
    window.location.replace('/#/auth/github/callback' + window.location.search);
  </script>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; background: #f4f4f5; color: #52525b;">
  <p>正在跳转至授权回调处理页...</p>
</body>
</html>`);
  });

  app.all("/api/*", c => c.json({ error: "Not Found" }, 404));
  return app;
}
