import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { HttpBindings } from "@hono/node-server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { appRouter } from "./router";
import { createContext } from "./context";
import { projectFiles } from "./routes/projectFiles";
import { trustedClientIp } from "./services/clientIp";
import { registerServiceHealth } from "./services/serviceHealth";

/** Same production HTTP routes, without binding a port or starting workers. */
export function createApp() {
  const app = new Hono<{ Bindings: HttpBindings }>();
  app.use(bodyLimit({ maxSize: 50 * 1024 * 1024 }));
  registerServiceHealth(app);
  const trpcHandler = (c: Context<{ Bindings: HttpBindings }>) =>
    fetchRequestHandler({
      endpoint: "/api/trpc",
      req: c.req.raw,
      router: appRouter,
      createContext: opts => createContext(opts, trustedClientIp(c.env?.incoming?.socket?.remoteAddress, c.req.raw.headers)),
    });
  app.all("/api/trpc", trpcHandler);
  app.all("/api/trpc/*", trpcHandler);
  app.route("/api/project-files", projectFiles);
  app.all("/api/*", c => c.json({ error: "Not Found" }, 404));
  return app;
}
