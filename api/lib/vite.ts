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

export function serveStaticFiles(app: App, publicRoot?: string) {
  const candidates = publicRoot ? [publicRoot] : getStaticPathCandidates();
  const distPath = candidates.find(p => fs.existsSync(p)) ?? candidates[0];

  // 已分享的报价直链跳转到现有 HashRouter；保留其他模块的路由方式。
  app.get("/quotes", c => c.redirect("/#/quotes", 302));
  app.get("/quotes/:quoteId", async (c, next) => {
    const quoteId = c.req.param("quoteId");
    if (quoteId === "builder" || /^\d+$/.test(quoteId)) {
      return c.redirect(`/#/quotes/${quoteId}`, 302);
    }
    await next();
  });

  // Serve static files
  app.use("*", async (c, next) => {
    await next();
    if (c.res.ok && /^\/assets\/[^/]+-[\w-]{8}\.(?:js|css)$/.test(c.req.path)) {
      c.header("Cache-Control", "public, max-age=31536000, immutable");
      if (!c.res.headers.has("Vary")) c.header("Vary", "Accept-Encoding");
    } else if (c.res.headers.get("Content-Type")?.startsWith("text/html")) {
      c.header("Cache-Control", "no-cache");
    }
  });
  app.use("*", serveStatic({ root: distPath, precompressed: true }));

  // SPA fallback
  app.notFound((c) => {
    const accept = c.req.header("accept") ?? "";
    if (c.req.path.startsWith("/assets/") || !accept.includes("text/html")) {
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
