import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import type { AppRouter } from "../../api/router";
import { fixtureTransport } from "../support/httpTransport";

// A real SQLite database per file. Only its location is replaced; HTTP, account
// service, SQL, context creation and JWT verification use production code.
vi.mock("../../api/queries/connection", async importOriginal => {
  const original = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys=ON");
  const db = drizzle(sqlite, { schema: await import("@db/schema") });
  return { ...original, getDb: () => db, getSqliteClient: () => sqlite };
});
import { createApp } from "../../api/app";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { hashPassword } from "../../api/services/passwords";

const app = createApp(), db = getDb(), sqlite = getSqliteClient();
const password = "fixture-auth-password";
let address = 100;
function api(ip = `198.51.100.${address}`, headers: Record<string, string> = {}) {
  return createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({
    url: "http://fixture.invalid/api/trpc", transformer: superjson, headers,
    fetch: async (input, init) => app.fetch(new Request(String(input), init), fixtureTransport(ip)),
  })] });
}
async function user(username = "fixture-user", role = "user") {
  return db.insert(schema.users).values({ username, passwordHash: await hashPassword(password), status: "approved", role }).returning().get();
}
beforeAll(async () => {
  for (const statement of await generateSQLiteMigration(await generateSQLiteDrizzleJson({}), await generateSQLiteDrizzleJson(schema))) sqlite.exec(statement);
}, 30_000);
beforeEach(() => { address++; sqlite.exec("SAVEPOINT auth_limits"); });
afterEach(() => sqlite.exec("ROLLBACK TO auth_limits; RELEASE auth_limits"));
afterAll(() => sqlite.close());

describe("HTTP authentication limits and password policy", () => {
  it("returns HTTP 429 after ten failures, even when forwarded headers are forged", async () => {
    for (let i = 0; i < 10; i++) {
      await expect(api(undefined, { "x-real-ip": `203.0.113.${i}`, "x-forwarded-for": `203.0.113.${i}` }).auth.login.mutate({ username: "missing", password })).rejects.toThrow();
    }
    const response = await app.fetch(new Request("http://fixture.invalid/api/trpc/auth.login", {
      method: "POST", headers: { "content-type": "application/json", "x-real-ip": "203.0.113.99" },
      body: JSON.stringify({ json: { username: "missing", password } }),
    }), fixtureTransport(`198.51.100.${address}`));
    expect(response.status).toBe(429);
    expect(db.select().from(schema.loginLogs).all()).toHaveLength(10);
    expect(db.select().from(schema.loginLogs).get()?.ip).toBe(`198.51.100.${address}`);
  });

  it("counts each member of a concurrent tRPC batch before password work", async () => {
    await user();
    const client = api();
    const results = await Promise.allSettled(Array.from({ length: 11 }, () => client.auth.login.mutate({ username: "fixture-user", password: "incorrect" })));
    expect(results.filter(result => result.status === "rejected" && result.reason.data?.code === "TOO_MANY_REQUESTS")).toHaveLength(1);
    expect(db.select().from(schema.loginLogs).all()).toHaveLength(10);
  });

  it("enforces the per-IP ceiling across different usernames", async () => {
    const client = api();
    await Promise.allSettled(Array.from({ length: 60 }, (_, i) => client.auth.login.mutate({ username: `missing-${i}`, password })));
    await expect(client.auth.login.mutate({ username: "another", password })).rejects.toMatchObject({ data: { code: "TOO_MANY_REQUESTS" } });
    expect(db.select().from(schema.loginLogs).all()).toHaveLength(60);
  });

  it("allows five registrations per IP per hour and rejects short new passwords", async () => {
    const client = api();
    await expect(client.auth.register.mutate({ username: "short-user", password: "short" })).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    for (let i = 0; i < 5; i++) await client.auth.register.mutate({ username: `new-user-${i}`, password });
    await expect(client.auth.register.mutate({ username: "new-user-6", password })).rejects.toMatchObject({ data: { code: "TOO_MANY_REQUESTS" } });
    expect(db.select().from(schema.users).all()).toHaveLength(5);
    expect(db.select().from(schema.users).all().every(row => row.status === "pending" && row.passwordHash.startsWith("scrypt:"))).toBe(true);
  });

  it("keeps old short-password login and upgrades legacy hashes without accepting short changes", async () => {
    const record = db.insert(schema.users).values({ username: "legacy", passwordHash: createHash("sha256").update("old4ai-fde-salt-2026").digest("hex"), status: "approved" }).returning().get();
    const { token } = await api().auth.login.mutate({ username: "legacy", password: "old4" });
    expect(db.select().from(schema.users).where(eq(schema.users.id, record.id)).get()?.passwordHash).toMatch(/^scrypt:/);
    const client = api(undefined, { Authorization: `Bearer ${token}` });
    await expect(client.auth.changePassword.mutate({ oldPassword: "old4", newPassword: "short" })).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect((await client.auth.me.query()).user.id).toBe(record.id);
    await client.auth.changePassword.mutate({ oldPassword: "old4", newPassword: password });
    await expect(client.auth.me.query()).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    await expect(api().auth.login.mutate({ username: "legacy", password })).resolves.toHaveProperty("token");
  });

  it("enforces minimum length on admin reset without revoking the unchanged account", async () => {
    await user("fixture-admin", "admin");
    const member = await user();
    const { token } = await api().auth.login.mutate({ username: "fixture-admin", password });
    await expect(api(undefined, { Authorization: `Bearer ${token}` }).userAdmin.resetPassword.mutate({ id: member.id, newPassword: "short" })).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(db.select().from(schema.users).where(eq(schema.users.id, member.id)).get()?.tokenVersion).toBe(0);
  });

  it("records the overwritten client address only from a loopback transport", async () => {
    await expect(api("127.0.0.1", { "x-real-ip": "203.0.113.201", "x-forwarded-for": "203.0.113.202" }).auth.login.mutate({ username: "missing", password })).rejects.toThrow();
    expect(db.select().from(schema.loginLogs).get()?.ip).toBe("203.0.113.201");
  });

  it("does not overwrite a newer password when asynchronous changes race", async () => {
    const member = await user();
    const { token } = await api().auth.login.mutate({ username: member.username, password });
    const client = api(undefined, { Authorization: `Bearer ${token}` });
    const results = await Promise.allSettled([
      client.auth.changePassword.mutate({ oldPassword: password, newPassword: "fixture-first-password" }),
      client.auth.changePassword.mutate({ oldPassword: password, newPassword: "fixture-second-password" }),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected" && result.reason.data?.code === "CONFLICT")).toHaveLength(1);
    expect(db.select().from(schema.users).where(eq(schema.users.id, member.id)).get()?.tokenVersion).toBe(1);
    expect(db.select().from(schema.auditLogs).all()).toHaveLength(1);
    const winner = results[0].status === "fulfilled" ? "fixture-first-password" : "fixture-second-password";
    await expect(api().auth.login.mutate({ username: member.username, password: winner })).resolves.toHaveProperty("token");
  });
});
