import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { BuilderItemsSchema, itemEffortDays, DEFAULT_TAX_CONFIG, type BuilderItem } from "@contracts/builder";
import {
  BUILDER_ESTIMATE_VERSION,
  builderCalibrationProfile,
  type BuilderCalibration,
  type BuilderEstimateResult,
} from "@contracts/quoteBuilderEstimate";
import { calibrate, CALIBRATION_ALGORITHM_VERSION, MIN_CALIBRATION_PROJECTS, type CalibrationResult, type RetroRatioSample } from "@contracts/estimate";
import { migrateQuoteMemory } from "@db/quote-memory-schema";
import { migrateQuoteRetro, retroSchemaCurrent } from "@db/quote-retro-schema";
import { getSqliteClient } from "../queries/connection";

let retroSchemaReady = false;
/** 首次使用前幂等建表：学习读取与写入共用，兼容独立部署漏跑迁移的场景。
 * 2026-11-16 生产库曾被旧备份覆盖回滚（no such column: s.profile_key），布尔缓存无法感知库回滚；
 * 因此每次调用都校验真实 schema，漂移时重跑幂等迁移自愈。 */
function ensureRetroSchema() {
  const db = getSqliteClient();
  if (retroSchemaReady && retroSchemaCurrent(db)) return;
  migrateQuoteMemory(db);
  migrateQuoteRetro(db);
  if (!retroSchemaCurrent(db)) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "报价学习表结构异常（迁移后仍不完整），请检查数据库文件是否被旧备份覆盖" });
  retroSchemaReady = true;
}

/** The old unverified setting is deliberately not reused for Builder or a different estimator. */
export const CALIBRATED_BOOST_KEY = "estimate.calibratedBoost";
const LEGACY_ESTIMATOR_PROFILE = "estimator-v2";
const roundDays = (value: number) => Math.round(value * 100) / 100;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

type Sqlite = ReturnType<typeof getSqliteClient>;

export const QuoteRetroAddInputSchema = z.object({
  quoteId: z.number().int().positive(),
  revisionNo: z.number().int().min(0),
  actualDays: z.number().min(0.5).max(10_000),
  confirmed: z.boolean().default(false),
  note: z.string().trim().max(500).optional(),
  manualBaseline: z.object({
    uncalibratedDays: z.number().min(0.01).max(10_000),
    appliedBoost: z.number().min(0.1).max(5),
    reason: z.string().trim().min(1).max(500),
  }).strict().optional(),
}).strict();
export type QuoteRetroAddInput = z.input<typeof QuoteRetroAddInputSchema>;

export type RetroSampleRow = {
  id: number;
  project: string;
  quotedDays: number;
  actualDays: number;
  note: string | null;
  createdAt: Date;
  quoteId: number | null;
  revisionNo: number | null;
  baselineSource: "legacy_unknown" | "builder_snapshot" | "manual";
  uncalibratedDays: number | null;
  appliedBoost: number | null;
  calibrationVersion: string | null;
  profileKey: string | null;
  estimateId: string | null;
  baselineNote: string | null;
  confirmed: boolean;
  confirmedAt: Date | null;
  confirmedBy: number | null;
  eligible: boolean;
  eligibilityReason: string;
};

type RawSample = {
  id: number; project: string; quoted_days: number; actual_days: number; note: string | null;
  created_at: number; quote_id: number | null; revision_no: number | null;
  baseline_source: RetroSampleRow["baselineSource"]; uncalibrated_days: number | null; applied_boost: number | null;
  calibration_version: string | null; profile_key: string | null; estimate_id: string | null; baseline_note: string | null;
  confirmed_at: number | null; confirmed_by: number | null; snapshot_hash: string | null;
  current_snapshot_hash: string | null; project_id: number | null;
};
type Profile = { profile_key: string; algorithm_version: string; version: string; data_hash: string; boost: number; sample_count: number; ready: number; stats_json: string };
type EstimateSnapshot = { id: string; estimator_version: string; profile_key: string | null; uncalibrated_days: number; adjusted_days: number; applied_boost: number; calibration_version: string | null; adjusted_fingerprint: string };

function assertAdmin(db: Sqlite, userId: number) {
  const user = db.prepare("SELECT role FROM users WHERE id = ?").get(userId) as { role: string } | undefined;
  if (user?.role !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: "仅管理员可以维护或确认复盘样本及发布校准" });
}

/** Prices, discounts and tax do not change workload; scope, roles and effort do. */
export function builderEstimateFingerprint(items: readonly BuilderItem[]) {
  // 硬件与按量计费行不影响工作量口径，不进入人天指纹。
  return hash(items.filter(item => item.kind !== "hardware" && item.kind !== "supply").map(item => ({
    id: item.id, kind: item.kind, name: item.name, note: item.note, roleId: item.roleId,
    days: item.days, factor: item.factor, headcount: item.headcount, months: item.months,
  })).sort((left, right) => left.id.localeCompare(right.id)));
}

function readSamples(db: Sqlite, profileKey?: string, options: { id?: number; limit?: number; beforeId?: number } = {}): RawSample[] {
  const conditions: string[] = [];
  const params: (string | number)[] = [];
  if (profileKey) { conditions.push("s.profile_key = ?"); params.push(profileKey); }
  if (options.id !== undefined) { conditions.push("s.id = ?"); params.push(options.id); }
  if (options.beforeId !== undefined) { conditions.push("s.id < ?"); params.push(options.beforeId); }
  if (options.limit !== undefined) params.push(options.limit);
  return db.prepare(`SELECT s.*, r.content_hash AS current_snapshot_hash, q.project_id
    FROM quote_retro_samples s LEFT JOIN quote_revisions r ON r.quote_id = s.quote_id AND r.revision_no = s.revision_no
    LEFT JOIN quotes q ON q.id = s.quote_id ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
    ORDER BY s.id DESC ${options.limit !== undefined ? "LIMIT ?" : ""}`).all(...params) as RawSample[];
}

function eligibility(row: RawSample): string | null {
  if (row.baseline_source === "legacy_unknown" || row.uncalibrated_days == null || row.applied_boost == null) return "历史手动记录：当时未校准基线未知，不参与学习；请关联版本并明确补录手动基准";
  if (row.quote_id == null || row.revision_no == null || !row.snapshot_hash || row.snapshot_hash !== row.current_snapshot_hash) return "报价版本快照不可验证，不参与学习";
  if (!row.profile_key) return "该版本包含驻场或没有可比较的服务人天，不参与自动校准";
  if (![row.quoted_days, row.actual_days, row.uncalibrated_days, row.applied_boost].every(value => Number.isFinite(value) && value > 0) ||
    Math.abs(row.quoted_days - row.uncalibrated_days * row.applied_boost) > Math.max(0.1, row.quoted_days * 0.001)) return "当时报价与未校准基线、系数不一致，不参与学习";
  if (row.confirmed_at == null || row.confirmed_by == null) return "待管理员确认实际工时、范围一致及基准口径后参与学习";
  return null;
}

function ratioSample(row: RawSample): RetroRatioSample {
  return {
    sourceKey: row.project_id == null ? `quote:${row.quote_id}` : `project:${row.project_id}`,
    quoted: row.quoted_days, actual: row.actual_days, uncalibratedDays: row.uncalibrated_days,
    appliedBoost: row.applied_boost, confirmed: eligibility(row) === null,
  };
}

function trainingData(rows: RawSample[]) {
  const verified = rows.filter(row => eligibility(row) === null);
  const dataHash = hash({ algorithm: CALIBRATION_ALGORITHM_VERSION, samples: verified.map(row => ({
    quoteId: row.quote_id, revisionNo: row.revision_no, snapshot: row.snapshot_hash, source: row.baseline_source,
    sourceKey: ratioSample(row).sourceKey, quoted: row.quoted_days, actual: row.actual_days,
    baseline: row.uncalibrated_days, boost: row.applied_boost,
  })).sort((left, right) => left.quoteId! - right.quoteId!) });
  return { verified, dataHash, result: calibrate(verified.map(ratioSample)) };
}

export async function listRetroSamples(input: { limit?: number; beforeId?: number } = {}): Promise<RetroSampleRow[]> {
  ensureRetroSchema();
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 100), 1), 200);
  return readSamples(getSqliteClient(), undefined, { limit, beforeId: input.beforeId }).map(row => {
    const reason = eligibility(row);
    return {
      id: row.id, project: row.project, quotedDays: row.quoted_days, actualDays: row.actual_days,
      note: row.note, createdAt: new Date(row.created_at * 1000), quoteId: row.quote_id, revisionNo: row.revision_no,
      baselineSource: row.baseline_source, uncalibratedDays: row.uncalibrated_days, appliedBoost: row.applied_boost,
      calibrationVersion: row.calibration_version, profileKey: row.profile_key, estimateId: row.estimate_id,
      baselineNote: row.baseline_note, confirmed: row.confirmed_at != null, confirmedBy: row.confirmed_by,
      confirmedAt: row.confirmed_at == null ? null : new Date(row.confirmed_at * 1000),
      eligible: reason === null, eligibilityReason: reason ?? "已确认且可追溯；同一交付项目只计一个独立样本",
    };
  });
}

/** Persist an immutable server-owned basis before it can later be submitted as a retrospective. */
export async function recordBuilderEstimate(input: {
  requirement: string; baselineItems: BuilderItem[]; result: BuilderEstimateResult; userId?: number;
}): Promise<void> {
  const { result } = input;
  getSqliteClient().prepare(`INSERT INTO quote_builder_estimates
    (id, estimator_version, requirement_hash, profile_key, uncalibrated_days, adjusted_days, applied_boost,
     calibration_version, adjusted_fingerprint, baseline_items_json, calibration_json, memory_refs_json, evidence_json, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    result.estimateId, BUILDER_ESTIMATE_VERSION, hash(input.requirement), result.calibration.profileKey,
    result.calibration.uncalibratedDays, result.calibration.adjustedDays, result.calibration.boost, result.calibration.version,
    builderEstimateFingerprint(result.items), JSON.stringify(input.baselineItems), JSON.stringify(result.calibration),
    JSON.stringify(result.memoryReferences), JSON.stringify(result.evidence), input.userId ?? null,
  );
}

export async function addRetroSample(userId: number, input: QuoteRetroAddInput): Promise<{ id: number; duplicate: boolean }> {
  ensureRetroSchema();
  const parsed = QuoteRetroAddInputSchema.parse(input);
  const db = getSqliteClient();
  assertAdmin(db, userId);
  return db.transaction(() => {
    const revision = db.prepare(`SELECT r.input_json, r.content_hash, q.title, q.project_id FROM quote_revisions r
      JOIN quotes q ON q.id = r.quote_id WHERE r.quote_id = ? AND r.revision_no = ?`).get(parsed.quoteId, parsed.revisionNo) as
      { input_json: string; content_hash: string; title: string; project_id: number | null } | undefined;
    if (!revision) throw new TRPCError({ code: "NOT_FOUND", message: "找不到关联的报价版本，无法验证复盘口径" });
    const config = JSON.parse(revision.input_json) as { mode?: string; mixedItems?: unknown; mixedConfig?: { daysPerMonth?: number }; estimateId?: string; phases?: Array<{ lines: Array<{ days: number }> }> };
    if (config.mode !== "project") throw new TRPCError({ code: "BAD_REQUEST", message: "复盘必须关联包含人天的项目报价版本" });
    const items = config.mixedItems === undefined ? null : BuilderItemsSchema.parse(config.mixedItems);
    const quotedDays = roundDays(items
      ? items.reduce((sum, item) => sum + itemEffortDays(item, { ...DEFAULT_TAX_CONFIG, daysPerMonth: config.mixedConfig?.daysPerMonth ?? DEFAULT_TAX_CONFIG.daysPerMonth }), 0)
      : (config.phases ?? []).reduce((sum, phase) => sum + phase.lines.reduce((days, line) => days + line.days, 0), 0));
    if (!Number.isFinite(quotedDays) || quotedDays < 0.5 || quotedDays > 10_000) throw new TRPCError({ code: "BAD_REQUEST", message: "关联版本没有 0.5–10000 人天的可复盘工作量" });
    const fingerprint = items ? builderEstimateFingerprint(items) : null;
    const snapshot = items ? (config.estimateId
      ? db.prepare("SELECT * FROM quote_builder_estimates WHERE id = ?").get(config.estimateId)
      : db.prepare("SELECT * FROM quote_builder_estimates WHERE adjusted_fingerprint = ? ORDER BY created_at DESC, id DESC LIMIT 1").get(fingerprint)) as EstimateSnapshot | undefined : undefined;
    const unchanged = snapshot?.adjusted_fingerprint === fingerprint && snapshot.estimator_version === BUILDER_ESTIMATE_VERSION && Math.abs(snapshot.adjusted_days - quotedDays) < 0.000001;
    if (!unchanged && !parsed.manualBaseline) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "此版本未找到匹配的 AI 估算基线，或工作量/范围已编辑；请明确填写当时未校准人天、已用系数及手动基准原因" });
    const manual = parsed.manualBaseline;
    const baselineSource = manual ? "manual" : "builder_snapshot";
    const uncalibratedDays = manual?.uncalibratedDays ?? snapshot!.uncalibrated_days;
    const appliedBoost = manual?.appliedBoost ?? snapshot!.applied_boost;
    if (Math.abs(quotedDays - uncalibratedDays * appliedBoost) > Math.max(0.1, quotedDays * 0.001)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "未校准人天 × 当时系数必须与关联版本报价人天一致；未知历史基准不能默认为报价人天" });
    }
    const profileKey = items ? builderCalibrationProfile(items) : "manual-baseline-v2";
    const calibrationVersion = manual ? null : snapshot!.calibration_version;
    const estimateId = unchanged ? snapshot!.id : null;
    const existing = db.prepare("SELECT * FROM quote_retro_samples WHERE quote_id = ?").get(parsed.quoteId) as RawSample | undefined;
    if (existing) {
      const same = existing.revision_no === parsed.revisionNo && existing.actual_days === parsed.actualDays && existing.quoted_days === quotedDays &&
        existing.uncalibrated_days === uncalibratedDays && existing.applied_boost === appliedBoost && existing.baseline_source === baselineSource &&
        (existing.note ?? "") === (parsed.note ?? "") && (existing.baseline_note ?? "") === (manual?.reason ?? "");
      if (!same) throw new TRPCError({ code: "CONFLICT", message: "该报价已有复盘样本；同一项目或不同修订不能重复计入，请先核对现有样本" });
      if (parsed.confirmed && existing.confirmed_at == null) confirmInTransaction(db, userId, existing.id);
      return { id: existing.id, duplicate: true };
    }
    const inserted = db.prepare(`INSERT INTO quote_retro_samples
      (project, quoted_days, actual_days, note, created_by, quote_id, revision_no, baseline_source,
       uncalibrated_days, applied_boost, calibration_version, profile_key, estimate_id, snapshot_hash, baseline_note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      revision.title, quotedDays, parsed.actualDays, parsed.note ?? null, userId, parsed.quoteId, parsed.revisionNo,
      baselineSource, uncalibratedDays, appliedBoost, calibrationVersion, profileKey, estimateId, revision.content_hash, manual?.reason ?? null,
    );
    const id = Number(inserted.lastInsertRowid);
    if (parsed.confirmed) confirmInTransaction(db, userId, id);
    return { id, duplicate: false };
  })();
}

function confirmInTransaction(db: Sqlite, userId: number, id: number) {
  const row = readSamples(db, undefined, { id, limit: 1 })[0];
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "复盘样本不存在" });
  const reason = eligibility({ ...row, confirmed_at: 1, confirmed_by: userId });
  if (reason) throw new TRPCError({ code: "PRECONDITION_FAILED", message: reason });
  db.prepare("UPDATE quote_retro_samples SET confirmed_at = unixepoch(), confirmed_by = ? WHERE id = ? AND confirmed_at IS NULL").run(userId, id);
}

export async function confirmRetroSample(userId: number, id: number): Promise<{ id: number; confirmed: true }> {
  ensureRetroSchema();
  const db = getSqliteClient();
  assertAdmin(db, userId);
  db.transaction(() => confirmInTransaction(db, userId, id))();
  return { id, confirmed: true };
}

export async function removeRetroSample(userId: number, id: number): Promise<{ success: boolean }> {
  ensureRetroSchema();
  const db = getSqliteClient();
  assertAdmin(db, userId);
  const result = db.prepare("DELETE FROM quote_retro_samples WHERE id = ?").run(id);
  if (!result.changes) throw new TRPCError({ code: "NOT_FOUND", message: "复盘样本不存在" });
  return { success: true };
}

type CalibrationScope = Omit<BuilderCalibration, "uncalibratedDays" | "adjustedDays" | "adjustments">;

function calibrationForProfile(db: Sqlite, profileKey: string | null): CalibrationScope {
  const neutral = { profileKey, version: null, sampleCount: 0, independentQuotes: 0, boost: 1 };
  if (!profileKey) return { ...neutral, status: "not_applicable", reason: "驻场人数/周期或纯硬件不适用工作量放大；本次保留模型原始估算" };
  const { verified, dataHash, result } = trainingData(readSamples(db, profileKey));
  const stored = db.prepare("SELECT * FROM quote_calibration_profiles WHERE profile_key = ?").get(profileKey) as Profile | undefined;
  const basis = { ...neutral, version: stored?.version ?? null, sampleCount: verified.length, independentQuotes: result.samples };
  if (!result.ready) return { ...basis, status: "insufficient_samples", reason: `相同估算版本、相同服务类型仅有 ${result.samples} 个已确认独立项目，至少 ${MIN_CALIBRATION_PROJECTS} 个才应用校准` };
  if (!stored || stored.data_hash !== dataHash || stored.algorithm_version !== CALIBRATION_ALGORITHM_VERSION || !stored.ready || stored.boost !== result.boost) {
    return { ...basis, status: "not_calibrated", reason: "已确认样本尚未发布校准，或样本集已变化；请管理员重新校准，本次保留原始估算" };
  }
  return { ...basis, status: "applied", boost: stored.boost, reason: `依据 ${result.samples} 个已确认独立项目，仅校准相同 Builder 版本和服务类型；硬件金额及驻场人数/周期不调整` };
}

export async function getBuilderCalibration(items: readonly BuilderItem[]): Promise<CalibrationScope> {
  ensureRetroSchema();
  return calibrationForProfile(getSqliteClient(), builderCalibrationProfile(items));
}

/** The legacy estimator must never silently consume a Builder-specific or unaudited old coefficient. */
export async function getCalibratedBoost(): Promise<number> {
  ensureRetroSchema();
  const scope = calibrationForProfile(getSqliteClient(), LEGACY_ESTIMATOR_PROFILE);
  return scope.status === "applied" ? scope.boost : 1;
}

export type PublishedCalibrationProfile = CalibrationResult & { profileKey: string; version: string; previousBoost: number };

export async function listCalibrationProfiles(): Promise<PublishedCalibrationProfile[]> {
  ensureRetroSchema();
  const db = getSqliteClient();
  const rows = db.prepare("SELECT * FROM quote_calibration_profiles ORDER BY profile_key").all() as Profile[];
  return rows.map(row => {
    const scope = calibrationForProfile(db, row.profile_key);
    const stats = trainingData(readSamples(db, row.profile_key)).result;
    return { ...stats, boost: scope.boost, ready: scope.status === "applied", profileKey: row.profile_key, version: row.version, previousBoost: row.boost };
  });
}

/** Publish one immutable version per eligible cohort; repeats over the same data keep the same version. */
export async function applyCalibration(userId: number): Promise<{
  boost: number; samples: number; avgDeviation: number; overestimate: boolean; previousBoost: number;
  profiles: PublishedCalibrationProfile[];
}> {
  ensureRetroSchema();
  const db = getSqliteClient();
  assertAdmin(db, userId);
  return db.transaction(() => {
    const rows = readSamples(db);
    const previous = db.prepare("SELECT * FROM quote_calibration_profiles").all() as Profile[];
    const keys = [...new Set([...rows.map(row => row.profile_key).filter((key): key is string => key != null), ...previous.map(profile => profile.profile_key)])].sort();
    const profiles = keys.map(profileKey => {
      const old = previous.find(profile => profile.profile_key === profileKey);
      const { dataHash, result } = trainingData(rows.filter(row => row.profile_key === profileKey));
      const version = `calibration-${hash({ profileKey, dataHash }).slice(0, 40)}`;
      const boost = result.ready ? result.boost : 1;
      db.prepare(`INSERT INTO quote_calibration_profiles
        (profile_key, algorithm_version, version, data_hash, boost, sample_count, ready, stats_json, updated_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(profile_key) DO UPDATE SET
        algorithm_version = excluded.algorithm_version, version = excluded.version, data_hash = excluded.data_hash,
        boost = excluded.boost, sample_count = excluded.sample_count, ready = excluded.ready,
        stats_json = excluded.stats_json, updated_by = excluded.updated_by, updated_at = unixepoch()
        WHERE quote_calibration_profiles.data_hash != excluded.data_hash OR quote_calibration_profiles.algorithm_version != excluded.algorithm_version`).run(
        profileKey, CALIBRATION_ALGORITHM_VERSION, version, dataHash, boost, result.samples, Number(result.ready), JSON.stringify(result), userId,
      );
      return { ...result, boost, profileKey, version, previousBoost: old?.boost ?? 1 };
    });
    const samples = profiles.reduce((sum, profile) => sum + profile.samples, 0);
    const avgDeviation = samples ? profiles.reduce((sum, profile) => sum + profile.avgDeviation * profile.samples, 0) / samples : 1;
    const legacy = profiles.find(profile => profile.profileKey === LEGACY_ESTIMATOR_PROFILE);
    return { boost: legacy?.ready ? legacy.boost : 1, previousBoost: legacy?.previousBoost ?? 1,
      samples, avgDeviation: Math.round(avgDeviation * 1000) / 1000, overestimate: avgDeviation < 1, profiles };
  })();
}
