import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { HttpBindings } from "@hono/node-server";
import Database from "better-sqlite3";

const holder = vi.hoisted(() => ({ db: null as Database.Database | null }));
vi.mock("../../api/queries/connection", () => ({ getSqliteClient: () => holder.db! }));
import { registerServiceHealth } from "../../api/services/serviceHealth";
describe("HTTP liveness and SQLite readiness", () => {
  it("keeps liveness when SQLite closes, returns 503 without exception details and recovers", async () => {
    const app = new Hono<{ Bindings: HttpBindings }>(); registerServiceHealth(app);
    holder.db = new Database(":memory:");
    holder.db.exec("CREATE TABLE users(id INTEGER PRIMARY KEY)");
    expect((await app.request("/health/ready")).status).toBe(200);
    holder.db.close();
    expect((await app.request("/health/live")).status).toBe(200);
    const failed = await app.request("/health/ready");
    expect(failed.status).toBe(503); expect(await failed.json()).toEqual({ status: "unavailable" });
    holder.db = new Database(":memory:");
    expect((await app.request("/health/ready")).status).toBe(503);
    holder.db.exec("CREATE TABLE users(id INTEGER PRIMARY KEY)");
    try { expect((await app.request("/health/ready")).status).toBe(200); } finally { holder.db.close(); }
  });
});
