import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import { auditLogs, users } from "@db/schema";

vi.mock("../queries/connection", async () => {
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const sqlite = new Database(":memory:");
  const db = drizzle(sqlite);
  return { getDb: () => db, getSqliteClient: () => sqlite };
});
vi.mock("./passwords", () => ({ hashPassword: vi.fn(), verifyPassword: vi.fn(async (password: string) => ({ ok: password === "old", needUpgrade: false })) }));

import { getDb, getSqliteClient } from "../queries/connection";
import { hashPassword } from "./passwords";
import { changeOwnPassword, nextAccountStatus, resetAccountPassword } from "./accountLifecycle";

beforeAll(async () => {
  const before = await generateSQLiteDrizzleJson({});
  const after = await generateSQLiteDrizzleJson({ users, auditLogs });
  for (const statement of await generateSQLiteMigration(before, after)) getSqliteClient().exec(statement);
});
afterAll(() => getSqliteClient().close());

function user(username: string, role: "admin" | "user" = "user") {
  return getDb().insert(users).values({ username, passwordHash: "original", role, status: "approved" }).returning().get();
}

describe("account lifecycle", () => {
  it("allows only the documented transitions", () => {
    expect(nextAccountStatus("approve", "pending")).toBe("approved");
    expect(nextAccountStatus("approve", "rejected")).toBe("approved");
    expect(nextAccountStatus("reject", "pending")).toBe("rejected");
    expect(nextAccountStatus("disable", "approved")).toBe("disabled");
    expect(nextAccountStatus("enable", "disabled")).toBe("approved");
  });

  it("rejects invalid transitions", () => {
    expect(nextAccountStatus("enable", "rejected")).toBeNull();
    expect(nextAccountStatus("disable", "pending")).toBeNull();
    expect(nextAccountStatus("reject", "approved")).toBeNull();
    expect(nextAccountStatus("approve", "disabled")).toBeNull();
    expect(nextAccountStatus("approve", "unknown")).toBeNull();
  });

  it("preserves an administrator reset when a self-service change verified the former password earlier", async () => {
    const admin = user("reset-admin", "admin");
    const member = user("reset-member");
    let resolveHash!: (hash: string) => void;
    vi.mocked(hashPassword).mockImplementationOnce(() => new Promise(resolve => { resolveHash = resolve; })).mockResolvedValueOnce("admin-reset");
    const updating = changeOwnPassword(member.id, "old", "new");
    await vi.waitFor(() => expect(resolveHash).toBeTypeOf("function"));
    await resetAccountPassword(admin, member.id, "temporary");
    resolveHash("stale-update");
    await expect(updating).rejects.toMatchObject({ code: "CONFLICT" });
    expect(getDb().select().from(users).where(eq(users.id, member.id)).get()).toMatchObject({ passwordHash: "admin-reset", mustChangePassword: true });
  });

  it("rechecks the administrator role after asynchronous hashing", async () => {
    const admin = user("revoked-admin", "admin");
    const member = user("untouched-member");
    let resolveHash!: (hash: string) => void;
    vi.mocked(hashPassword).mockImplementationOnce(() => new Promise(resolve => { resolveHash = resolve; }));
    const updating = resetAccountPassword(admin, member.id, "temporary");
    getDb().update(users).set({ role: "user" }).where(eq(users.id, admin.id)).run();
    resolveHash("unauthorized-reset");
    await expect(updating).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getDb().select().from(users).where(eq(users.id, member.id)).get()).toMatchObject({ passwordHash: "original" });
  });
});
