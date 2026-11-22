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
  app.route("/api/project-files", projectFiles);
  app.route("/api/openjiuwen-data", openjiuwenDataRoutes);
  app.route("/api/ai", aiRoutes);
  app.route("/api/mcp", mcpRoutes);
  app.route("/api/quote-confirmation", quoteConfirmationRoutes);
  app.route("/api/quote-contract", quoteContractRoutes);
  app.route("/api/quote-document", quoteDocumentRoutes);

  app.all("/api/*", c => c.json({ error: "Not Found" }, 404));
  return app;
}
