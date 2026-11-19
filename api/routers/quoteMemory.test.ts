import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";
import { migrateQuoteMemory } from "@db/quote-memory-schema";
import { gatherDraftMemory } from "../services/quoteMemoryService";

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

const db = getDb();
const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  migrateQuoteMemory(sqlite);
}, 30_000);

beforeEach(() => sqlite.exec("SAVEPOINT quote_memory"));
afterEach(() => sqlite.exec("ROLLBACK TO quote_memory; RELEASE quote_memory"));
afterAll(() => sqlite.close());

function createUser(role: "user" | "admin", username: string) {
  return db.insert(schema.users).values({ username, passwordHash: "fixture", displayName: username, role, status: "approved" }).returning().get();
}

function callerFor(user: { id: number; role: string; username: string; displayName: string | null }) {
  return appRouter.createCaller({ user, req: new Request("http://fixture.invalid"), resHeaders: new Headers() });
}

const config = { editionKey: "standard", seats: 20, storageGb: 500, projects: 5, termMonths: 12, taxMode: "inclusive" as const, addons: [], manualDiscountPercent: 0 };

async function createQuote(ownerUsername: string, title: string, customerName = "客户") {
  const owner = createUser("user", ownerUsername);
  const api = callerFor(owner);
  const created = await api.quote.create({ title, customerName, config });
  const revised = await api.quote.revise({ quoteId: created.quote.id, expectedRevisionNo: 0, config: { ...config, seats: 30 }, changeNote: "追加席位" });
  return { owner, api, quote: created.quote, revision: revised.revision };
}

describe("quote memory deletion", () => {
  it("lets the owner delete a note and blocks unrelated users", async () => {
    const { owner, api, quote } = await createQuote("delete-owner", "删除测试报价", "删除客户");
    const note = await api.quoteMemory.add({ quoteId: quote.id, kind: "feedback", content: "待删除的反馈" });
    const stranger = createUser("user", "delete-stranger");
    await expect(callerFor(stranger).quoteMemory.remove({ id: note.id })).rejects.toThrow(/note author or an admin/);
    await api.quoteMemory.remove({ id: note.id });
    const remaining = await api.quoteMemory.search({ quoteId: quote.id });
    expect(remaining).toHaveLength(0);
    expect(owner.id).toBeGreaterThan(0);
  });

  it("filters notes by kind", async () => {
    const { api, quote } = await createQuote("kind-owner", "类型筛选报价", "类型客户");
    await api.quoteMemory.add({ quoteId: quote.id, kind: "feedback", content: "反馈一" });
    await api.quoteMemory.add({ quoteId: quote.id, kind: "outcome", content: "成交结果一" });
    const onlyFeedback = await api.quoteMemory.search({ quoteId: quote.id, kind: "feedback" });
    expect(onlyFeedback.map(item => item.content)).toEqual(["反馈一"]);
  });
});

describe("quote memory sharing", () => {
  it("lets readers of the quote contribute notes; approvers keep the same rights with read-all", async () => {
    const { owner, api, quote } = await createQuote("shared-owner", "共享记忆报价", "共享客户");
    await api.quoteMemory.add({ quoteId: quote.id, kind: "feedback", content: "客户更关注交付周期" });
    const sales = createUser("user", "shared-sales");
    const salesApi = callerFor(sales);
    // 未挂项目的报价视同 internal：普通用户可读，也可补充经验（写入带归属）。
    expect(await salesApi.quoteMemory.search({ quoteId: quote.id })).toHaveLength(1);
    await salesApi.quoteMemory.add({ quoteId: quote.id, kind: "outcome", content: "销售补充：客户已确认预算" });
    const notes = await salesApi.quoteMemory.search({ quoteId: quote.id });
    expect(notes).toHaveLength(2);
    expect(notes.some(item => item.content.includes("销售补充"))).toBe(true);
    expect(notes.some(item => item.content === "客户更关注交付周期")).toBe(true);
    // 授予报价审批权后，授权人获得域内全局读权，对任意报价都可读可写。
    db.insert(schema.userPermissions).values({ userId: sales.id, permission: "quote:approve", grantedBy: owner.id }).run();
    await salesApi.quoteMemory.add({ quoteId: quote.id, kind: "outcome", content: "销售补充：客户已确认预算" });
    const after = await api.quoteMemory.search({ quoteId: quote.id });
    expect(after).toHaveLength(2);
    expect(after.some(item => item.creatorName === "shared-sales")).toBe(true);
  });

  it("does not recall memories of a restricted-project quote for non-members", async () => {
    const { api, quote, owner } = await createQuote("scope-owner", "受限记忆报价", "受限客户");
    await api.quoteMemory.add({ quoteId: quote.id, kind: "outcome", content: "受限项目的成交经验" });
    const outsider = createUser("user", "memory-outsider");
    const actor = { id: outsider.id, role: outsider.role };

    // 未挂项目：视同 internal，可读。
    expect((await gatherDraftMemory({ customerName: "受限客户", actor })).map(item => item.quoteId)).toContain(quote.id);

    const group = db.insert(schema.customerGroups).values({ name: "受限客户组", normalizedName: "受限客户组" }).returning().get();
    const project = db.insert(schema.projects).values({
      code: "P-MEMORY-SCOPE", customerGroupId: group.id, name: "受限记忆项目", accessLevel: "restricted", ownerUserId: owner.id,
    }).returning().get();
    db.update(schema.quotes).set({ projectId: project.id }).where(eq(schema.quotes.id, quote.id)).run();

    // 客户名命中也不能绕过硬权限：受限项目记忆对非成员必须为空。
    expect((await gatherDraftMemory({ customerName: "受限客户", actor })).map(item => item.quoteId)).not.toContain(quote.id);
  });
});

describe("quote memory", () => {
  it("stores feedback and outcome notes with quote and revision references", async () => {
    const { api, quote, revision } = await createQuote("memory-owner", "试点报价", "某客户");
    const feedback = await api.quoteMemory.add({ quoteId: quote.id, kind: "feedback", content: "客户认为实施费偏高" });
    const outcome = await api.quoteMemory.add({ quoteId: quote.id, revisionNo: revision.revisionNo, kind: "outcome", content: "成交，最终折扣 5%" });
    const firstRevisionFeedback = await api.quoteMemory.add({ quoteId: quote.id, revisionNo: 0, kind: "feedback", content: "首版客户反馈" });

    const result = await api.quoteMemory.search({ quoteId: quote.id });
    expect(result.map(item => item.id)).toEqual([firstRevisionFeedback.id, outcome.id, feedback.id]);
    // 未显式指定版本时默认绑定当前最新修订（幂等写入按该版本去重）
    expect(result[2]).toMatchObject({ quoteId: quote.id, revisionNo: revision.revisionNo, kind: "feedback", quoteNo: quote.quoteNo, quoteTitle: "试点报价", customerName: "某客户" });
    expect(result[0]).toMatchObject({ revisionNo: 0, kind: "feedback" });
    expect(result[1]).toMatchObject({ revisionNo: revision.revisionNo, kind: "outcome", createdBy: expect.any(Number) });
  });

  it("lists notes for readable accounts while keeping write attribution", async () => {
    const { owner, quote } = await createQuote("memory-secret", "共享报价", "共享客户");
    await callerFor(owner).quoteMemory.add({ quoteId: quote.id, kind: "outcome", content: "内部成本备注" });

    const sales = createUser("user", "memory-sales");
    const salesApi = callerFor(sales);
    // 未挂项目的报价对登录用户可读，因此经验列表也能看到，并可补充带归属的新经验。
    expect(await salesApi.quoteMemory.search({})).toHaveLength(1);
    await salesApi.quoteMemory.add({ quoteId: quote.id, kind: "feedback", content: "销售补充的客户反馈" });
    expect((await salesApi.quoteMemory.search({})).map(item => item.creatorName))
      .toEqual(expect.arrayContaining(["memory-sales"]));

    const admin = createUser("admin", "memory-admin");
    const adminNote = await callerFor(admin).quoteMemory.add({ quoteId: quote.id, kind: "feedback", content: "管理员跟进" });
    const ids = (await callerFor(admin).quoteMemory.search({ quoteId: quote.id })).map(item => item.id);
    expect(ids).toContain(adminNote.id);
    expect(ids).toHaveLength(3);
  });

  it("escapes LIKE wildcards and applies bounded limits and cursor pagination", async () => {
    const { api, quote } = await createQuote("memory-search", "搜索报价", "搜索客户");
    for (const content of ["折扣 10%", "折扣 20%", "普通备注"]) {
      await api.quoteMemory.add({ quoteId: quote.id, kind: "feedback", content });
    }
    const percent = await api.quoteMemory.search({ query: "%" });
    expect(percent).toHaveLength(2);
    const underscore = await api.quoteMemory.search({ query: "_" });
    expect(underscore).toHaveLength(0);

    const first = await api.quoteMemory.search({ limit: 1 });
    expect(first).toHaveLength(1);
    const next = await api.quoteMemory.search({ limit: 50, beforeId: first[0].id });
    expect(next).toHaveLength(2);
    expect(next.every(item => item.id < first[0].id)).toBe(true);
  });

  it("rejects blank notes, invalid kinds, oversized content, and unknown revisions", async () => {
    const { api, quote } = await createQuote("memory-validation", "校验报价");
    await expect(api.quoteMemory.add({ quoteId: quote.id, kind: "feedback", content: "   " })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(api.quoteMemory.add({ quoteId: quote.id, kind: "outcome", content: "x".repeat(4001) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(api.quoteMemory.add({ quoteId: quote.id, revisionNo: 99, kind: "feedback", content: "无此修订" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(api.quoteMemory.search({ limit: 51 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(api.quoteMemory.add({ quoteId: 999_999, kind: "feedback", content: "不存在" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(api.quoteMemory.add({ quoteId: quote.id, kind: "other" as never, content: "类型" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
