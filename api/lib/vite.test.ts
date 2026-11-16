import path from "path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import type { HttpBindings } from "@hono/node-server";
import { describe, expect, it } from "vitest";
import { getStaticPathCandidates, serveStaticFiles } from "./vite";

describe("quote entry URLs", () => {
  it("redirects shared quote links into HashRouter and serves the app document", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "fde-quote-routing-"));
    try {
      writeFileSync(path.join(root, "index.html"), '<!doctype html><div id="root">FDE</div>');
      const app = new Hono<{ Bindings: HttpBindings }>();
      app.get("/api/ping", c => c.json({ ok: true }));
      serveStaticFiles(app, root);
      for (const route of ["/quotes", "/quotes/builder", "/quotes/123"]) {
        const response = await app.request(route, { headers: { accept: "text/html" } });
        expect(response.status).toBe(302);
        expect(response.headers.get("Location")).toBe(`/#${route}`);
      }
      const home = await app.request("/", { headers: { accept: "text/html" } });
      expect(home.status).toBe(200);
      expect(await home.text()).toContain('id="root"');
      expect((await app.request("/assets/missing.js")).status).toBe(404);
      expect((await app.request("/api/ping")).status).toBe(200);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("getStaticPathCandidates", () => {
  it("prefers the frontend packaged beside the server bundle", () => {
    const bundleDir = path.resolve("releases/workspace-v1");
    const cwd = path.resolve("app-root");

    const candidates = getStaticPathCandidates(bundleDir, cwd);

    expect(candidates[0]).toBe(path.resolve(bundleDir, "public"));
    expect(candidates.indexOf(path.resolve(bundleDir, "public"))).toBeLessThan(
      candidates.indexOf(path.resolve(cwd, "dist/public")),
    );
  });
});
