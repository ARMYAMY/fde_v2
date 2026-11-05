import type { Hono } from "hono";
import type { HttpBindings } from "@hono/node-server";
import { getSqliteClient } from "../queries/connection";

/** Readiness deliberately excludes remote model availability. */
export function registerServiceHealth(app: Hono<{ Bindings: HttpBindings }>) {
  app.get("/health/live", c => c.json({ status: "alive" }));
  app.get("/health/ready", c => {
    try {
      getSqliteClient().prepare("SELECT id FROM users LIMIT 1").get();
      return c.json({ status: "ready" });
    } catch {
      return c.json({ status: "unavailable" }, 503);
    }
  });
}
