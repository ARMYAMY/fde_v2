import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { BuilderMemoryReference } from "@contracts/quoteBuilderEstimate";
import { sql } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { getSqliteClient } from "../queries/connection";
import { quoteScope } from "../repositories/accessScope";
import { loadPermissionGrants } from "./permissionGrants";
import { hasDomainReadAll } from "./quoteAccessPolicy";

export const QuoteMemoryAddInputSchema = z.object({
  quoteId: z.number().int().positive(),
  revisionNo: z.number().int().min(0).optional(),
  kind: z.enum(["feedback", "outcome"]),
  content: z.string().trim().min(1).max(4000),
}).strict();

/** Whitespace/OCR and full-width variants are the same feedback; preserve wording and numbers. */
export function normalizeQuoteMemory(content: string): string {
  return content.normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/gu, "").replace(/\s+/gu, " ").trim();
}

/** Shared by Web and Agent writers. A synchronous transaction makes retries atomic in SQLite. */
export function addQuoteMemoryNote(userId: number, input: z.input<typeof QuoteMemoryAddInputSchema>): { id: number; duplicate: boolean } {
  const parsed = QuoteMemoryAddInputSchema.parse(input);
  const content = normalizeQuoteMemory(parsed.content);
  if (!content || content.length > 4000) throw new TRPCError({ code: "BAD_REQUEST", message: "记忆内容需在规范化后保留 1–4000 字" });
  const db = getSqliteClient();
  return db.transaction(() => {
    const quote = db.prepare("SELECT id, current_revision_no FROM quotes WHERE id = ?").get(parsed.quoteId) as { id: number; current_revision_no: number } | undefined;
    if (!quote) throw new TRPCError({ code: "NOT_FOUND", message: "Quote not found" });
    const revisionNo = parsed.revisionNo ?? quote.current_revision_no;
    if (!db.prepare("SELECT 1 FROM quote_revisions WHERE quote_id = ? AND revision_no = ?").get(parsed.quoteId, revisionNo)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Revision not found for quote" });
    }
    const previous = db.prepare("SELECT id, content FROM quote_memory_notes WHERE quote_id = ? AND kind = ? AND (revision_no = ? OR revision_no IS NULL) ORDER BY id").all(parsed.quoteId, parsed.kind, revisionNo) as Array<{ id: number; content: string }>;
    const duplicate = previous.find(note => normalizeQuoteMemory(note.content) === content);
    if (duplicate) return { id: duplicate.id, duplicate: true };
    const result = db.prepare("INSERT INTO quote_memory_notes (quote_id, revision_no, kind, content, created_by) VALUES (?, ?, ?, ?, ?)").run(parsed.quoteId, revisionNo, parsed.kind, content, userId);
    return { id: Number(result.lastInsertRowid), duplicate: false };
  })();
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&");
const TOPICS = ["知识库", "检索", "权限", "部署", "培训", "驻场", "支付", "审批", "微调", "离线", "高可用", "数据清洗", "安全", "接口", "rag", "npu", "gpu"];
const STOPWORDS = new Set(["客户", "需要", "需求", "项目", "希望", "一个", "支持", "实现", "进行", "相关", "报价", "系统", "功能", "我们", "要求", "please", "with", "this", "that", "the", "and", "for"]);

function searchTerms(requirement: string): string[] {
  const normalized = normalizeQuoteMemory(requirement).toLocaleLowerCase();
  const terms = TOPICS.filter(topic => normalized.includes(topic));
  for (const word of normalized.match(/[a-z][a-z0-9_-]{2,}|[\p{Script=Han}]{2,}/gu) ?? []) {
    if (/^[a-z]/u.test(word)) terms.push(word);
    else for (let index = 0; index + 1 < word.length && terms.length < 48; index += 1) terms.push(word.slice(index, index + 2));
  }
  return [...new Set(terms.filter(term => !STOPWORDS.has(term)))].slice(0, 24);
}

type MemoryCandidate = BuilderMemoryReference & { title: string };

/** Relevant team memories are historical advice, never evidence for the current requirement. */
export async function gatherDraftMemory(input: {
  requirement?: string;
  customerName?: string;
  limit?: number;
  /** 传入当前账号时只检索其可读报价；内部无身份调用保持团队口径。 */
  actor?: { id: number; role: string };
}): Promise<BuilderMemoryReference[]> {
  const db = getSqliteClient();
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 8), 1), 8);
  const customer = input.customerName?.trim();
  const terms = searchTerms(input.requirement ?? "");
  if (input.requirement?.trim() && !customer && !terms.length) return [];
  // 客户/关键词之间可以 OR，但必须与“可读范围”做 AND；软删除报价不参与召回。
  const filters: string[] = [];
  const scopeClauses: string[] = [];
  const params: (string | number)[] = [];
  if (customer) {
    filters.push("q.customer_name = ?");
    params.push(customer);
  }
  if (terms.length) {
    filters.push(`(${terms.map(() => "(n.content LIKE ? ESCAPE '\\' OR q.title LIKE ? ESCAPE '\\')").join(" OR ")})`);
    for (const term of terms) params.push(`%${escapeLike(term)}%`, `%${escapeLike(term)}%`);
  }
  if (input.actor) {
    const grants = await loadPermissionGrants(input.actor.id);
    const scope = quoteScope(
      input.actor,
      { readAll: hasDomainReadAll(grants) },
      { ownerUserId: sql`q.owner_user_id`, projectId: sql`q.project_id` },
    );
    if (scope) {
      const query = new SQLiteSyncDialect().sqlToQuery(scope);
      scopeClauses.push(`(${query.sql})`);
      params.push(...query.params as Array<string | number>);
    }
  }
  const where = [
    "q.deleted_at IS NULL",
    filters.length ? `(${filters.join(" OR ")})` : null,
    ...scopeClauses,
  ].filter(Boolean).join(" AND ");
  const rows = db.prepare(`SELECT n.id, n.quote_id AS quoteId, n.revision_no AS revisionNo, n.kind, n.content,
    q.quote_no AS quoteNo, q.customer_name AS customerName, q.title
    FROM quote_memory_notes n JOIN quotes q ON q.id = n.quote_id
    WHERE ${where} ORDER BY n.id DESC LIMIT 256`).all(...params) as MemoryCandidate[];
  const scored = rows.map(row => {
    const haystack = `${row.title} ${row.content}`.normalize("NFKC").toLocaleLowerCase();
    const score = (customer && row.customerName === customer ? 20 : 0) + terms.reduce((sum, term) => sum + (haystack.includes(term) ? TOPICS.includes(term) ? 3 : 1 : 0), 0);
    return { row, score };
  }).sort((left, right) => right.score - left.score || right.row.id - left.row.id);
  const seen = new Set<string>();
  const references: BuilderMemoryReference[] = [];
  for (const { row } of scored) {
    const content = normalizeQuoteMemory(row.content);
    if (!content || (row.kind !== "feedback" && row.kind !== "outcome")) continue;
    // Also suppress legacy duplicates that predate the idempotent writer.
    const key = `${row.quoteId}:${row.revisionNo ?? "legacy"}:${row.kind}:${content}`;
    if (seen.has(key)) continue;
    seen.add(key);
    references.push({ id: row.id, quoteId: row.quoteId, revisionNo: row.revisionNo, kind: row.kind,
      quoteNo: row.quoteNo, customerName: row.customerName, content: content.slice(0, 800) });
    if (references.length === limit) break;
  }
  return references;
}
