import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "@db/schema";
import { migrateQuoteRetro, QUOTE_RETRO_MIGRATION } from "@db/quote-retro-schema";
import { migrateQuoteMemory } from "@db/quote-memory-schema";
import { builderItemsToProjectConfig, DEFAULT_TAX_CONFIG, type BuilderItem } from "@contracts/builder";
import { QuoteConfigSchema } from "@contracts/quote";
import type { BuilderEstimateResult } from "@contracts/quoteBuilderEstimate";

vi.mock("../lib/llm", () => ({ chatJson: vi.fn() }));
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

import { getSqliteClient } from "../queries/connection";
import { chatJson } from "../lib/llm";
import { estimateBuilderWithAi } from "./quoteBuilderEstimateService";
import { addQuoteMemoryNote } from "./quoteMemoryService";
import { createQuote, ensureDefaultPriceBook, reviseQuote } from "./quoteService";
import {
  addRetroSample, applyCalibration, confirmRetroSample, getBuilderCalibration, getCalibratedBoost,
  listCalibrationProfiles, listRetroSamples, removeRetroSample, type RetroSampleRow,
} from "./quoteRetroService";

const sqlite = getSqliteClient();
const actor = { id: 1, username: "retro-admin", displayName: "复盘管理员", role: "admin" };
const requirement = "构建企业知识库，支持权限检索。";
let priceBookId: number;
const proposal = (days = 20) => ({
  title: "知识库交付", summary: "知识库交付工作量", assumptions: ["单环境交付"], questions: [],
  items: [{ kind: "custom", name: "知识库开发", note: "交付权限检索", roleId: "developer", days,
    headcount: 0, months: 0, hardwareAmount: null, evidence: ["构建企业知识库"] }],
});

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  migrateQuoteRetro(sqlite);
  migrateQuoteMemory(sqlite);
  sqlite.exec("INSERT INTO users (id, username, password_hash, role, status) VALUES (1, 'retro-admin', 'fixture', 'admin', 'approved'), (2, 'retro-member', 'fixture', 'member', 'approved');");
  priceBookId = (await ensureDefaultPriceBook(1)).id;
}, 30_000);

beforeEach(() => {
  sqlite.exec("SAVEPOINT learning_test");
  vi.stubEnv("LLM_MOCK", "0");
  vi.mocked(chatJson).mockReset().mockImplementation(async (_messages, proposalSchema) => proposalSchema.parse(proposal()));
});
afterEach(() => {
  sqlite.exec("ROLLBACK TO learning_test; RELEASE learning_test");
  vi.unstubAllEnvs();
});
afterAll(() => sqlite.close());

async function estimate(days = 20) {
  vi.mocked(chatJson).mockImplementationOnce(async (_messages, proposalSchema) => proposalSchema.parse(proposal(days)));
  return estimateBuilderWithAi({ requirement, priceBookId }, { userId: 1 });
}
async function saveEstimate(result: BuilderEstimateResult, items = result.items) {
  const config = QuoteConfigSchema.parse({ ...builderItemsToProjectConfig(items, 100, DEFAULT_TAX_CONFIG), estimateId: result.estimateId });
  const created = await createQuote(actor, { title: "知识库交付", customerName: "复盘客户", config, priceBookId });
  return { quoteId: created.quote.id, revisionNo: created.revision.revisionNo, config };
}
async function confirmedSample(actualDays = 30, days = 20) {
  const result = await estimate(days);
  const saved = await saveEstimate(result);
  const sample = await addRetroSample(1, { quoteId: saved.quoteId, revisionNo: saved.revisionNo, actualDays, confirmed: true });
  return { result, saved, sample };
}

describe("confirmed retrospective learning", () => {
  it("runs estimate → quote revision → confirmed actuals → published calibration → calibrated estimate without regression", async () => {
    const samples: Array<Awaited<ReturnType<typeof confirmedSample>>> = [];
    for (let index = 0; index < 3; index += 1) samples.push(await confirmedSample());
    const memory = addQuoteMemoryNote(1, { quoteId: samples[0].saved.quoteId, revisionNo: 0, kind: "feedback", content: "知识库项目经常遗漏权限联调，请核对验收边界。" });
    const pendingPublication = await getBuilderCalibration(samples[0].result.items);
    expect(pendingPublication).toMatchObject({ status: "not_calibrated", independentQuotes: 3, boost: 1 });
    const first = await applyCalibration(1);
    expect(first.profiles[0]).toMatchObject({ profileKey: "builder-ai-v2:custom", boost: 1.5, samples: 3, ready: true });
    const next = await estimate();
    expect(next.items[0].days).toBe(30);
    expect(next.calibration).toMatchObject({ status: "applied", uncalibratedDays: 20, adjustedDays: 30, boost: 1.5, version: first.profiles[0].version });
    expect(next.memoryReferences.some(reference => reference.id === memory.id && reference.quoteId === samples[0].saved.quoteId)).toBe(true);
    const saved = await saveEstimate(next);
    await addRetroSample(1, { quoteId: saved.quoteId, revisionNo: 0, actualDays: 30, confirmed: true });
    const recorded = (await listRetroSamples()).find(row => row.quoteId === saved.quoteId);
    expect(recorded).toMatchObject({ baselineSource: "builder_snapshot", quotedDays: 30, uncalibratedDays: 20, appliedBoost: 1.5, calibrationVersion: first.profiles[0].version, confirmed: true, eligible: true, estimateId: next.estimateId });
    const again = await applyCalibration(1);
    expect(again.profiles[0]).toMatchObject({ boost: 1.5, samples: 4, ready: true });
    expect((await applyCalibration(1)).profiles[0].version).toBe(again.profiles[0].version);
    expect((await estimate()).items[0].days).toBe(30);
  });

  it("requires confirmation and three independent deliveries; invalidates publication when samples change", async () => {
    const first = await confirmedSample();
    const second = await confirmedSample();
    const raw = await estimate();
    const saved = await saveEstimate(raw);
    const pending = await addRetroSample(1, { quoteId: saved.quoteId, revisionNo: 0, actualDays: 30 });
    expect((await applyCalibration(1)).profiles[0]).toMatchObject({ ready: false, samples: 2, boost: 1 });
    expect(await getBuilderCalibration(raw.items)).toMatchObject({ status: "insufficient_samples", independentQuotes: 2, boost: 1 });
    await confirmRetroSample(1, pending.id);
    await confirmRetroSample(1, pending.id);
    const published = await applyCalibration(1);
    expect(published.profiles[0]).toMatchObject({ ready: true, samples: 3, boost: 1.5 });
    await removeRetroSample(1, second.sample.id);
    expect(await getBuilderCalibration(raw.items)).toMatchObject({ status: "insufficient_samples", independentQuotes: 2, boost: 1 });
    expect((await applyCalibration(1)).profiles[0].version).not.toBe(published.profiles[0].version);
    expect((await listRetroSamples()).find(row => row.id === first.sample.id)?.eligible).toBe(true);
  });

  it("makes identical retries idempotent and rejects different actuals or another revision for the same delivery", async () => {
    const result = await estimate();
    const saved = await saveEstimate(result);
    const input = { quoteId: saved.quoteId, revisionNo: 0, actualDays: 30 };
    const first = await addRetroSample(1, input);
    expect(await addRetroSample(1, input)).toEqual({ id: first.id, duplicate: true });
    expect(await addRetroSample(1, { ...input, confirmed: true })).toEqual({ id: first.id, duplicate: true });
    await expect(addRetroSample(1, { ...input, actualDays: 40 })).rejects.toMatchObject({ code: "CONFLICT" });
    await reviseQuote(actor, { quoteId: saved.quoteId, expectedRevisionNo: 0, config: saved.config });
    await expect(addRetroSample(1, { ...input, revisionNo: 1 })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await listRetroSamples()).toHaveLength(1);
  });

  it("does not count multiple quotations for one linked project as independent evidence", async () => {
    const samples: Array<{ saved: { quoteId: number; revisionNo: number } }> = [];
    for (let index = 0; index < 3; index += 1) samples.push(await confirmedSample());
    const ids = samples.map(sample => sample.saved.quoteId);
    sqlite.prepare(`UPDATE quotes SET project_id = 123 WHERE id IN (${ids.map(() => "?").join(",")})`).run(...ids);
    const calibrated = await applyCalibration(1);
    expect(calibrated.profiles[0]).toMatchObject({ samples: 1, ready: false, boost: 1 });
  });

  it("does not let one extreme valid input dominate two independent normal deliveries", async () => {
    await confirmedSample(24, 20);
    await confirmedSample(24, 20);
    await confirmedSample(10000, 0.5);
    const calibrated = await applyCalibration(1);
    expect(calibrated.profiles[0]).toMatchObject({ ready: true, boost: 1.2, samples: 3, outlierSamples: 1 });
    expect((await estimate()).items[0].days).toBe(24);
  });

  it("requires an explicit manual baseline after human workload edits", async () => {
    const result = await estimate();
    const edited = result.items.map(item => ({ ...item, days: 24 }));
    const saved = await saveEstimate(result, edited);
    const input = { quoteId: saved.quoteId, revisionNo: 0, actualDays: 30, confirmed: true };
    await expect(addRetroSample(1, input)).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("手动基准") });
    await expect(addRetroSample(1, { ...input, manualBaseline: { uncalibratedDays: 20, appliedBoost: 1.5, reason: "人工核对" } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const sample = await addRetroSample(1, { ...input, manualBaseline: { uncalibratedDays: 16, appliedBoost: 1.5, reason: "按当时评审记录恢复未校准工作量，修改后的交付范围已核对" } });
    expect((await listRetroSamples()).find(row => row.id === sample.id)).toMatchObject({ baselineSource: "manual", uncalibratedDays: 16, appliedBoost: 1.5, estimateId: null, confirmed: true, eligible: true });
  });

  it("uses compatible source/service cohorts only and never changes staffing months", async () => {
    const first = await confirmedSample(); await confirmedSample(); await confirmedSample();
    await applyCalibration(1);
    const training = first.result.items.map(item => ({ ...item, kind: "training" as const }));
    expect(await getBuilderCalibration(training)).toMatchObject({ status: "insufficient_samples", profileKey: "builder-ai-v2:training", independentQuotes: 0, boost: 1 });
    const staffing: BuilderItem[] = first.result.items.map(item => ({ ...item, kind: "outsourcing", days: 0, headcount: 2, months: 3 }));
    expect(await getBuilderCalibration(staffing)).toMatchObject({ status: "not_applicable", profileKey: null, boost: 1 });
    expect(await getCalibratedBoost()).toBe(1); // Builder coefficients must not leak into the legacy estimator.
    expect((await listCalibrationProfiles())[0]).toMatchObject({ ready: true, boost: 1.5 });
  });

  it("enforces admin rights inside the service as well as at the router", async () => {
    const { saved, sample } = await confirmedSample();
    await expect(addRetroSample(2, { quoteId: saved.quoteId, revisionNo: 0, actualDays: 30 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(confirmRetroSample(2, sample.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(removeRetroSample(2, sample.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(applyCalibration(2)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(removeRetroSample(1, 99999)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("keeps old samples explicitly unverified and never infers their baseline or reuses the old boost", async () => {
    sqlite.prepare("INSERT INTO quote_retro_samples(project,quoted_days,actual_days,created_by) VALUES('历史手动项目',30,30,1)").run();
    sqlite.prepare("INSERT INTO quote_settings(key,value) VALUES('estimate.calibratedBoost','2')").run();
    migrateQuoteRetro(sqlite); migrateQuoteRetro(sqlite);
    const sample = (await listRetroSamples())[0];
    expect(sample).toMatchObject({ baselineSource: "legacy_unknown", quotedDays: 30, uncalibratedDays: null, appliedBoost: null, confirmed: false, eligible: false });
    expect(sample.eligibilityReason).toContain("未知");
    await expect(confirmRetroSample(1, sample.id)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await getCalibratedBoost()).toBe(1);
    expect((await applyCalibration(1)).samples).toBe(0);
    expect(sqlite.prepare("SELECT 1 FROM schema_migrations WHERE id=?").get(QUOTE_RETRO_MIGRATION)).toBeTruthy();
  });

  it("bounds list pages and supports an id cursor", async () => {
    const insert = sqlite.prepare("INSERT INTO quote_retro_samples(project,quoted_days,actual_days,created_by) VALUES(?,20,20,1)");
    for (let index = 0; index < 210; index += 1) insert.run(`历史项目${index}`);
    expect(await listRetroSamples()).toHaveLength(100);
    const page = await listRetroSamples({ limit: 500 });
    expect(page).toHaveLength(200);
    const next = await listRetroSamples({ beforeId: page.at(-1)!.id });
    expect(next).toHaveLength(10);
    expect(next.every(row => row.id < page.at(-1)!.id)).toBe(true);
  });
});

describe("schema drift self-healing (2026-11-16 production incident)", () => {
  it("rebuilds dropped learning tables/columns after the db file is rolled back, instead of failing with 'no such column'", async () => {
    // 先正常调用一次，让 ensureRetroSchema 的缓存生效（模拟 02:30 服务启动时库结构完好）
    await getBuilderCalibration([]);
    // 模拟 02:51 生产库被旧结构备份覆盖：删表+删列，回到 7 列旧结构
    sqlite.exec("DROP INDEX IF EXISTS idx_quote_retro_learning");
    sqlite.exec("DROP INDEX IF EXISTS idx_quote_retro_independent_quote");
    sqlite.exec("DROP INDEX IF EXISTS idx_quote_retro_created");
    sqlite.exec("DROP TABLE quote_calibration_profiles");
    sqlite.exec("DROP TABLE quote_builder_estimates");
    sqlite.exec("ALTER TABLE quote_retro_samples RENAME TO quote_retro_samples_rolled_back");
    sqlite.exec("CREATE TABLE quote_retro_samples (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, quoted_days REAL NOT NULL, actual_days REAL NOT NULL, note TEXT, created_by INTEGER NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch()))");
    sqlite.exec("DROP TABLE quote_retro_samples_rolled_back");
    // 回滚后再次调用（此时布尔缓存为 true）：必须自愈，而不是 no such column: s.profile_key
    const estimated = await estimate(10);
    const scope = await getBuilderCalibration(estimated.items);
    expect(scope).toMatchObject({ status: "insufficient_samples", boost: 1 });
    // 结构已补齐
    const columns = (sqlite.prepare("PRAGMA table_info(quote_retro_samples)").all() as Array<{ name: string }>).map(c => c.name);
    expect(columns).toEqual(expect.arrayContaining(["profile_key", "quote_id", "snapshot_hash", "confirmed_at", "confirmed_by"]));
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='quote_calibration_profiles'").get()).toBeTruthy();
  });
});
