import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import superjson from "superjson";
import * as schema from "@db/schema";
import { DEFAULT_CONTACT_ANONYMOUS } from "@contracts/customerContactPrivacy";
import type { SetContactPrivacyInput } from "@contracts/customerContactPrivacy";

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "customer-contact-privacy-409.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: tables });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import type { AppRouter } from "../../api/router";
import { createApp } from "../../api/app";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken } from "../../api/services/authToken";
import { setContactPrivacy } from "../../api/application/customer/contactPrivacySettings";

const db = getDb(), sqlite = getSqliteClient(), app = createApp();
const action = "customer.contact_privacy.set";

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  sqlite.exec(readFileSync(new URL("../../db/bootstrap/access-requests.sql", import.meta.url), "utf8"));
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT contact_privacy_409"));
afterEach(() => sqlite.exec("ROLLBACK TO contact_privacy_409; RELEASE contact_privacy_409"));
afterAll(() => sqlite.close());

function api(token?: string, loseResponse = false) {
  return createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({
    url: "http://fixture.invalid/api/trpc", transformer: superjson,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    fetch: async (input, init) => {
      const response = await app.fetch(new Request(String(input), init));
      if (loseResponse) {
        loseResponse = false;
        throw new Error("Synthetic response loss after server commit");
      }
      return response;
    },
  })] });
}

async function actor(username: string, role = "user") {
  const user = db.insert(schema.users).values({ username, role, status: "approved", passwordHash: "synthetic-unused" }).returning().get();
  const token = await issueAccessToken(user.id, user.tokenVersion);
  return { user, token, api: api(token) };
}

async function fixture() {
  const owner = await actor("privacy-owner");
  const reader = await actor("privacy-reader");
  const admin = await actor("privacy-admin", "admin");
  const next = await actor("privacy-next");
  const group = db.insert(schema.customerGroups).values({ name: "合成匿名设置客户", normalizedName: "contact-privacy-409" }).returning().get();
  db.insert(schema.customerMasterProfiles).values({ customerGroupId: group.id, initialFollowerUserId: owner.user.id }).run();
  sqlite.prepare(`INSERT INTO access_requests(object_type,object_id,applicant_id,reason,status,processed_by,processed_at)
    VALUES ('customer',?,?, '合成只读授权','approved',?,?)`).run(group.id, reader.user.id, owner.user.id, 1_800_000_000);
  db.insert(schema.quoteSettings).values({ key: "company.profile", value: '{"name":"合成公司"}' }).run();
  const input: SetContactPrivacyInput = { groupId: group.id, anonymous: !DEFAULT_CONTACT_ANONYMOUS,
    expectedVersion: 0, expectedOwnerUserId: owner.user.id, operationId: randomUUID() };
  return { owner, reader, admin, next, group, input };
}

const audits = () => db.select().from(schema.auditLogs).where(eq(schema.auditLogs.action, action)).all();
const setting = (groupId: number) => db.select().from(schema.quoteSettings)
  .where(eq(schema.quoteSettings.key, `customer.contactPrivacy:${groupId}`)).get();

describe("#409 customer contact privacy settings through real HTTP and SQLite", () => {
  it("shares the persisted setting with every authorized reader and preserves unrelated settings", async () => {
    const f = await fixture();
    const key = { groupId: f.group.id };
    expect(await f.owner.api.customerGroup.getContactPrivacy.query(key)).toEqual({
      anonymous: DEFAULT_CONTACT_ANONYMOUS, version: 0, ownerUserId: f.owner.user.id, canManage: true,
    });
    const saved = await f.owner.api.customerGroup.setContactPrivacy.mutate(f.input);
    expect(saved).toEqual({ anonymous: f.input.anonymous, version: 1, ownerUserId: f.owner.user.id, canManage: true });
    for (const viewer of [f.reader, f.admin]) {
      expect(await api(viewer.token).customerGroup.getContactPrivacy.query(key)).toEqual({ ...saved, canManage: false });
      await expect(viewer.api.customerGroup.setContactPrivacy.mutate(f.input))
        .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    }
    expect(JSON.parse(setting(f.group.id)!.value)).toEqual({ anonymous: f.input.anonymous, version: 1 });
    expect(db.select().from(schema.quoteSettings).where(eq(schema.quoteSettings.key, "company.profile")).get()?.value)
      .toBe('{"name":"合成公司"}');
    expect(audits()).toMatchObject([{ actorUserId: f.owner.user.id, entityId: f.group.id,
      beforeJson: { anonymous: DEFAULT_CONTACT_ANONYMOUS, version: 0 },
      afterJson: { anonymous: f.input.anonymous, version: 1, operationId: f.input.operationId } }]);
  });

  it("keeps absent owners, outsiders, revoked readers and cross-customer requests blocked", async () => {
    const f = await fixture();
    const key = { groupId: f.group.id };
    await expect(f.next.api.customerGroup.getContactPrivacy.query(key)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await expect(api().customerGroup.setContactPrivacy.mutate(f.input)).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    sqlite.prepare("UPDATE access_requests SET status='cancelled'").run();
    await expect(f.reader.api.customerGroup.getContactPrivacy.query(key)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    const unassigned = db.insert(schema.customerGroups).values({ name: "合成无负责人客户", normalizedName: "unassigned-409" }).returning().get();
    expect(await f.admin.api.customerGroup.getContactPrivacy.query({ groupId: unassigned.id }))
      .toMatchObject({ ownerUserId: null, canManage: false });
    for (const actor of [f.owner, f.admin]) {
      await expect(actor.api.customerGroup.setContactPrivacy.mutate({ ...f.input, groupId: unassigned.id,
        expectedOwnerUserId: actor.user.id })).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    }
    await expect(f.owner.api.customerGroup.getContactPrivacy.query({ groupId: 99999 }))
      .rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
    expect(audits()).toEqual([]);
    expect(setting(f.group.id)).toBeUndefined();
  });

  it("returns the newest setting for an identical replay and rejects changed replay parameters", async () => {
    const f = await fixture();
    await f.owner.api.customerGroup.setContactPrivacy.mutate(f.input);
    const newest = await f.owner.api.customerGroup.setContactPrivacy.mutate({ ...f.input,
      anonymous: DEFAULT_CONTACT_ANONYMOUS, expectedVersion: 1, operationId: randomUUID() });
    expect(newest.version).toBe(2);
    expect(await f.owner.api.customerGroup.setContactPrivacy.mutate(f.input)).toEqual(newest);
    for (const changed of [{ anonymous: DEFAULT_CONTACT_ANONYMOUS }, { expectedVersion: 1 }]) {
      await expect(f.owner.api.customerGroup.setContactPrivacy.mutate({ ...f.input, ...changed }))
        .rejects.toMatchObject({ data: { code: "CONFLICT" } });
    }
    const same = await f.owner.api.customerGroup.setContactPrivacy.mutate({ ...f.input,
      anonymous: newest.anonymous, expectedVersion: newest.version, operationId: randomUUID() });
    expect(same).toEqual(newest);
    expect(audits()).toHaveLength(3);
  });

  it("recovers a committed response loss with the original operation and one audit", async () => {
    const f = await fixture();
    await expect(api(f.owner.token, true).customerGroup.setContactPrivacy.mutate(f.input)).rejects.toThrow();
    expect(JSON.parse(setting(f.group.id)!.value).version).toBe(1);
    expect(await f.owner.api.customerGroup.setContactPrivacy.mutate(f.input)).toMatchObject({ version: 1, anonymous: f.input.anonymous });
    expect(audits()).toHaveLength(1);
  });

  it("allows one competing setting change and refuses stale versions without overwriting", async () => {
    const f = await fixture();
    const result = await Promise.allSettled([
      f.owner.api.customerGroup.setContactPrivacy.mutate(f.input),
      api(f.owner.token).customerGroup.setContactPrivacy.mutate({ ...f.input, operationId: randomUUID() }),
    ]);
    expect(result.filter(row => row.status === "fulfilled")).toHaveLength(1);
    expect(result.filter(row => row.status === "rejected")).toMatchObject([{ reason: { data: { code: "CONFLICT" } } }]);
    expect(audits()).toHaveLength(1);
    expect(JSON.parse(setting(f.group.id)!.value)).toEqual({ anonymous: f.input.anonymous, version: 1 });
  });

  it("rechecks the current owner before retries and rejects a recipient's stale owner snapshot", async () => {
    const f = await fixture();
    await f.owner.api.customerGroup.setContactPrivacy.mutate(f.input);
    await f.owner.api.customerGroup.transferOwner.mutate({ groupId: f.group.id,
      expectedOwnerUserId: f.owner.user.id, ownerUserId: f.next.user.id });
    await expect(f.owner.api.customerGroup.setContactPrivacy.mutate(f.input)).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    const nextInput = { ...f.input, operationId: randomUUID(), expectedVersion: 1, anonymous: DEFAULT_CONTACT_ANONYMOUS };
    await expect(f.next.api.customerGroup.setContactPrivacy.mutate(nextInput)).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(await f.next.api.customerGroup.setContactPrivacy.mutate({ ...nextInput, expectedOwnerUserId: f.next.user.id }))
      .toMatchObject({ ownerUserId: f.next.user.id, version: 2, canManage: true });
    expect(audits()).toHaveLength(2);
  });

  it("rechecks account state inside the write transaction even for an existing receipt", async () => {
    const f = await fixture();
    await f.owner.api.customerGroup.setContactPrivacy.mutate(f.input);
    for (const status of ["pending", "disabled", "rejected"]) {
      db.update(schema.users).set({ status }).where(eq(schema.users.id, f.owner.user.id)).run();
      await expect(f.owner.api.customerGroup.setContactPrivacy.mutate(f.input)).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
      expect(() => setContactPrivacy(f.owner.user, f.input)).toThrow("当前账号暂不能操作");
    }
    db.update(schema.users).set({ status: "approved", mustChangePassword: true }).where(eq(schema.users.id, f.owner.user.id)).run();
    expect(() => setContactPrivacy(f.owner.user, f.input)).toThrow("当前账号暂不能操作");
    expect(audits()).toHaveLength(1);
  });

  it("rolls the setting back if its audit fails and permits a clean retry", async () => {
    const f = await fixture();
    sqlite.exec(`CREATE TEMP TRIGGER reject_privacy_audit BEFORE INSERT ON audit_logs
      WHEN NEW.action='${action}' BEGIN SELECT RAISE(ABORT, 'synthetic audit unavailable'); END`);
    await expect(f.owner.api.customerGroup.setContactPrivacy.mutate(f.input)).rejects.toThrow();
    expect(setting(f.group.id)).toBeUndefined();
    expect(audits()).toEqual([]);
    sqlite.exec("DROP TRIGGER reject_privacy_audit");
    expect(await f.owner.api.customerGroup.setContactPrivacy.mutate(f.input)).toMatchObject({ version: 1 });
    expect(audits()).toHaveLength(1);
  });

  it("rejects malformed or forged requests and refuses corrupt persisted settings", async () => {
    const f = await fixture();
    for (const extra of [{ groupId: 0 }, { expectedOwnerUserId: null }, { expectedVersion: -1 },
      { operationId: "invalid" }, { anonymous: "false" }, { actorId: f.owner.user.id }]) {
      await expect(f.owner.api.customerGroup.setContactPrivacy.mutate({ ...f.input, ...extra } as SetContactPrivacyInput))
        .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    }
    expect(audits()).toEqual([]);
    const corrupt = '{"anonymous":"PRIVATE-CORRUPT-409","version":0}';
    db.insert(schema.quoteSettings).values({ key: `customer.contactPrivacy:${f.group.id}`, value: corrupt }).run();
    await expect(f.owner.api.customerGroup.getContactPrivacy.query({ groupId: f.group.id }))
      .rejects.toMatchObject({ data: { code: "INTERNAL_SERVER_ERROR" } });
    await expect(f.owner.api.customerGroup.setContactPrivacy.mutate(f.input)).rejects.toThrow();
    expect(setting(f.group.id)?.value).toBe(corrupt);
    expect(audits()).toEqual([]);
  });
});
