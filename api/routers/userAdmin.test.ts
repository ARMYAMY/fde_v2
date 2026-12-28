import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import { migrateUserPermissions } from "../services/permissionGrants";

vi.mock("../queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { appRouter } from "../router";
import { getDb, getSqliteClient } from "../queries/connection";
import { verifyPassword } from "../services/passwords";
import { hashPasswordSync } from "../services/passwords";
import { MAPPED_ACCOUNT_PASSWORD_HASH } from "../services/memberProvisioning";
import { issueAgentToken, resolveAgentToken } from "../services/quoteAgentService";
import { migrateQuoteAgent } from "@db/quote-agent-schema";

const db = getDb();
const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  migrateUserPermissions(sqlite);
  migrateQuoteAgent(sqlite);
}, 30_000);

beforeEach(() => sqlite.exec("SAVEPOINT user_admin_test"));
afterEach(() => sqlite.exec("ROLLBACK TO user_admin_test; RELEASE user_admin_test"));
afterAll(() => sqlite.close());

function createUser(role: "user" | "admin", username: string, status: "pending" | "approved" | "rejected" | "disabled" = "approved") {
  return db
    .insert(schema.users)
    .values({ username, passwordHash: "fixture_hash", displayName: username, role, status, tokenVersion: 0 })
    .returning()
    .get();
}

function callerFor(user: { id: number; role: string; username: string; displayName: string | null }) {
  return appRouter.createCaller({ user, req: new Request("http://fixture.invalid"), resHeaders: new Headers() });
}

describe("userAdmin router", () => {
  it("preserves old grants and denies unknown roles on repeated permission initialization", async () => {
    const owner = createUser("admin", "existing-admin");
    const old = createUser("user", "old-account");
    const admin = callerFor(owner);
    await admin.userAdmin.grantPermission({ userId: old.id, permission: "quote:approve" });
    db.update(schema.users).set({ role: "unknown-role" }).where(eq(schema.users.id, old.id)).run();
    const before = await admin.userAdmin.grants();
    for (let pass = 0; pass < 2; pass++) {
      migrateUserPermissions(sqlite);
      const users = await admin.userAdmin.list();
      expect(users.find(row => row.id === owner.id)?.role).toBe("admin");
      const legacy = db.select().from(schema.users).where(eq(schema.users.id, old.id)).get()!;
      expect(legacy.role).toBe("unknown-role");
      await expect(callerFor(legacy).aiSettings.get()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(callerFor(legacy).userAdmin.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await admin.userAdmin.grants()).toEqual(before);
    }
  });
  it("keeps role changes separate from business grants and revokes old sessions exactly once", async () => {
    const owner = createUser("admin", "role-owner");
    const admin = callerFor(owner);
    const member = createUser("user", "member");
    const id = member.id;
    await admin.userAdmin.grantPermission({ userId: id, permission: "quote:approve" });
    await expect(admin.userAdmin.setRole({ id: owner.id, role: "maintainer" })).rejects.toThrow();
    await expect(callerFor(member).userAdmin.setRole({ id, role: "maintainer" })).rejects.toThrow();
    for (let n = 0; n < 2; n++) await admin.userAdmin.setRole({ id, role: "maintainer" });
    expect((await admin.userAdmin.list()).find(row => row.id === id)?.role).toBe("maintainer");
    expect(db.select().from(schema.users).where(eq(schema.users.id, id)).get()?.tokenVersion).toBe(1);
    await admin.userAdmin.setRole({ id, role: "user" });
    expect(await admin.userAdmin.grants()).toEqual(expect.arrayContaining([
      expect.objectContaining({ userId: id, permission: "quote:approve" }),
    ]));
  });
  it("routes password recovery by actual credential and never exposes its hash", async () => {
    const admin = callerFor(createUser("admin", "owner"));
    const insert = (username: string, source: string, passwordHash: string) =>
      db.insert(schema.users).values({ username, source, passwordHash, status: "approved", role: "user" }).returning().get();
    const temporary = "Account-Fixture-Temp-42";
    const github = insert("external", "github", "oauth:github");
    const linked = insert("dual", "github", hashPasswordSync("Account-Fixture-Original-42"));
    const mapped = insert("mapped", "keycloak", MAPPED_ACCOUNT_PASSWORD_HASH);
    const unknown = insert("unknown", "future", "unsupported");
    const rows = await admin.userAdmin.list();
    expect(rows.every(row => !("passwordHash" in row))).toBe(true);
    expect(rows.map(row => row.passwordRoute)).toEqual(["local", "github", "local", "activate", "unavailable"]);
    const reset = (id: number) => admin.userAdmin.resetPassword({ id, newPassword: temporary });
    for (const entry of [github, unknown]) await expect(reset(entry.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(callerFor(mapped).userAdmin.resetPassword({ id: linked.id, newPassword: temporary }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const entry of [linked, mapped]) {
      await reset(entry.id);
      expect(await callerFor(entry).auth.passwordRoute()).toBe("local");
      const fresh = db.select().from(schema.users).where(eq(schema.users.id, entry.id)).get()!;
      expect(fresh).toMatchObject({ role: "user", status: "approved", mustChangePassword: true, tokenVersion: 1 });
      expect((await verifyPassword(temporary, fresh.passwordHash)).ok).toBe(true);
      await expect(reset(entry.id)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(JSON.stringify(db.select().from(schema.auditLogs).all())).not.toContain(temporary);
  });

  it("does not infer local recovery from a GitHub link on an unknown source", async () => {
    const admin = callerFor(createUser("admin", "account-admin"));
    const entry = db.insert(schema.users).values({
      username: "legacy-linked", source: "unrecognized", githubId: "800771", status: "approved",
      passwordHash: hashPasswordSync("Original-Test-42!"), tokenVersion: 7,
    }).returning().get();
    const before = db.select().from(schema.auditLogs).all();
    const list = await admin.userAdmin.list();
    expect(list.find(row => row.id === entry.id)?.passwordRoute).toBe("unavailable");
    expect(await callerFor(entry).auth.passwordRoute()).toBe("unavailable");
    await expect(admin.userAdmin.resetPassword({ id: entry.id, newPassword: "Temporary-Test-421!" }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.select().from(schema.users).where(eq(schema.users.id, entry.id)).get()).toEqual(entry);
    expect(db.select().from(schema.auditLogs).all()).toEqual(before);
  });

  it("keeps old PATs revoked after reactivation and password reset", async () => {
    const admin = callerFor(createUser("admin", "owner"));
    const { id } = createUser("user", "reactivated");
    const issue = () => issueAgentToken(id, "recovery fixture", ["project:read"]).token;
    const first = issue();
    expect(resolveAgentToken(first)?.user.id).toBe(id);
    await admin.userAdmin.disable({ id });
    const input = { id, newPassword: "Reset-Fixture-Changed-33" };
    await expect(admin.userAdmin.resetPassword(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await admin.userAdmin.enable({ id });
    expect(resolveAgentToken(first)).toBeNull();
    const second = issue();
    await admin.userAdmin.resetPassword(input);
    expect(resolveAgentToken(second)).toBeNull();
  });
  it("lists users and counts pending registrations", async () => {
    const admin = createUser("admin", "admin-1");
    const u1 = createUser("user", "member-1", "approved");
    const pending = createUser("user", "applicant-1", "pending");

    const caller = callerFor(admin);
    const count = await caller.userAdmin.pendingCount();
    expect(count.count).toBe(1);

    const pendingList = await caller.userAdmin.pendingList();
    expect(pendingList.map(item => item.id)).toContain(pending.id);

    const all = await caller.userAdmin.list();
    expect(all.length).toBeGreaterThanOrEqual(3);
    expect(all.some(item => item.id === u1.id)).toBe(true);
  });

  it("handles status transitions: approve, reject, disable, enable", async () => {
    const admin = createUser("admin", "admin-super");
    const pending = createUser("user", "applicant-2", "pending");
    const caller = callerFor(admin);

    // approve: pending -> approved
    const approvedRes = await caller.userAdmin.approve({ id: pending.id });
    expect(approvedRes.status).toBe("approved");

    // disable: approved -> disabled
    const disabledRes = await caller.userAdmin.disable({ id: pending.id });
    expect(disabledRes.status).toBe("disabled");

    // enable: disabled -> approved
    const enabledRes = await caller.userAdmin.enable({ id: pending.id });
    expect(enabledRes.status).toBe("approved");
  });

  it("prevents admin from disabling or demoting self", async () => {
    const admin = createUser("admin", "admin-self");
    const caller = callerFor(admin);

    await expect(caller.userAdmin.disable({ id: admin.id }))
      .rejects.toThrow("不能禁用当前登录的管理员账号");

    await expect(caller.userAdmin.setRole({ id: admin.id, role: "user" }))
      .rejects.toThrow("不能取消自己的管理员权限");
  });

  it("enforces admin continuity: cannot demote the only approved admin", async () => {
    const adminOnly = createUser("admin", "admin-only");
    const otherAdmin = createUser("admin", "admin-other");
    const caller = callerFor(adminOnly);

    // With 2 approved admins, demoting one is allowed
    const demoted = await caller.userAdmin.setRole({ id: otherAdmin.id, role: "user" });
    expect(demoted.role).toBe("user");

    // Now adminOnly is the last admin: cannot demote self or disable
    await expect(caller.userAdmin.setRole({ id: adminOnly.id, role: "user" }))
      .rejects.toThrow();
  });

  it("grants and revokes business permissions", async () => {
    const admin = createUser("admin", "admin-perm");
    const member = createUser("user", "member-perm");
    const caller = callerFor(admin);

    await caller.userAdmin.grantPermission({ userId: member.id, permission: "quote:approve" });
    await caller.userAdmin.grantPermission({ userId: member.id, permission: "contract:finalize" });

    const grants = await caller.userAdmin.grants();
    const memberGrants = grants.filter(item => item.userId === member.id).map(item => item.permission);
    expect(memberGrants).toContain("quote:approve");
    expect(memberGrants).toContain("contract:finalize");

    await caller.userAdmin.revokePermission({ userId: member.id, permission: "quote:approve" });
    const grantsAfter = await caller.userAdmin.grants();
    const memberGrantsAfter = grantsAfter.filter(item => item.userId === member.id).map(item => item.permission);
    expect(memberGrantsAfter).not.toContain("quote:approve");
    expect(memberGrantsAfter).toContain("contract:finalize");
  });

  it("resets password enforcing password policy and increments tokenVersion", async () => {
    const admin = createUser("admin", "admin-pw");
    const member = createUser("user", "member-pw");
    const caller = callerFor(admin);

    // Too short (must be >= 15 chars)
    await expect(caller.userAdmin.resetPassword({ id: member.id, newPassword: "Short1!" }))
      .rejects.toThrow();

    // Valid 15+ char password
    const validPassword = "SafePassword-2026-Release!";
    const res = await caller.userAdmin.resetPassword({ id: member.id, newPassword: validPassword });
    expect(res.success).toBe(true);

    const updated = db.select().from(schema.users).where(eq(schema.users.id, member.id)).get();
    expect(updated?.tokenVersion).toBeGreaterThan(0);
    expect(updated?.mustChangePassword).toBe(true);

    // Cannot reset another admin's password
    const otherAdmin = createUser("admin", "admin-peer");
    await expect(caller.userAdmin.resetPassword({ id: otherAdmin.id, newPassword: validPassword }))
      .rejects.toThrow("不能重置其他管理员的密码");
  });
});

describe("userAdmin createMember (Keycloak mapping)", () => {
  it("maps an existing Keycloak username into an approved member with minimal permissions", async () => {
    const admin = createUser("admin", "admin-add");
    const caller = callerFor(admin);

    const created = await caller.userAdmin.createMember({
      username: "fde-integration",
      displayName: "FDE Integration",
      realName: "外部对接账号",
      role: "user",
    });

    expect(created).toMatchObject({
      username: "fde-integration",
      displayName: "FDE Integration",
      role: "user",
      status: "approved",
      source: "keycloak",
      hasLocalPassword: false,
    });

    const row = db.select().from(schema.users).where(eq(schema.users.id, created.id)).get();
    expect(row?.source).toBe("keycloak");
    expect(row?.realName).toBe("外部对接账号");
    expect(row?.mustChangePassword).toBe(true);

    // 默认零业务授权
    const grants = await caller.userAdmin.grants();
    expect(grants.filter(grant => grant.userId === created.id)).toHaveLength(0);

    // 管理员添加动作本身写入审计
    const audit = db.select().from(schema.auditLogs).where(eq(schema.auditLogs.entityId, created.id)).get();
    expect(audit?.action).toBe("account.created");
  });

  it("assigns role, business permissions and an initial password when provided", async () => {
    const admin = createUser("admin", "admin-add-full");
    const caller = callerFor(admin);
    const initialPassword = "Member-Release-2026!";

    const created = await caller.userAdmin.createMember({
      username: "keycloak-approver",
      role: "user",
      permissions: ["quote:approve", "contract:finalize"],
      initialPassword,
    });

    expect(created.hasLocalPassword).toBe(true);
    expect(created.grantedPermissions).toEqual(["quote:approve", "contract:finalize"]);

    const row = db.select().from(schema.users).where(eq(schema.users.id, created.id)).get();
    expect(row?.role).toBe("user");
    expect(row?.mustChangePassword).toBe(true);
    const passwordCheck = await verifyPassword(initialPassword, row!.passwordHash);
    expect(passwordCheck.ok).toBe(true);

    const grants = await caller.userAdmin.grants();
    const keys = grants.filter(grant => grant.userId === created.id).map(grant => grant.permission).sort();
    expect(keys).toEqual(["contract:finalize", "quote:approve"]);
  });

  it("creates an admin only with an initial password and rejects extra grants", async () => {
    const admin = createUser("admin", "admin-add-admin");
    const caller = callerFor(admin);

    const created = await caller.userAdmin.createMember({
      username: "keycloak-second-admin",
      role: "admin",
      initialPassword: "Admin-Release-2026!",
    });
    expect(created.role).toBe("admin");
    expect(created.source).toBe("keycloak");

    await expect(caller.userAdmin.createMember({
      username: "keycloak-admin-without-password",
      role: "admin",
    })).rejects.toThrow("添加管理员必须设置初始登录密码");

    await expect(caller.userAdmin.createMember({
      username: "keycloak-admin-with-grant",
      role: "admin",
      initialPassword: "Admin-Release-2026!",
      permissions: ["quote:approve"],
    })).rejects.toThrow("管理员默认拥有全部业务权限");
  });

  it("rejects non-admin callers", async () => {
    const member = createUser("user", "member-not-admin");
    const caller = callerFor(member);

    await expect(caller.userAdmin.createMember({ username: "mapped-by-member", role: "user" }))
      .rejects.toThrow("需要管理员权限");
  });

  it("rejects duplicate usernames and invalid role/permission values", async () => {
    const admin = createUser("admin", "admin-add-conflict");
    const caller = callerFor(admin);
    createUser("user", "already-exists");

    await expect(caller.userAdmin.createMember({ username: "already-exists", role: "user" }))
      .rejects.toThrow("已存在");

    await expect(caller.userAdmin.createMember({
      username: "bad-role",
      role: "owner" as "user",
    })).rejects.toThrow();

    await expect(caller.userAdmin.createMember({
      username: "bad-permission",
      role: "user",
      permissions: ["quote:delete" as "quote:approve"],
    })).rejects.toThrow();

    await expect(caller.userAdmin.createMember({ username: "fde integration", role: "user" }))
      .rejects.toThrow("不能包含空白字符");
  });

  it("keeps mapping-only accounts unable to log in with a local password", async () => {
    const admin = createUser("admin", "admin-mapping-only");
    const caller = callerFor(admin);

    const created = await caller.userAdmin.createMember({ username: "mapping-only", role: "user" });
    const row = db.select().from(schema.users).where(eq(schema.users.id, created.id)).get();
    const passwordCheck = await verifyPassword("AnyPassword-2026!", row!.passwordHash);
    expect(passwordCheck.ok).toBe(false);
  });
});
