import type { Hono } from "hono";
import type { HttpBindings } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import fs from "fs";
import path from "path";

type App = Hono<{ Bindings: HttpBindings }>;

export function getStaticPathCandidates(
  bundleDir = __dirname,
  cwd = process.cwd(),
) {
  return [
    // A packaged release keeps boot.js and public/ next to each other. Prefer
    // that release-local frontend so an older cwd/dist/public cannot shadow it.
    path.resolve(bundleDir, "public"),
    path.resolve(cwd, "dist/public"),
    path.resolve(cwd, "public"),
    // Retain the historical layouts as fallbacks for local and older builds.
    path.resolve(bundleDir, "../dist/public"),
    path.resolve(bundleDir, "../../dist/public"),
    path.resolve(bundleDir, "../../../dist/public"),
  ];
}

export function serveStaticFiles(app: App) {
  const possiblePaths = getStaticPathCandidates();

  let distPath = possiblePaths[0];
  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      distPath = p;
      break;
    }
  }

  // Serve static files
  app.use("*", serveStatic({ root: distPath }));

  // SPA fallback
  app.notFound((c) => {
    const accept = c.req.header("accept") ?? "";
    if (!accept.includes("text/html")) {
      return c.json({ error: "Not Found" }, 404);
    }
    const indexPath = path.resolve(distPath, "index.html");
    if (fs.existsSync(indexPath)) {
      const content = fs.readFileSync(indexPath, "utf-8");
      return c.html(content);
    }
    return c.json({ error: "Not Found" }, 404);
  });
}
