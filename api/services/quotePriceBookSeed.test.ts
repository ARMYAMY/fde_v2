import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";
import { PriceBookRulesSchema, PRICE_BOOK_CATALOG_SEEDS, PRICE_BOOK_LABOR_SEEDS, defaultPriceBookRules } from "@contracts/quote";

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

import { getDb, getSqliteClient } from "../queries/connection";
import { ensureDefaultPriceBook, hashPriceBookRules } from "./quoteService";

const db = getDb();
const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) {
    sqlite.exec(statement);
  }
}, 30_000);

let actorId = 0;

beforeEach(() => {
  sqlite.exec("SAVEPOINT price_book_seed");
  // quote_price_books.created_by 有外键，先建一个管理员账号。
  actorId = db
    .insert(schema.users)
    .values({ username: `seed-admin-${Date.now()}`, passwordHash: "fixture-no-login", displayName: "种子管理员", role: "admin", status: "approved" })
    .returning()
    .get().id;
});
afterEach(() => {
  vi.restoreAllMocks();
  sqlite.exec("ROLLBACK TO price_book_seed; RELEASE price_book_seed");
});
afterAll(() => sqlite.close());

function priceBooks() {
  return db.select().from(schema.quotePriceBooks).all();
}

describe("四大类价目表幂等种子升级", () => {
  it("空库首次访问即建立含四大类种子的版本", async () => {
    const book = await ensureDefaultPriceBook(actorId);
    const rules = PriceBookRulesSchema.parse(book.rulesJson);
    expect(book.status).toBe("active");
    expect(book.createdBy).toBe(actorId);
    for (const seed of PRICE_BOOK_LABOR_SEEDS) {
      expect(rules.laborRoles.some(role => role.key === seed.key)).toBe(true);
    }
    expect(rules.catalogItems.map(item => item.key)).toEqual(PRICE_BOOK_CATALOG_SEEDS.map(item => item.key));
    expect(book.contentHash).toBe(hashPriceBookRules(rules));
  });

  it("老版本缺 catalogItems 时只追加缺失种子并生成新版本，保留管理员已维护的数值", async () => {
    const legacyRules = defaultPriceBookRules();
    const legacy = PriceBookRulesSchema.parse({
      ...legacyRules,
      laborRoles: [{ key: "project_manager", name: "项目经理", dailyRate: 5_100, costDailyRate: 2_700 }],
      catalogItems: [],
    });
    const inserted = db
      .insert(schema.quotePriceBooks)
      .values({
        name: "FDE 标准价目表",
        version: 7,
        status: "active",
        currency: "CNY",
        rulesJson: legacy,
        contentHash: hashPriceBookRules(legacy),
        note: "升级前的历史版本",
        createdBy: actorId,
        activatedAt: new Date(),
      })
      .returning()
      .get();

    const upgraded = await ensureDefaultPriceBook(actorId);
    expect(upgraded.id).not.toBe(inserted.id);
    expect(upgraded.version).toBe(8);
    expect(upgraded.status).toBe("active");
    const rules = PriceBookRulesSchema.parse(upgraded.rulesJson);
    expect(rules.laborRoles.find(role => role.key === "project_manager")).toMatchObject({ dailyRate: 5_100, costDailyRate: 2_700 });
    expect(rules.laborRoles.map(role => role.key)).toContain("fde_junior");
    expect(rules.catalogItems).toHaveLength(PRICE_BOOK_CATALOG_SEEDS.length);

    const rows = priceBooks();
    expect(rows.find(row => row.id === inserted.id)!.status).toBe("retired");
    expect(rows.filter(row => row.status === "active")).toHaveLength(1);
    const audit = sqlite
      .prepare("SELECT action, after_json AS afterJson FROM audit_logs WHERE entity_id = ? AND action = 'quote_price_book.catalog_seeded'")
      .get(upgraded.id) as { action: string; afterJson: string } | undefined;
    expect(audit?.action).toBe("quote_price_book.catalog_seeded");
    expect(audit!.afterJson).toContain("fde_junior");
  });

  it("已经含全部种子时不再生成新版本（重复调用幂等）", async () => {
    const first = await ensureDefaultPriceBook(actorId);
    const countAfterFirst = priceBooks().length;
    const second = await ensureDefaultPriceBook(actorId);
    const third = await ensureDefaultPriceBook(actorId);
    expect(second.id).toBe(first.id);
    expect(third.id).toBe(first.id);
    expect(priceBooks()).toHaveLength(countAfterFirst);
  });

  it("管理员自定义过条目时补齐缺失种子但不改动其自定义数值", async () => {
    const rules = PriceBookRulesSchema.parse({
      ...defaultPriceBookRules(),
      catalogItems: [{ key: "appliance-light-inference", name: "轻量推理一体机（自定义）", category: "hardware", unit: "per_unit", listPrice: 72_000, costPrice: 64_000, taxCategory: "hardware_13" }],
    });
    db.insert(schema.quotePriceBooks)
      .values({ name: "FDE 标准价目表", version: 11, status: "active", currency: "CNY", rulesJson: rules, contentHash: hashPriceBookRules(rules), createdBy: actorId, activatedAt: new Date() })
      .run();
    const upgraded = await ensureDefaultPriceBook(actorId);
    const merged = PriceBookRulesSchema.parse(upgraded.rulesJson);
    expect(merged.catalogItems.find(item => item.key === "appliance-light-inference")).toMatchObject({ listPrice: 72_000, costPrice: 64_000, name: "轻量推理一体机（自定义）" });
    expect(merged.catalogItems).toHaveLength(PRICE_BOOK_CATALOG_SEEDS.length);
  });
});
