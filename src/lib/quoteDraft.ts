import { z } from "zod";
import { BuilderItemSchema, MAX_BUILDER_ITEMS } from "@contracts/builder";
import { BuilderClarificationAnswerSchema, BuilderEstimateResultSchema } from "@contracts/quoteBuilderEstimate";
import { createBusinessId } from "@/lib/businessId";
import { legacyQuoteEstimateJobKey, readEstimateJobRef, writeEstimateJobRef } from "@/lib/quoteEstimateJob";

const MaterialDraftSchema = z.object({
  id: z.string().max(200),
  name: z.string().max(300),
  text: z.string().max(80_000),
  requiresReview: z.boolean(),
  truncated: z.boolean(),
  status: z.enum(["ready", "error"]),
  error: z.string().max(500).optional(),
});
export const RequirementDraftSchema = z.object({
  text: z.string().max(20_000),
  materials: z.array(MaterialDraftSchema).max(20),
  completed: z.boolean(),
  estimateJob: z.object({
    requestId: z.string().max(128),
    content: z.string().max(20_000),
    priceBookId: z.number().int().positive(),
    provisional: z.boolean().optional(),
    clarificationAnswers: z.array(BuilderClarificationAnswerSchema).max(12).optional(),
  }).optional(),
});
export type RequirementDraft = z.infer<typeof RequirementDraftSchema>;

export const BuilderDraftSchema = z.object({
  items: z.array(BuilderItemSchema.extend({ name: z.string().max(200) })).max(MAX_BUILDER_ITEMS),
  discountPct: z.number().min(0).max(100),
  generatedItemIds: z.array(z.string().max(200)).max(MAX_BUILDER_ITEMS),
  estimate: BuilderEstimateResultSchema.nullable(),
  requirement: RequirementDraftSchema,
});
export type BuilderDraft = z.infer<typeof BuilderDraftSchema>;
const DraftIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const QuoteDraftSchema = z.object({
  version: z.literal(2),
  draftId: DraftIdSchema,
  savedAt: z.number().finite(),
  priceBookHash: z.string().max(200),
  title: z.string().max(200),
  customerName: z.string().max(200),
  requestId: z.string().max(128),
  requestSignature: z.string().max(250_000).optional(),
  builder: BuilderDraftSchema,
});
export type QuoteLocalDraft = z.infer<typeof QuoteDraftSchema>;

/** 旧版单账号单草稿（无 draftId），只用于一次性迁移。 */
const LegacyQuoteDraftSchema = QuoteDraftSchema.omit({ version: true, draftId: true }).extend({ version: z.literal(1) });
const DraftIndexSchema = z.object({
  version: z.literal(1),
  entries: z.array(z.object({ id: DraftIdSchema, savedAt: z.number().finite() })).max(50),
});
const MAX_DRAFT_BYTES = 500_000;
const MAX_DRAFT_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** sessionStorage 通常只有几 MB；保留最近 5 份，超出淘汰最旧，避免写满后新报价无法暂存。 */
const MAX_DRAFTS = 5;

export function quoteDraftIndexKey(userId: number | undefined): string | null {
  return userId && Number.isSafeInteger(userId) ? `fde:quote-drafts:v1:${userId}` : null;
}
export function quoteDraftKey(userId: number | undefined, draftId: string): string | null {
  return userId && Number.isSafeInteger(userId) && DraftIdSchema.safeParse(draftId).success
    ? `fde:quote-draft:v2:${userId}:${draftId}`
    : null;
}
export function legacyQuoteDraftKey(userId: number | undefined): string | null {
  return userId && Number.isSafeInteger(userId) ? `fde:quote-draft:v1:${userId}` : null;
}

function readRaw(storage: Storage, key: string | null): unknown {
  if (!key) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw || raw.length > MAX_DRAFT_BYTES) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 标签页内按账号、草稿隔离；不持久化令牌、文件二进制或内部价目表。 */
export function readQuoteDraft(storage: Storage, userId: number | undefined, draftId: string, now = Date.now()): QuoteLocalDraft | null {
  const key = quoteDraftKey(userId, draftId);
  if (!key) return null;
  const parsed = QuoteDraftSchema.safeParse(readRaw(storage, key));
  if (!parsed.success || parsed.data.draftId !== draftId || now - parsed.data.savedAt > MAX_DRAFT_AGE_MS || parsed.data.savedAt > now + 60_000) return null;
  return parsed.data;
}

function readIndex(storage: Storage, userId: number | undefined): Array<{ id: string; savedAt: number }> {
  const parsed = DraftIndexSchema.safeParse(readRaw(storage, quoteDraftIndexKey(userId)));
  return parsed.success ? parsed.data.entries : [];
}

function writeIndex(storage: Storage, userId: number | undefined, entries: Array<{ id: string; savedAt: number }>): boolean {
  const key = quoteDraftIndexKey(userId);
  if (!key) return false;
  try {
    storage.setItem(key, JSON.stringify({ version: 1, entries: entries.slice(0, 50) }));
    return true;
  } catch {
    return false;
  }
}

/**
 * 估算指针的真实键包含页面路径（新建页与修订弹窗不同），清理时按前缀 + draftId 扫描，
 * 不依赖当前所在页面，避免从报价列表丢弃草稿后留下无人认领的后台任务指针。
 * 同时清掉 BuilderPanel 内部的 `fde:quote-input` 隐藏副本，避免淘汰旧草稿后仍占存储。
 */
function clearDraftArtifacts(storage: Storage, userId: number | undefined, draftId: string): void {
  const estimatePrefix = `fde:quote-estimate:${userId ?? "anonymous"}:`;
  const estimateSuffix = `:${draftId}`;
  const inputPrefix = `fde:quote-input:v1:${userId ?? "anonymous"}:`;
  const inputMarker = `:builder:${draftId}:`;
  const keys: string[] = [];
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key) continue;
      if ((key.startsWith(estimatePrefix) && key.endsWith(estimateSuffix)) || (key.startsWith(inputPrefix) && key.includes(inputMarker))) keys.push(key);
    }
  } catch { /* 存储不可用不影响移除草稿。 */ }
  for (const key of keys) {
    if (key.startsWith(estimatePrefix)) writeEstimateJobRef(key, undefined, storage);
    else { try { storage.removeItem(key); } catch { /* 清理失败不影响当前草稿。 */ } }
  }
}

/**
 * 首次打开时把旧的单账号单草稿迁进注册表；旧估算指针一并迁移，
 * 避免正在生成的报价在升级后丢掉「AI 生成中」和结果。
 */
function migrateLegacyDraft(storage: Storage, userId: number | undefined, now: number): QuoteLocalDraft | null {
  const key = legacyQuoteDraftKey(userId);
  if (!key) return null;
  const parsed = LegacyQuoteDraftSchema.safeParse(readRaw(storage, key));
  const draftId = createBusinessId();
  if (!parsed.success || now - parsed.data.savedAt > MAX_DRAFT_AGE_MS || parsed.data.savedAt > now + 60_000) {
    try { storage.removeItem(key); } catch { /* 损坏的旧键不影响新草稿。 */ }
    return null;
  }
  const draft: QuoteLocalDraft = { ...parsed.data, version: 2, draftId };
  if (!draft.builder.requirement.estimateJob) {
    const legacyJob = readEstimateJobRef(legacyQuoteEstimateJobKey(userId), storage);
    if (legacyJob) draft.builder.requirement = { ...draft.builder.requirement, estimateJob: legacyJob };
  }
  try { storage.removeItem(key); } catch { /* 迁移失败时旧键仍可在下次尝试。 */ }
  writeEstimateJobRef(legacyQuoteEstimateJobKey(userId), undefined, storage);
  return draft;
}

export function listQuoteDrafts(storage: Storage, userId: number | undefined, now = Date.now()): QuoteLocalDraft[] {
  if (!quoteDraftIndexKey(userId)) return [];
  const migrated = migrateLegacyDraft(storage, userId, now);
  if (migrated) writeQuoteDraft(storage, userId, migrated);
  const entries = readIndex(storage, userId);
  const drafts: QuoteLocalDraft[] = [];
  const validEntries: Array<{ id: string; savedAt: number }> = [];
  for (const entry of entries) {
    const draft = readQuoteDraft(storage, userId, entry.id, now);
    if (!draft) {
      try { const key = quoteDraftKey(userId, entry.id); if (key) storage.removeItem(key); } catch { /* 无效条目直接丢弃。 */ }
      clearDraftArtifacts(storage, userId, entry.id);
      continue;
    }
    drafts.push(draft);
    validEntries.push({ id: draft.draftId, savedAt: draft.savedAt });
  }
  const sorted = drafts.sort((left, right) => right.savedAt - left.savedAt);
  const keptEntries = validEntries.sort((left, right) => right.savedAt - left.savedAt).slice(0, MAX_DRAFTS);
  for (const entry of validEntries.slice(MAX_DRAFTS)) {
    const key = quoteDraftKey(userId, entry.id);
    try { if (key) storage.removeItem(key); } catch { /* 淘汰旧草稿失败不影响最近草稿。 */ }
    clearDraftArtifacts(storage, userId, entry.id);
  }
  if (keptEntries.length !== entries.length) writeIndex(storage, userId, keptEntries);
  return sorted.slice(0, MAX_DRAFTS);
}

export function writeQuoteDraft(storage: Storage, userId: number | undefined, draft: QuoteLocalDraft): boolean {
  const key = quoteDraftKey(userId, draft.draftId);
  if (!key) return false;
  const parsed = QuoteDraftSchema.safeParse(draft);
  if (!parsed.success) return false;
  try {
    const content = JSON.stringify(parsed.data);
    if (content.length > MAX_DRAFT_BYTES) return false;
    storage.setItem(key, content);
  } catch {
    return false;
  }
  const entries = readIndex(storage, userId).filter(entry => entry.id !== draft.draftId);
  entries.push({ id: draft.draftId, savedAt: draft.savedAt });
  const sorted = entries.sort((left, right) => right.savedAt - left.savedAt);
  for (const entry of sorted.slice(MAX_DRAFTS)) {
    const staleKey = quoteDraftKey(userId, entry.id);
    try { if (staleKey) storage.removeItem(staleKey); } catch { /* 淘汰旧草稿失败不影响当前草稿。 */ }
    clearDraftArtifacts(storage, userId, entry.id);
  }
  writeIndex(storage, userId, sorted.slice(0, MAX_DRAFTS));
  return true;
}

export function removeQuoteDraft(storage: Storage, userId: number | undefined, draftId: string): void {
  const key = quoteDraftKey(userId, draftId);
  try { if (key) storage.removeItem(key); } catch { /* 存储不可用不影响服务端保存。 */ }
  const entries = readIndex(storage, userId).filter(entry => entry.id !== draftId);
  writeIndex(storage, userId, entries);
  clearDraftArtifacts(storage, userId, draftId);
}
