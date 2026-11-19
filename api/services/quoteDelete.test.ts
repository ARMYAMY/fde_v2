/**
 * 报价软删除（回收站）单测 —— 2026-11-17 lane: quote-delete-pi。
 * 覆盖验收要求的 5 条后端行为 + 迁移可回滚：
 *   1. 草稿（测算中）可删除，落 quote_events + audit_logs
 *   2. 待审批报价拒绝删除，返回明确中文业务错误
 *   3. 已删除记录默认不出现在列表/统计口径（total、客户维度列表、报价经验）
 *   4. 恢复后重新可见，状态还原成删除前的值
 *   5. 审计日志（谁/何时/哪张/原状态）落库
 *   6. schema 迁移：先备份 WAL 再补列，且可回滚（数据一条不丢）
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { sql } from "drizzle-orm";
import Database from "better-sqlite3";
import * as schema from "@db/schema";
import type { ProductQuoteConfig, QuoteConfig } from "@contracts/quote";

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
import { countDeletedQuotes } from "./quoteService";
import { listQuotesByCustomerGroup } from "./customerLink";
import { getDb, getSqliteClient } from "../queries/connection";
import { migrateQuoteDeleteSchema, QUOTE_DELETE_MIGRATION, quoteDeleteSchemaCurrent, rollbackQuoteDeleteSchema } from "@db/quote-delete-schema";

const db = getDb();
const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT quote_delete"));
afterEach(() => {
  vi.restoreAllMocks();
  sqlite.exec("ROLLBACK TO quote_delete; RELEASE quote_delete");
});
afterAll(() => sqlite.close());

function createUser(role: "user" | "admin", username: string) {
  return db.insert(schema.users).values({ username, passwordHash: "fixture-no-login", displayName: username, role, status: "approved" }).returning().get();
}
function callerFor(user: { id: number; role: string; username: string; displayName: string | null }) {
  return appRouter.createCaller({ user, req: new Request("http://fixture.invalid"), resHeaders: new Headers() });
}
function config(overrides: Partial<ProductQuoteConfig> = {}): QuoteConfig {
  return { mode: "product", editionKey: "standard", seats: 10, storageGb: 100, projects: 3, termMonths: 12, taxMode: "inclusive", addons: [], manualDiscountPercent: 0, ...overrides };
}

describe("报价软删除：草稿可删 + 审计落库", () => {
  it("删除草稿后从列表与统计消失，事件与审计同时落库，详情拒绝打开", async () => {
    const owner = createUser("user", "delete-owner");
    const api = callerFor(owner);
    const created = await api.quote.create({ title: "可删草稿", customerName: "删除客户", config: config() });
    const visibleBefore = await api.quote.list({ pageSize: 20 });
    expect(visibleBefore.total).toBe(1);

    const deleted = await api.quote.delete({ quoteId: created.quote.id });
    expect(deleted.status).toBe("draft");
    expect(deleted.deletedAt).toBeInstanceOf(Date);

    const row = db.select().from(schema.quotes).where(sql`id = ${created.quote.id}`).get();
    expect(row?.deletedAt).toBeInstanceOf(Date);
    expect(row?.deletedBy).toBe(owner.id);
    expect(row?.deletedFromStatus).toBe("draft");
    // 物理报单与修订版本全部保留（软删除，不是物理删除）。
    expect(db.select().from(schema.quoteRevisions).where(sql`quote_id = ${created.quote.id}`).all()).toHaveLength(1);

    const visibleAfter = await api.quote.list({ pageSize: 20 });
    expect(visibleAfter.total).toBe(0);
    expect(visibleAfter.items).toHaveLength(0);

    const recycle = await api.quote.list({ pageSize: 20, status: "deleted" });
    expect(recycle.total).toBe(1);
    expect(recycle.items[0]?.id).toBe(created.quote.id);
    expect(await api.quote.deletedCount()).toBe(1);

    await expect(api.quote.get({ quoteId: created.quote.id })).rejects.toThrow(/已删除/);
    await expect(api.quote.revise({ quoteId: created.quote.id, expectedRevisionNo: 0, config: config() })).rejects.toThrow(/已删除/);

    const events = db.select().from(schema.quoteEvents).where(sql`quote_id = ${created.quote.id}`).all();
    expect(events.some(event => event.eventType === "deleted" && event.actorUserId === owner.id)).toBe(true);

    const audits = db.select().from(schema.auditLogs).where(sql`action = 'quote.deleted'`).all();
    expect(audits).toHaveLength(1);
    expect(audits[0].entityType).toBe("quote");
    expect(audits[0].entityId).toBe(created.quote.id);
    expect(audits[0].actorUserId).toBe(owner.id);
    expect(audits[0].beforeJson).toMatchObject({ status: "draft", deletedAt: null });
    expect(audits[0].afterJson).toMatchObject({ deletedFromStatus: "draft" });
    expect(audits[0].createdAt).toBeInstanceOf(Date);
  });
});

describe("报价软删除：状态强校验", () => {
  it("待审批报价拒绝删除，返回明确中文错误且不改任何字段", async () => {
    const owner = createUser("user", "pending-owner");
    createUser("admin", "pending-approver");
    const api = callerFor(owner);
    const created = await api.quote.create({ title: "待审批报价", customerName: "审批客户", config: config() });
    await api.quote.changeStatus({ quoteId: created.quote.id, expectedRevisionNo: 0, status: "pending_approval" });

    await expect(api.quote.delete({ quoteId: created.quote.id })).rejects.toThrow(/只有草稿（测算中）报价可以删除/);
    const row = db.select().from(schema.quotes).where(sql`id = ${created.quote.id}`).get();
    expect(row?.deletedAt).toBeNull();
    expect(row?.status).toBe("pending_approval");
    expect((await api.quote.list({ pageSize: 20 })).total).toBe(1);
    expect(await api.quote.deletedCount()).toBe(0);
  });

  it("已发送/已成交等已生效报价同样拒绝删除，非负责人也拒绝", async () => {
    const owner = createUser("user", "sent-owner");
    const stranger = createUser("user", "sent-stranger");
    const api = callerFor(owner);
    const created = await api.quote.create({ title: "已发送报价", customerName: "生效客户", config: config() });
    await api.quote.changeStatus({ quoteId: created.quote.id, expectedRevisionNo: 0, status: "sent" });

    await expect(api.quote.delete({ quoteId: created.quote.id })).rejects.toThrow(/只有草稿（测算中）报价可以删除/);
    // 其他人的草稿同样不能删（与既有编辑权限一致：只有负责人或管理员）。
    const othersDraft = await api.quote.create({ title: "别人的草稿", customerName: "生效客户", config: config() });
    await expect(callerFor(stranger).quote.delete({ quoteId: othersDraft.quote.id })).rejects.toThrow(/只有报价负责人或管理员/);
    expect(await api.quote.deletedCount()).toBe(0);
  });
});

describe("报价软删除：列表/统计/客户维度口径", () => {
  it("已删除报价不计入列表 total、客户维度列表与报价经验，但回收站能查到", async () => {
    const owner = createUser("user", "scope-owner");
    const api = callerFor(owner);
    const group = db.insert(schema.customerGroups).values({ name: "口径客户组", normalizedName: "口径客户组" }).returning().get();
    const keep = await api.quote.create({ title: "保留草稿", customerName: group.name, customerGroupId: group.id, config: config() });
    const drop = await api.quote.create({ title: "待删草稿", customerName: group.name, customerGroupId: group.id, config: config() });
    await api.quote.delete({ quoteId: drop.quote.id, note: "口径测试" });

    const list = await api.quote.list({ pageSize: 20 });
    expect(list.total).toBe(1);
    expect(list.items.map(item => item.id)).toEqual([keep.quote.id]);
    expect(list.items[0].totalCents).toBe(keep.quote.totalCents);

    const byCustomer = await listQuotesByCustomerGroup(owner, group.id);
    expect(byCustomer.items.map(item => item.title)).toEqual(["保留草稿"]);

    // 金额合计口径：回收站里的报价不应再被统计（直接对列表数据求和验证）。
    const sumVisible = list.items.reduce((sum, item) => sum + item.totalCents, 0);
    expect(sumVisible).toBe(keep.quote.totalCents);
    expect(await countDeletedQuotes(owner)).toBe(1);
    expect((await api.quote.list({ status: "deleted" })).items[0]?.totalCents).toBe(drop.quote.totalCents);

    // 报价经验检索同样不返回已删除报价的经验。
    sqlite.prepare("INSERT INTO quote_memory_notes (quote_id, revision_no, kind, content, created_by) VALUES (?, 0, 'feedback', '客户更关注交付周期', ?)").run(drop.quote.id, owner.id);
    const memory = await api.quoteMemory.search({ limit: 20 });
    expect(memory.some(note => note.quoteId === drop.quote.id)).toBe(false);
  });
});

describe("报价软删除：恢复", () => {
  it("恢复后回到原状态与列表原位置，统计复原且记录审计", async () => {
    const owner = createUser("user", "restore-owner");
    const api = callerFor(owner);
    const created = await api.quote.create({ title: "待恢复草稿", customerName: "恢复客户", config: config() });
    await api.quote.delete({ quoteId: created.quote.id });

    const restored = await api.quote.restore({ quoteId: created.quote.id });
    expect(restored.status).toBe("draft");
    const row = db.select().from(schema.quotes).where(sql`id = ${created.quote.id}`).get();
    expect(row?.deletedAt).toBeNull();
    expect(row?.deletedBy).toBeNull();
    expect(row?.deletedFromStatus).toBeNull();
    expect(row?.status).toBe("draft");

    const list = await api.quote.list({ pageSize: 20 });
    expect(list.total).toBe(1);
    expect(list.items[0]?.id).toBe(created.quote.id);
    expect(await api.quote.deletedCount()).toBe(0);
    const recycle = await api.quote.list({ status: "deleted" });
    expect(recycle.total).toBe(0);
    await expect(api.quote.get({ quoteId: created.quote.id })).resolves.toMatchObject({ quote: { id: created.quote.id, status: "draft" } });

    const audits = db.select().from(schema.auditLogs).where(sql`action = 'quote.restored'`).all();
    expect(audits).toHaveLength(1);
    expect(audits[0].entityId).toBe(created.quote.id);
    expect(audits[0].beforeJson).toMatchObject({ deletedFromStatus: "draft", status: "draft" });
    expect(audits[0].afterJson).toMatchObject({ deletedAt: null, status: "draft" });
    // 重复恢复是幂等的业务错误，不静默成功。
    await expect(api.quote.restore({ quoteId: created.quote.id })).rejects.toThrow(/不在「已删除」中/);
  });
});

describe("软删除 schema 迁移", () => {
  it("迁移前先备份数据库文件，补列成功且可回滚（数据不丢）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fde-quote-delete-"));
    const file = path.join(dir, "legacy.db");
    const legacy = new Database(file);
    legacy.pragma("journal_mode = WAL");
    legacy.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL);
      CREATE TABLE quotes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        quote_no TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        total_cents INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO users (username) VALUES ('legacy-owner');
      INSERT INTO quotes (quote_no, title, customer_name, status, total_cents) VALUES ('QT-LEGACY-1', '旧库草稿', '旧客户', 'draft', 12300);
    `);
    expect(quoteDeleteSchemaCurrent(legacy)).toBe(false);

    const migrated = migrateQuoteDeleteSchema(legacy);
    expect(migrated.applied).toBe(true);
    expect(migrated.backupPath).toBe(`${path.resolve(file)}.pre-${QUOTE_DELETE_MIGRATION}.bak`);
    expect(fs.existsSync(migrated.backupPath as string)).toBe(true);
    const backup = new Database(migrated.backupPath as string, { readonly: true });
    // 备份是迁移前的结构：还没有 deleted_at。
    expect((backup.pragma("table_info(quotes)") as Array<{ name: string }>).some(column => column.name === "deleted_at")).toBe(false);
    expect(backup.prepare("SELECT quote_no FROM quotes").all()).toHaveLength(1);
    backup.close();

    expect(quoteDeleteSchemaCurrent(legacy)).toBe(true);
    expect((legacy.pragma("table_info(quotes)") as Array<{ name: string }>).map(column => column.name))
      .toEqual(expect.arrayContaining(["deleted_at", "deleted_by", "deleted_from_status"]));
    expect(legacy.prepare("SELECT count(*) AS n FROM quotes").get()).toMatchObject({ n: 1 });
    expect(legacy.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(QUOTE_DELETE_MIGRATION)).toBeTruthy();

    // 可回滚：删列并清迁移标记，业务数据（报价行/金额）不受影响。
    const rolledBack = rollbackQuoteDeleteSchema(legacy);
    expect(rolledBack.rolledBack).toBe(true);
    expect(quoteDeleteSchemaCurrent(legacy)).toBe(false);
    expect(legacy.prepare("SELECT quote_no, total_cents FROM quotes").all()).toEqual([{ quote_no: "QT-LEGACY-1", total_cents: 12300 }]);
    legacy.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
