import { z } from "zod";
import { BuilderItemSchema, MAX_BUILDER_ITEMS } from "@contracts/builder";
import { BuilderEstimateResultSchema } from "@contracts/quoteBuilderEstimate";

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
  estimateJob: z.object({ requestId: z.string().max(128), content: z.string().max(20_000), priceBookId: z.number().int().positive() }).optional(),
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
const QuoteDraftSchema = z.object({
  version: z.literal(1),
  savedAt: z.number().finite(),
  priceBookHash: z.string().max(200),
  title: z.string().max(200),
  customerName: z.string().max(200),
  requestId: z.string().max(128),
  requestSignature: z.string().max(250_000).optional(),
  builder: BuilderDraftSchema,
});
export type QuoteLocalDraft = z.infer<typeof QuoteDraftSchema>;
const MAX_DRAFT_BYTES = 500_000;
const MAX_DRAFT_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function quoteDraftKey(userId: number | undefined): string | null {
  return userId && Number.isSafeInteger(userId) ? `fde:quote-draft:v1:${userId}` : null;
}

/** 标签页内按账号隔离；不持久化令牌、文件二进制或内部价目表。 */
export function readQuoteDraft(storage: Storage, key: string | null, now = Date.now()): QuoteLocalDraft | null {
  if (!key) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw || raw.length > MAX_DRAFT_BYTES) return null;
    const parsed = QuoteDraftSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || now - parsed.data.savedAt > MAX_DRAFT_AGE_MS || parsed.data.savedAt > now + 60_000) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

export function writeQuoteDraft(storage: Storage, key: string | null, draft: QuoteLocalDraft): boolean {
  if (!key) return false;
  try {
    const content = JSON.stringify(draft);
    if (content.length > MAX_DRAFT_BYTES) return false;
    storage.setItem(key, content);
    return true;
  } catch {
    return false;
  }
}

export function clearQuoteDraft(storage: Storage, key: string | null): void {
  if (!key) return;
  try { storage.removeItem(key); } catch { /* 存储不可用不影响服务端保存。 */ }
}
