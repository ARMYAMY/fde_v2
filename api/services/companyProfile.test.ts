/** 系统级公司配置单一事实来源：默认值回落 / 合并写入 / 与合同任务同 key 兼容。 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";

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

import { getCompanyProfile, writeCompanyProfilePatch, DEFAULT_COMPANY_PROFILE } from "./companyProfile";
import { getDb, getSqliteClient } from "../queries/connection";
import { eq } from "drizzle-orm";

const db = getDb();
const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) {
    sqlite.exec(statement);
  }
}, 30_000);
beforeEach(() => sqlite.exec("SAVEPOINT company_profile"));
afterEach(() => {
  vi.restoreAllMocks();
  sqlite.exec("ROLLBACK TO company_profile; RELEASE company_profile");
});
afterAll(() => sqlite.close());

describe("company profile single source of truth", () => {
  it("falls back to historical hardcoded defaults when nothing is configured", () => {
    const profile = getCompanyProfile();
    expect(profile).toEqual(DEFAULT_COMPANY_PROFILE);
    expect(profile.fullName).toBe("北京神州鲲泰信息技术有限公司 · FDE 技术交付中心");
    expect(profile.website).toBe("fde.shenzhoukuntai.com");
  });

  it("reads the same company.profile JSON written by the contract task (compatible keys)", () => {
    db.insert(schema.quoteSettings)
      .values({ key: "company.profile", value: JSON.stringify({ name: "新公司全称", contactPhone: "138 0000 0000", contactEmail: "fde@example.com" }) })
      .run();
    const profile = getCompanyProfile();
    expect(profile.fullName).toBe("新公司全称");
    expect(profile.defaultOwnerPhone).toBe("138 0000 0000");
    expect(profile.defaultOwnerEmail).toBe("fde@example.com");
    expect(profile.website).toBe(DEFAULT_COMPANY_PROFILE.website); // 未配置回落
  });

  it("merge-writes patch fields without dropping fields owned by the contract writer", () => {
    db.insert(schema.quoteSettings)
      .values({ key: "company.profile", value: JSON.stringify({ name: "旧全称", contactPhone: "111" }) })
      .run();
    const result = writeCompanyProfilePatch({ fullName: "新全称", website: "fde.example.com" });
    expect(result.fullName).toBe("新全称");
    expect(result.website).toBe("fde.example.com");
    expect(result.defaultOwnerPhone).toBe("111"); // 合同任务写的字段未丢
    const raw = db.select().from(schema.quoteSettings).where(eq(schema.quoteSettings.key, "company.profile")).get();
    expect(JSON.parse(raw!.value)).toMatchObject({ name: "新全称", contactPhone: "111", website: "fde.example.com" });
  });

  it("clears a field back to the default when passed an empty string", () => {
    writeCompanyProfilePatch({ fullName: "临时全称" });
    const cleared = writeCompanyProfilePatch({ website: "" });
    expect(cleared.fullName).toBe("临时全称");
    expect(cleared.website).toBe(DEFAULT_COMPANY_PROFILE.website);
  });

  it("ignores malformed stored JSON and falls back to defaults", () => {
    db.insert(schema.quoteSettings).values({ key: "company.profile", value: "not-json{{{" }).run();
    expect(getCompanyProfile()).toEqual(DEFAULT_COMPANY_PROFILE);
  });
});
