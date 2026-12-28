import { libraryRequestLimit } from "../contracts/libraryUpload";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { HttpBindings } from "@hono/node-server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { appRouter } from "./router";
import { createContext } from "./context";
import { projectZipRoutes } from "./interfaces/project/exportZip";
import { projectFiles } from "./routes/projectFiles";
import { projectArchitecture } from "./routes/projectArchitecture";
import { projectRiskImages } from "./routes/projectRiskImages";
import { openjiuwenDataRoutes } from "./routes/openjiuwenData";
import { aiRoutes } from "./routes/ai";
import { mcpRoutes } from "./routes/mcp";
import { quoteConfirmationRoutes } from "./routes/quoteConfirmation";
import { quoteContractRoutes } from "./routes/quoteContract";
import { quoteDocumentRoutes } from "./routes/quoteDocument";
import { projectExportMarkdown } from "./routes/projectExportMarkdown";
import { authRoutes } from "./routes/auth";

/** Same production HTTP routes, without binding a port or starting workers. */
export function createApp() {
  const app = new Hono<{ Bindings: HttpBindings }>();
  const uploadBodyLimit = bodyLimit({ maxSize: libraryRequestLimit });
  const normalBodyLimit = bodyLimit({ maxSize: 50 * 1024 * 1024 });
  // Authenticate before buffering. Redemption bounds its own stream to 1 KiB.
  app.use((c, next) => {
    if (c.req.path === "/api/ai/transcribe" || c.req.path === "/api/mcp/project-files/redeem") return next();
    const limit = c.req.path === "/api/project-files/upload" ? uploadBodyLimit : normalBodyLimit;
    return limit(c, next);
  });
  const trpcHandler = (c: Context<{ Bindings: HttpBindings }>) =>
    fetchRequestHandler({
      endpoint: "/api/trpc",
      req: c.req.raw,
      router: appRouter,
      createContext: opts => createContext(opts, c.env?.incoming?.socket?.remoteAddress),
      // 把 createContext 收集的响应头（Set-Cookie 登录/登出）带回浏览器。
      // 必须复制一份：adapter 会边遍历 meta.headers 边 append 到同一个 resHeaders，直接复用会死循环。
      responseMeta: ({ ctx }) => {
        const source = (ctx as { resHeaders?: Headers } | undefined)?.resHeaders;
        if (!source) return {};
        const headers = new Headers();
        source.forEach((value, key) => headers.append(key, value));
        return { headers };
      },
    });
  app.all("/api/trpc", trpcHandler);
  app.all("/api/trpc/*", trpcHandler);
  app.route("/api/auth", authRoutes);
  app.route("/api/project-export/markdown", projectExportMarkdown);
  app.route("/api/project-export", projectZipRoutes);
  app.route("/api/project-files", projectFiles);
  app.route("/api/project-architecture", projectArchitecture);
  app.route("/api/project-risk-images", projectRiskImages);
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
