import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import * as schema from "@db/schema";
import { migrateQuoteAgent } from "@db/quote-agent-schema";
import { accountRecoverySchema } from "@db/account-recovery-schema";
import { createApp } from "../../api/app";
import { appRouter, type AppRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { hashPasswordSync } from "../../api/services/passwords";
import { issueAgentToken, resolveAgentToken } from "../../api/services/quoteAgentService";

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

const db = getDb(), sqlite = getSqliteClient(), app = createApp();
const password = "Account-fixture-773", newPassword = "Changed-fixture-904!";
beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  migrateQuoteAgent(sqlite);
}, 30_000);
beforeEach(() => { sqlite.exec("SAVEPOINT recovery"); });
afterEach(() => { sqlite.exec("ROLLBACK TO recovery; RELEASE recovery"); });
afterAll(() => sqlite.close());

function member(username = "member") {
  return db.insert(schema.users).values({ username, role: "user", status: "approved",
    passwordHash: hashPasswordSync(password) }).returning().get();
}
function as(user: ReturnType<typeof member> | null, clientAddress = "fixture") {
  return appRouter.createCaller({ user, clientAddress, req: new Request("http://fixture.invalid"),
    resHeaders: new Headers() }).auth;
}
function http(token?: string, observe?: (headers: Headers) => void) {
  return createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({
    url: "http://fixture.invalid/api/trpc", transformer: superjson,
    headers: token ? { Authorization: "Bearer " + token } : {},
    fetch: async (input, init) => {
      const response = await app.fetch(new Request(String(input), init));
      observe?.(response.headers);
      return response;
    },
  })] }).auth;
}

it("does not create tables on demand or require email for normal login", async () => {
  expect(readFileSync("db/bootstrap/account-recovery-codes.sql", "utf8")).toBe(accountRecoverySchema);
  const user = member();
  expect(await as(user).recoveryStatus()).toEqual({ active: false, available: false });
  await expect(as(user).manageRecovery({ password, action: "issue" })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  expect((await http().login.mutate({ username: user.username, password })).token).toBeTruthy();
});

it("requires reauthentication and rejects other accounts, replaced codes and cancelled codes", async () => {
  sqlite.exec(accountRecoverySchema);
  const user = member(), other = member("other"), owner = as(user), guest = as(null, "rotation");
  const issue = { action: "issue" as const, password };
  await expect(guest.manageRecovery(issue)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await expect(owner.manageRecovery({ ...issue, password: "wrong" })).rejects.toThrow();
  await expect(owner.manageRecovery({ ...issue, userId: other.id } as typeof issue)).rejects.toThrow();
  const first = (await owner.manageRecovery(issue)).code!;
  expect(await owner.recoveryStatus()).toEqual({ available: true, active: true });
  expect((await as(other).recoveryStatus()).active).toBe(false);
  const use = (code: string, username = user.username) => guest.recoverPassword({ username, code, newPassword });
  await expect(use(first, other.username)).rejects.toThrow("无法找回");
  await expect(use(first, "missing")).rejects.toThrow("无法找回");
  const next = (await owner.manageRecovery(issue)).code!;
  await expect(use(first)).rejects.toThrow("无法找回");
  await owner.manageRecovery({ password, action: "revoke" });
  await expect(use(next)).rejects.toThrow("无法找回");
});

it("commits exactly one reset under contention, invalidates session and PAT, and returns no new session", async () => {
  sqlite.exec(accountRecoverySchema);
  const { id, username } = member();
  const token = (await http().login.mutate({ username, password })).token;
  const pat = issueAgentToken(id, "recovery fixture", ["project:read"]).token;
  expect(resolveAgentToken(pat)?.user.id).toBe(id);
  let cache: string | null = null;
  const { code } = await http(token, h => { cache = h.get("cache-control"); }).manageRecovery.mutate({ password, action: "issue" });
  expect(cache).toContain("no-store");
  expect(code).toMatch(/^[a-f0-9]{5}(-[a-f0-9]{5}){7}$/);
  expect(JSON.stringify(sqlite.prepare("SELECT * FROM account_recovery_codes").all())).not.toContain(code!.replaceAll("-", ""));
  const input = { username, code: code!, newPassword };
  const cookies: (string | null)[] = [];
  const use = () => http(undefined, h => cookies.push(h.get("set-cookie"))).recoverPassword.mutate(input);
  const attempts = await Promise.allSettled([use(), use()]);
  expect(attempts.filter(a => a.status === "fulfilled")).toEqual([{ status: "fulfilled", value: { success: true } }]);
  expect(cookies).toEqual([null, null]);
  await expect(use()).rejects.toThrow("无法找回");
  await expect(http(token).me.query()).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
  expect(resolveAgentToken(pat)).toBeNull();
  await expect(http().login.mutate({ username, password })).rejects.toThrow();
  expect((await http().login.mutate({ username, password: newPassword })).user.id).toBe(id);
  const audit = JSON.stringify(db.select().from(schema.auditLogs).all());
  expect(audit).toContain("account.recovery_use");
  for (const secret of [password, newPassword, code!]) expect(audit).not.toContain(secret);
});

it("rolls back the password and the consumed code on audit failure", async () => {
  sqlite.exec(accountRecoverySchema);
  const user = member();
  const { code } = await as(user).manageRecovery({ password, action: "issue" });
  sqlite.exec("CREATE TRIGGER reject_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'fixture'); END");
  const input = { username: user.username, code: code!, newPassword };
  await expect(as(null, "rollback").recoverPassword(input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  expect((await as(user).recoveryStatus()).active).toBe(true);
  expect(db.select().from(schema.users).get()).toMatchObject({ passwordHash: user.passwordHash, tokenVersion: 0 });
});

it.each(["status='disabled'", "must_change_password=1", "token_version=token_version+1",
  "source='github',password_hash='oauth:github'"])("blocks stale recovery after %s", async change => {
  sqlite.exec(accountRecoverySchema);
  const user = member();
  const { code } = await as(user).manageRecovery({ password, action: "issue" });
  sqlite.exec("UPDATE users SET " + change);
  await expect(as(null, "state").recoverPassword({ username: user.username, code: code!, newPassword })).rejects.toThrow("无法找回");
});

it("rejects issuance and use after a linked account moves to an unknown identity source", async () => {
  sqlite.exec(accountRecoverySchema);
  const user = member();
  const owner = as(user);
  const { code } = await owner.manageRecovery({ password, action: "issue" });
  sqlite.prepare("UPDATE users SET source='future',github_id='890012' WHERE id=?").run(user.id);
  const before = db.select().from(schema.auditLogs).all();
  expect(await owner.recoveryStatus()).toEqual({ available: false, active: false });
  await expect(owner.manageRecovery({ password, action: "issue" })).rejects.toThrow("无法找回");
  await expect(as(null, "unknown-linked").recoverPassword({ username: user.username, code: code!, newPassword }))
    .rejects.toThrow("无法找回");
  expect(db.select().from(schema.users).get()).toMatchObject({ passwordHash: user.passwordHash, tokenVersion: 0 });
  expect(db.select().from(schema.auditLogs).all()).toEqual(before);
});

it("limits recovery by source without locking sign-in", async () => {
  sqlite.exec(accountRecoverySchema);
  const { username } = member(), guest = as(null, "limit");
  const submit = () => guest.recoverPassword({ username, code: "invalid", newPassword });
  for (let i = 0; i < 5; i++) await expect(submit()).rejects.toThrow("无法找回");
  await expect(submit()).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  expect((await guest.login({ username, password })).user.username).toBe(username);
});
