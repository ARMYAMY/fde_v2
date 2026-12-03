import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import * as schema from "@db/schema";
import { eq } from "drizzle-orm";
import {
  computeQuote,
  defaultPriceBookRules,
  type ProductQuoteConfig,
  type QuoteConfig,
} from "@contracts/quote";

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
import { listQuotes } from "./quoteService";
import { gatherDraftMemory } from "./quoteMemoryService";
import { getDb, getSqliteClient } from "../queries/connection";

const db = getDb();
const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) {
    sqlite.exec(statement);
  }
}, 30_000);

beforeEach(() => sqlite.exec("SAVEPOINT quote_lifecycle"));
afterEach(() => {
  vi.restoreAllMocks();
  sqlite.exec("ROLLBACK TO quote_lifecycle; RELEASE quote_lifecycle");
});
afterAll(() => sqlite.close());

function createUser(role: "user" | "admin", username: string) {
  return db
    .insert(schema.users)
    .values({
      username,
      passwordHash: "fixture-no-login",
      displayName: username,
      role,
      status: "approved",
    })
    .returning()
    .get();
}

function callerFor(user: { id: number; role: string; username: string; displayName: string | null }) {
  return appRouter.createCaller({
    user,
    req: new Request("http://fixture.invalid"),
    resHeaders: new Headers(),
  });
}

function config(overrides: Partial<ProductQuoteConfig> = {}): QuoteConfig {
  return {
    mode: "product",
    editionKey: "standard",
    seats: 20,
    storageGb: 500,
    projects: 5,
    termMonths: 12,
    taxMode: "inclusive",
    addons: [],
    manualDiscountPercent: 0,
    ...overrides,
  };
}

describe("quote presentation", () => {
  it("stores format fields without changing revision amounts and rejects other users", async () => {
    const owner = createUser("user", "presentation-owner");
    const stranger = createUser("user", "presentation-stranger");
    const api = callerFor(owner);
    const created = await api.quote.create({
      title: "格式定制报价",
      customerName: "格式客户",
      config: config(),
    });
    const before = await api.quote.get({ quoteId: created.quote.id });
    expect(before.ruleFindings.map(finding => finding.message)).toEqual(expect.arrayContaining([
      "付款条件未填写，建议发送前补充。",
      "联系人姓名和邮箱均为空，建议补充至少一项。",
    ]));
    const presentation = await api.quote.updatePresentation({
      quoteId: created.quote.id,
      presentation: {
        validUntil: "2026-12-31",
        contactName: "张工",
        paymentTerms: "签约后支付 50%，验收后支付 50%",
        deliveryScope: "含部署与培训",
        notes: "价格含税",
        showLineExplanations: true,
      },
    });
    expect(presentation.validUntil).toBe("2026-12-31");
    const detail = await api.quote.get({ quoteId: created.quote.id });
    expect(detail.quote.presentationJson).toMatchObject({ contactName: "张工", showLineExplanations: true });
    expect(detail.ruleFindings.filter(finding => finding.area === "completeness" && finding.severity === "warning")).toEqual([]);
    expect(detail.currentRevision?.breakdownJson.totals.totalCents).toBe(created.quote.totalCents);
    expect(detail.events.map(event => event.eventType)).toContain("presentation_updated");
    await expect(
      callerFor(stranger).quote.updatePresentation({
        quoteId: created.quote.id,
        presentation: { notes: "越权修改" },
      })
    ).rejects.toThrow(/负责人或管理员/);
  });
});

describe("quote list filters", () => {
  it("filters by quote mode and sorts by amount", async () => {
    const owner = createUser("user", "list-owner");
    const api = callerFor(owner);
    const rules = defaultPriceBookRules();
    const projectConfig: QuoteConfig = {
      mode: "project",
      phases: [{ key: "phase-1", name: "交付阶段", lines: [{ roleKey: rules.laborRoles[0].key, days: 10 }] }],
      expenses: [],
      taxMode: "inclusive",
      manualDiscountPercent: 0,
    };
    const product = await api.quote.create({ title: "小产品报价", customerName: "列表客户", config: config({ seats: 10 }) });
    const project = await api.quote.create({ title: "大项目报价", customerName: "列表客户", config: projectConfig });
    const projects = await api.quote.list({ mode: "project" });
    expect(projects.items.map(item => item.title)).toEqual(["大项目报价"]);
    const byAmount = await api.quote.list({ sort: "amount" });
    expect(byAmount.items[0].totalCents).toBeGreaterThanOrEqual(byAmount.items[1].totalCents);
    expect(byAmount.items.some(item => item.id === product.quote.id)).toBe(true);
    expect(byAmount.items.some(item => item.id === project.quote.id)).toBe(true);
  });
});

describe("quote list pagination", () => {
  it("returns paged items with total/totalPages and clamps out-of-range pages", async () => {
    const owner = createUser("user", "paging-owner");
    const api = callerFor(owner);
    for (let index = 0; index < 25; index += 1) {
      await api.quote.create({ title: `分页报价 ${index + 1}`, customerName: "分页客户", config: config({ seats: 10 }) });
    }
    const page1 = await api.quote.list({ page: 1, pageSize: 10 });
    expect(page1.items).toHaveLength(10);
    expect(page1.total).toBe(25);
    expect(page1.totalPages).toBe(3);
    expect(page1.page).toBe(1);
    const page3 = await api.quote.list({ page: 3, pageSize: 10 });
    expect(page3.items).toHaveLength(5);
    // 越界页：page 归一到末页，返回末页数据而不是空列表。
    const overflow = await api.quote.list({ page: 99, pageSize: 10 });
    expect(overflow.page).toBe(3);
    expect(overflow.items).toHaveLength(5);
    // 非法 page：路由层 zod 拦截（<1 直接报错），service 层防御性归一由溢出页用例覆盖。
    await expect(api.quote.list({ page: 0, pageSize: 10 })).rejects.toThrow(/Too small|page/);
    // 筛选条件与分页叠加时 total 只计命中数。
    const filtered = await api.quote.list({ page: 1, pageSize: 10, search: "分页报价 2" });
    // 命中“分页报价 2”与“分页报价 20~25”，共 7 条。
    expect(filtered.total).toBe(7);
    expect(filtered.items.length).toBe(7);
  });

  it("rejects pageSize above the cap and normalizes non-integer pages", async () => {
    const owner = createUser("user", "pagesize-owner");
    const api = callerFor(owner);
    // 路由层 zod 先拦：pageSize > 50 直接被拒。
    await expect(api.quote.list({ page: 1, pageSize: 51 })).rejects.toThrow(/Too big|1–50/);
    // service 层对非法 page（非安全整数）归一为第 1 页，不抛错。
    const normalized = await listQuotes(owner, { page: Number.NaN, pageSize: 10 });
    expect(normalized.page).toBe(1);
  });
});

describe("quote number generation (SZKT-)", () => {
  it("issues SZKT-YYYYMMDD-#### numbers with an incrementing daily sequence, unique per day", async () => {
    const owner = createUser("user", "quoteno-owner");
    const api = callerFor(owner);
    const today = new Date();
    const y = today.getFullYear();
    const m = String(today.getMonth() + 1).padStart(2, "0");
    const d = String(today.getDate()).padStart(2, "0");
    const prefix = `SZKT-${y}${m}${d}-`;
    const numbers: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const created = await api.quote.create({ title: `编号报价 ${index + 1}`, customerName: "编号客户", config: config({ seats: 10 }) });
      numbers.push(created.quote.quoteNo);
    }
    expect(numbers[0]).toBe(`${prefix}0001`);
    expect(numbers[1]).toBe(`${prefix}0002`);
    expect(numbers[2]).toBe(`${prefix}0003`);
    expect(new Set(numbers).size).toBe(3);
    // 派生（复制）报价同样拿 SZKT- 新号。
    const first = await api.quote.create({ title: "复制源", customerName: "编号客户", config: config({ seats: 5 }) });
    const copy = await api.quote.duplicate({ quoteId: first.quote.id });
    expect(copy.quote.quoteNo).toMatch(/^SZKT-\d{8}-\d{4}$/);
  });
});

describe("quote duplication", () => {
  it("copies configuration and presentation into a new v0 quote", async () => {
    const owner = createUser("user", "duplicate-owner");
    const api = callerFor(owner);
    const created = await api.quote.create({ title: "原始报价", customerName: "复用客户", config: config({ seats: 35, termMonths: 24 }) });
    await api.quote.updatePresentation({ quoteId: created.quote.id, presentation: { contactName: "张工", notes: "复用备注" } });
    const copy = await api.quote.duplicate({ quoteId: created.quote.id });
    expect(copy.quote.id).not.toBe(created.quote.id);
    expect(copy.quote.title).toBe("原始报价（副本）");
    expect(copy.quote.currentRevisionNo).toBe(0);
    expect(copy.revision.inputJson).toMatchObject({ seats: 35, termMonths: 24 });
    const detail = await api.quote.get({ quoteId: copy.quote.id });
    expect(detail.quote.presentationJson).toMatchObject({ contactName: "张工" });
    expect(detail.events.map(event => event.eventType)).toContain("duplicated_from");
  });
});

describe("quote metadata editing", () => {
  it("updates the title and customer without creating a new revision", async () => {
    const owner = createUser("user", "meta-owner");
    const api = callerFor(owner);
    const created = await api.quote.create({ title: "旧标题", customerName: "旧客户", config: config() });
    const updated = await api.quote.updateMeta({
      quoteId: created.quote.id,
      title: "演示制造企业 2026 产品报价",
      customerName: "演示制造企业",
    });
    expect(updated.title).toBe("演示制造企业 2026 产品报价");
    const detail = await api.quote.get({ quoteId: created.quote.id });
    expect(detail.quote.title).toBe("演示制造企业 2026 产品报价");
    expect(detail.quote.customerName).toBe("演示制造企业");
    expect(detail.currentRevision?.revisionNo).toBe(created.revision.revisionNo);
    expect(detail.currentRevision?.totalCents).toBe(created.quote.totalCents);
    expect(detail.events.map(event => event.eventType)).toContain("meta_updated");
  });
});

describe("quote draft memory", () => {
  it("returns the shared team memory filtered by customer", async () => {
    const owner = createUser("user", "memory-owner");
    const other = createUser("user", "memory-other");
    const ownerQuote = await callerFor(owner).quote.create({ title: "演示制造企业项目报价", customerName: "演示制造企业", config: config() });
    const otherQuote = await callerFor(other).quote.create({ title: "其他客户报价", customerName: "其他客户", config: config() });
    db.insert(schema.quoteMemoryNotes).values({ quoteId: ownerQuote.quote.id, kind: "feedback", content: "客户关注交付周期", createdBy: owner.id }).run();
    db.insert(schema.quoteMemoryNotes).values({ quoteId: otherQuote.quote.id, kind: "feedback", content: "其他客户的私密反馈", createdBy: other.id }).run();

    const memory = await gatherDraftMemory({ customerName: "演示制造企业" });
    expect(memory.map(item => item.content)).toEqual(["客户关注交付周期"]);
    const sharedMemory = await gatherDraftMemory({});
    expect(sharedMemory).toHaveLength(2);
  });
});

describe("quote customer options", () => {
  it("lists both grouped and ungrouped customers without duplicates", async () => {
    const owner = createUser("user", "quote-customers");
    const api = callerFor(owner);
    const group = db.insert(schema.customerGroups).values({ name: "分组客户", normalizedName: "分组客户" }).returning().get();
    db.insert(schema.customers).values({ slug: "customer-a", name: "历史客户A", data: {}, customerGroupId: group.id }).run();
    db.insert(schema.customers).values({ slug: "customer-a-duplicate", name: "历史客户A", data: {} }).run();
    db.insert(schema.customers).values({ slug: "customer-b", name: "历史客户B", data: {} }).run();
    const options = await api.quote.customerOptions();
    expect(options.map(item => item.name)).toEqual(["分组客户", "历史客户A", "历史客户B"]);
    expect(options[0].customerGroupId).toBe(group.id);
    expect(options[1].customerGroupId).toBe(group.id);
    expect(options[2].customerGroupId).toBeNull();
  });
});

describe("quote lifecycle persistence", () => {
  it("seeds the default price book once and exposes it", async () => {
    const owner = createUser("user", "quote-owner");
    const api = callerFor(owner);
    const books = await api.quote.catalogs.list();
    expect(books).toHaveLength(1);
    expect(books[0]).toMatchObject({ status: "active", version: 1, currency: "CNY" });
    const again = await api.quote.catalogs.list();
    expect(again).toHaveLength(1);
  });

  it("records a complete, reproducible snapshot for each revision", async () => {
    const owner = createUser("user", "quote-snapshot");
    const api = callerFor(owner);
    const created = await api.quote.create({
      title: "某客户 记忆AI 试点报价",
      customerName: "某客户",
      config: config({ seats: 30, addons: [{ key: "implementation", quantity: 1 }] }),
      changeNote: "首版报价",
    });
    expect(created.quote.quoteNo).toMatch(/^SZKT-\d{8}-0001$/);
    expect(created.revision.revisionNo).toBe(0);
    expect(created.revision.priceBookVersion).toBe(1);
    expect(created.revision.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect((created.revision.inputJson as ProductQuoteConfig).seats).toBe(30);
    expect(created.revision.totalCents).toBe(
      created.revision.breakdownJson.totals.totalCents
    );

    const detail = await api.quote.get({ quoteId: created.quote.id });
    expect(detail.currentRevision?.revisionNo).toBe(0);
    expect(detail.events.map(event => event.eventType)).toEqual(["created"]);
    expect(detail.events[0].metadataJson).toMatchObject({
      priceBookVersion: 1,
      contentHash: created.revision.contentHash,
      totalCents: created.revision.totalCents,
    });
  });

  it("reproduces an old revision after a new price book is activated", async () => {
    const admin = createUser("admin", "quote-admin");
    const owner = createUser("user", "quote-reprice");
    const adminApi = callerFor(admin);
    const ownerApi = callerFor(owner);
    const created = await ownerApi.quote.create({
      title: "复现测试",
      customerName: "客户A",
      config: config(),
    });
    const oldRules = defaultPriceBookRules();
    const expectedOld = computeQuote(config(), oldRules, 1);

    const newRules = defaultPriceBookRules();
    newRules.editions[0].basePrice = 128_000;
    const saved = await adminApi.quote.catalogs.save({ rules: newRules, note: "调价" });
    await adminApi.quote.catalogs.activate({ priceBookId: saved.id });

    const newQuote = await ownerApi.quote.preview({ config: config() });
    expect(newQuote.breakdown.totals.totalCents).toBe(12_800_000);

    const detail = await ownerApi.quote.get({ quoteId: created.quote.id });
    const revision = detail.revisions.find(item => item.revisionNo === 0)!;
    expect(revision.breakdownJson.totals.totalCents).toBe(
      expectedOld.totals.totalCents
    );
    expect(revision.priceBookVersion).toBe(1);

    const revised = await ownerApi.quote.revise({
      quoteId: created.quote.id,
      expectedRevisionNo: 0,
      config: config(),
      changeNote: "按新价目表重算",
    });
    expect(revised.revision.priceBookVersion).toBe(2);
    expect(revised.revision.totalCents).toBe(12_800_000);
  });

  it("keeps the previous revision intact when revising", async () => {
    const owner = createUser("user", "quote-revise");
    const api = callerFor(owner);
    const created = await api.quote.create({
      title: "修订测试",
      customerName: "客户B",
      config: config(),
    });
    const revised = await api.quote.revise({
      quoteId: created.quote.id,
      expectedRevisionNo: 0,
      config: config({ seats: 40, addons: [{ key: "training", quantity: 2 }] }),
      changeNote: "客户追加席位与培训",
    });
    expect(revised.revision.revisionNo).toBe(1);
    const detail = await api.quote.get({ quoteId: created.quote.id });
    const v0 = detail.revisions.find(item => item.revisionNo === 0)!;
    expect(v0.totalCents).toBe(created.revision.totalCents);
    expect(v0.breakdownJson).toEqual(created.revision.breakdownJson);
    expect(detail.events.map(event => event.eventType)).toEqual([
      "revised",
      "created",
    ]);
    expect(detail.events[0].metadataJson).toMatchObject({
      fromRevision: 0,
      toRevision: 1,
      changeNote: "客户追加席位与培训",
    });
  });

  it("blocks non-owners from editing and records ownership in errors", async () => {
    const owner = createUser("user", "quote-owner-2");
    const stranger = createUser("user", "quote-stranger");
    const created = await callerFor(owner).quote.create({
      title: "权限测试",
      customerName: "客户C",
      config: config(),
    });
    await expect(
      callerFor(stranger).quote.revise({
        expectedRevisionNo: 0,
        quoteId: created.quote.id,
        config: config({ seats: 21 }),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // 未挂项目的报价视同 internal：可以读，但改价仍只属于负责人。
    const strangerDetail = await callerFor(stranger).quote.get({ quoteId: created.quote.id });
    expect(strangerDetail.quote.title).toBe("权限测试");
  });

  it("requires pending approval before a discounted quote can be sent, and an admin approves it", async () => {
    const owner = createUser("user", "quote-discount");
    const admin = createUser("admin", "quote-discount-admin");
    const api = callerFor(owner);
    const created = await api.quote.create({ title: "报价", customerName: "客户", config: config({ manualDiscountPercent: 15 }) });
    await expect(
      api.quote.changeStatus({ quoteId: created.quote.id, expectedRevisionNo: 0, status: "sent", note: "邮件发送" })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await api.quote.changeStatus({ quoteId: created.quote.id, expectedRevisionNo: 0, status: "pending_approval", note: "邮件发送" });
    await expect(
      callerFor(owner).quote.changeStatus({ quoteId: created.quote.id, expectedRevisionNo: 0, status: "sent" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await callerFor(admin).quote.changeStatus({ quoteId: created.quote.id, expectedRevisionNo: 0, status: "approved" });
    expect((await api.quote.get({ quoteId: created.quote.id })).quote.status).toBe("approved");
    await api.quote.changeStatus({ quoteId: created.quote.id, expectedRevisionNo: 0, status: "sent" });
    const detail = await api.quote.get({ quoteId: created.quote.id });
    expect(detail.quote.status).toBe("sent");
  });

  it("returns a revised sent quote to draft and allows marking it sent again", async () => {
    const owner = createUser("user", "quote-reapproval");
    const api = callerFor(owner);
    const created = await api.quote.create({ title: "修订", customerName: "客户", config: config() });
    await api.quote.changeStatus({ quoteId: created.quote.id, expectedRevisionNo: 0, status: "sent" });
    const revised = await api.quote.revise({ quoteId: created.quote.id, expectedRevisionNo: 0, config: config({ manualDiscountPercent: 5 }) });
    expect(revised.quote.status).toBe("draft");
    await expect(api.quote.changeStatus({ quoteId: created.quote.id, expectedRevisionNo: 1, status: "sent" })).resolves.toMatchObject({ status: "sent" });
  });

  it("creates and revises a project quote with labor, expenses and margin snapshot", async () => {
    const owner = createUser("user", "quote-project");
    const api = callerFor(owner);
    const projectConfig = {
      mode: "project" as const,
      phases: [
        { key: "discovery", name: "调研设计", lines: [
          { roleKey: "fde_engineer", days: 5 },
          { roleKey: "solution_architect", days: 3 },
        ] },
      ],
      expenses: [{ key: "travel", quantity: 5 }],
      taxMode: "inclusive" as const,
      manualDiscountPercent: 0,
    };
    const created = await api.quote.create({
      title: "项目人力报价",
      customerName: "项目客户",
      config: projectConfig,
    });
    expect(created.revision.inputJson.mode).toBe("project");
    expect(created.revision.breakdownJson.projectSummary?.laborCents).toBe(500_000 * 5 + 650_000 * 3);
    const revised = await api.quote.revise({
      quoteId: created.quote.id,
      expectedRevisionNo: 0,
      config: {
        ...projectConfig,
        phases: [{ key: "delivery", name: "开发交付", lines: [{ roleKey: "developer", days: 10 }] }],
      },
      changeNote: "调整阶段与人力",
    });
    expect(revised.quote.status).toBe("draft");
    const detail = await api.quote.get({ quoteId: created.quote.id });
    expect(detail.revisions.find(item => item.revisionNo === 0)?.breakdownJson.totals.totalCents)
      .toBe(created.revision.totalCents);
    expect(detail.events[0].eventType).toBe("revised");
  });

  it("rejects status transitions that skip the approval process", async () => {
    const admin = createUser("admin", "quote-flex-admin");
    const owner = createUser("user", "quote-flex");
    const api = callerFor(owner);
    const created = await api.quote.create({
      title: "状态机",
      customerName: "客户E",
      config: config(),
    });
    await api.quote.changeStatus({ quoteId: created.quote.id, expectedRevisionNo: 0, status: "sent" });
    await callerFor(admin).quote.changeStatus({
      expectedRevisionNo: 0,
      quoteId: created.quote.id,
      status: "accepted",
    });
    await expect(
      api.quote.changeStatus({ quoteId: created.quote.id, expectedRevisionNo: 0, status: "draft" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("records export for the selected earlier revision and restricts export to its owner", async () => {
    const owner = createUser("user", "quote-export-version");
    const api = callerFor(owner);
    const created = await api.quote.create({ title: "历史导出", customerName: "客户G", config: config() });
    const revised = await api.quote.revise({ quoteId: created.quote.id, expectedRevisionNo: 0, config: config({ seats: 30 }) });
    await api.quote.recordExport({ quoteId: created.quote.id, revisionNo: 0 });
    const detail = await api.quote.get({ quoteId: created.quote.id });
    expect(detail.events[0].eventType).toBe("exported");
    expect(detail.events[0].revisionNo).toBe(0);
    expect(detail.events[0].summary).toContain("v0");
    await expect(callerFor(createUser("user", "quote-export-stranger")).quote.recordExport({ quoteId: created.quote.id }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(revised.quote.status).toBe("draft");
  });

  it("rejects an explicit draft price book so callers cannot price against unpublished rules", async () => {
    const admin = createUser("admin", "quote-draft-admin");
    const owner = createUser("user", "quote-draft-user");
    const adminApi = callerFor(admin);
    const saved = await adminApi.quote.catalogs.save({ rules: defaultPriceBookRules(), note: "草稿" });
    expect(saved.status).toBe("draft");
    await expect(callerFor(owner).quote.preview({ config: config(), priceBookId: saved.id }))
      .rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });

  it("logs export actions as process history", async () => {
    const owner = createUser("user", "quote-export");
    const api = callerFor(owner);
    const created = await api.quote.create({
      title: "导出留痕",
      customerName: "客户F",
      config: config(),
    });
    await api.quote.recordExport({ quoteId: created.quote.id, note: "发送前 PDF" });
    const detail = await api.quote.get({ quoteId: created.quote.id });
    expect(detail.events[0].eventType).toBe("exported");
    expect(detail.events[0].summary).toContain("导出报价单 v0");
  });
});

describe("quote read scope and approval grants", () => {
  it("lets signed-in users read project-less quotes but scopes reads once a restricted project is attached", async () => {
    const owner = createUser("user", "scope-owner");
    const member = createUser("user", "scope-member");
    const stranger = createUser("user", "scope-stranger");
    const created = await callerFor(owner).quote.create({ title: "范围测试", customerName: "范围客户", config: config() });

    // 未挂项目：视同 internal，普通用户可读；写操作仍受拒。
    expect((await callerFor(stranger).quote.list({ pageSize: 10 })).items.map(item => item.id)).toContain(created.quote.id);
    const strangerDetail = await callerFor(stranger).quote.get({ quoteId: created.quote.id });
    expect(strangerDetail.quote.title).toBe("范围测试");
    await expect(callerFor(stranger).quote.revise({ quoteId: created.quote.id, expectedRevisionNo: 0, config: config({ seats: 21 }) }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });

    const group = db.insert(schema.customerGroups).values({ name: "范围客户组", normalizedName: "范围客户组" }).returning().get();
    const project = db.insert(schema.projects).values({
      code: "P-SCOPE", customerGroupId: group.id, name: "范围项目", accessLevel: "restricted", ownerUserId: owner.id,
    }).returning().get();
    db.insert(schema.projectMembers).values({ projectId: project.id, userId: member.id, role: "fde", createdBy: owner.id }).run();
    db.update(schema.quotes).set({ projectId: project.id }).where(eq(schema.quotes.id, created.quote.id)).run();

    // 挂到 restricted 项目后：非成员重新不可读，项目成员可读但不可改。
    expect((await callerFor(stranger).quote.list({ pageSize: 10 })).items.map(item => item.id)).not.toContain(created.quote.id);
    await expect(callerFor(stranger).quote.get({ quoteId: created.quote.id }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await callerFor(member).quote.list({ pageSize: 10 })).items.map(item => item.id)).toContain(created.quote.id);
    const detail = await callerFor(member).quote.get({ quoteId: created.quote.id });
    expect(detail.revisions).toHaveLength(1);
    await expect(callerFor(member).quote.revise({ quoteId: created.quote.id, expectedRevisionNo: 0, config: config({ seats: 21 }) }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("assigns quotes at the exact amount threshold and separates review, return and send", async () => {
    const owner = createUser("user", "grant-owner");
    const approver = createUser("user", "grant-approver");
    const admin = createUser("admin", "grant-admin");
    const sales = callerFor(owner).quote;
    const review = callerFor(approver).quote;
    const settings = callerFor(admin).quote;
    const created = await sales.create({ title: "金额审批", customerName: "审批客户", config: config() });
    const target = { quoteId: created.quote.id, expectedRevisionNo: 0 };
    const rule = { amountCents: created.quote.totalCents, approverId: approver.id, version: 0 };
    await expect(sales.updateApprovalSettings(rule)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(settings.updateApprovalSettings(rule)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    db.insert(schema.userPermissions).values({ userId: approver.id, permission: "quote:approve", grantedBy: admin.id }).run();
    await settings.updateApprovalSettings(rule);
    await expect(settings.updateApprovalSettings(rule)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await sales.get({ quoteId: created.quote.id })).currentRevision?.approvalGate.reasons).toContain("amount");
    await expect(sales.recordExport({ quoteId: created.quote.id })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(sales.changeStatus({ ...target, status: "sent" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });

    await sales.changeStatus({ ...target, status: "pending_approval" });
    expect((await sales.get({ quoteId: created.quote.id })).approvalAssigneeName).toBe(approver.username);
    await settings.updateApprovalSettings({ ...rule, amountCents: null, version: 1 });
    await expect(sales.recordExport({ quoteId: created.quote.id })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await settings.updateApprovalSettings({ ...rule, version: 2 });
    expect((await review.list({ myApproval: true })).items.map(row => row.id)).toEqual([created.quote.id]);
    expect((await settings.list({ myApproval: true })).items).toHaveLength(0);
    await expect(settings.changeStatus({ ...target, status: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(sales.changeStatus({ ...target, status: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(review.changeStatus({ ...target, status: "draft", returnApproval: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await review.changeStatus({ ...target, status: "draft", returnApproval: true, note: "补交付范围" });
    expect((await review.list({ myApproval: true })).items).toHaveLength(0);
    await sales.changeStatus({ ...target, status: "pending_approval" });
    await review.changeStatus({ ...target, status: "approved", note: "已核对" });
    expect((await sales.get({ quoteId: created.quote.id })).quote.status).toBe("approved");
    await expect(review.changeStatus({ ...target, status: "sent" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await sales.changeStatus({ ...target, status: "sent" });

    const second = await sales.create({ title: "撤销后审批", customerName: "审批客户", config: config() });
    const secondTarget = { quoteId: second.quote.id, expectedRevisionNo: 0 };
    await sales.changeStatus({ ...secondTarget, status: "pending_approval" });
    db.delete(schema.userPermissions).where(eq(schema.userPermissions.userId, approver.id)).run();
    await expect(review.changeStatus({ ...secondTarget, status: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await settings.list({ myApproval: true })).items.map(row => row.id)).toEqual([second.quote.id]);
    await settings.changeStatus({ ...secondTarget, status: "approved" });
  });
});

describe("quote list summary（首页统计条）", () => {
  it("按整库聚合计数与金额/毛利，且不受列表筛选影响", async () => {
    const owner = createUser("user", "summary-owner");
    createUser("admin", "summary-approver");
    const api = callerFor(owner);
    const rules = defaultPriceBookRules();
    const projectConfig: QuoteConfig = {
      mode: "project",
      phases: [{ key: "phase-1", name: "交付阶段", lines: [{ roleKey: rules.laborRoles[0].key, days: 10 }] }],
      expenses: [],
      taxMode: "inclusive",
      manualDiscountPercent: 0,
    };
    const product = await api.quote.create({ title: "统计产品报价", customerName: "统计客户", config: config({ seats: 10 }) });
    const project = await api.quote.create({ title: "统计项目报价", customerName: "统计客户", config: projectConfig });
    const detail = await api.quote.get({ quoteId: project.quote.id });
    const projectMargin = detail.currentRevision?.breakdownJson.projectSummary?.marginPercent ?? null;

    const filtered = await api.quote.list({ page: 1, pageSize: 10, search: "统计产品报价" });
    expect(filtered.items).toHaveLength(1);
    // 统计条是整库口径：搜索只影响列表，不改变统计数字。
    expect(filtered.summary.totalCount).toBe(2);
    expect(filtered.summary.draftCount).toBe(2);
    expect(filtered.summary.pendingApprovalCount).toBe(0);
    expect(filtered.summary.redlineCount).toBe(0);
    expect(filtered.summary.totalAmountCents).toBe(product.quote.totalCents + project.quote.totalCents);
    // 没有成本口径的报价（产品报价无 projectSummary）不参与平均，占比计算不伪造。
    expect(filtered.summary.averageMarginPercent).toBeCloseTo(projectMargin ?? 0, 6);

    // 走真实状态流转后，待审批计数跟随变化。
    await api.quote.changeStatus({ quoteId: project.quote.id, expectedRevisionNo: project.quote.currentRevisionNo, status: "pending_approval" });
    const after = await api.quote.list({ page: 1, pageSize: 10 });
    expect(after.summary.pendingApprovalCount).toBe(1);
    expect(after.summary.draftCount).toBe(1);
    expect(after.summary.totalCount).toBe(2);

    // 回收站口径：软删除的报价不计入统计条，与列表默认口径保持一致（避免「统计有数、列表为空」）。
    await api.quote.delete({ quoteId: product.quote.id });
    const afterDelete = await api.quote.list({ page: 1, pageSize: 10 });
    expect(afterDelete.summary.totalCount).toBe(1);
    expect(afterDelete.summary.totalAmountCents).toBe(project.quote.totalCents);
    expect(afterDelete.summary.averageMarginPercent).toBeCloseTo(projectMargin ?? 0, 6);
  });
});
