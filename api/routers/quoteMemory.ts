import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { getSqliteClient } from "../queries/connection";
import { createRouter, protectedQuery } from "../middleware";
import { addQuoteMemoryNote, QuoteMemoryAddInputSchema } from "../services/quoteMemoryService";
import { migrateQuoteDeleteSchema } from "@db/quote-delete-schema";

const id = z.number().int().positive();
const kind = z.enum(["feedback", "outcome"]);

type QuoteMemoryRow = {
  id: number;
  quoteId: number;
  revisionNo: number | null;
  kind: "feedback" | "outcome";
  content: string;
  createdBy: number;
  createdAt: number;
  creatorName: string;
  quoteNo: string;
  quoteTitle: string;
  customerName: string;
};

export const quoteMemoryRouter = createRouter({
  add: protectedQuery.input(QuoteMemoryAddInputSchema).mutation(({ ctx, input }) => addQuoteMemoryNote(ctx.user.id, input)),
  remove: protectedQuery.input(z.object({ id })).mutation(({ ctx, input }) => {
    const db = getSqliteClient();
    return db.transaction(() => {
      const note = db.prepare("SELECT created_by AS createdBy FROM quote_memory_notes WHERE id = ?").get(input.id) as { createdBy: number } | undefined;
      if (!note) throw new TRPCError({ code: "NOT_FOUND", message: "Memory note not found" });
      if (ctx.user.role !== "admin" && note.createdBy !== ctx.user.id) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only the note author or an admin can delete this note" });
      }
      db.prepare("DELETE FROM quote_memory_notes WHERE id = ?").run(input.id);
      return { success: true };
    })();
  }),
  search: protectedQuery.input(z.object({
    query: z.string().trim().min(1).max(200).optional(),
    quoteId: id.optional(),
    kind: kind.optional(),
    beforeId: id.optional(),
    limit: z.number().int().min(1).max(50).default(20),
  })).query(({ input }) => {
    const db = getSqliteClient();
    migrateQuoteDeleteSchema(db);
    // 记忆是团队共同资产：所有登录成员都可以检索全量经验，便于销售与 FDE 共享上下文。
    // 已删除（回收站）报价的经验不参与检索：报价已隐藏，其历史经验也不应继续被推荐。
    const conditions: string[] = ["q.deleted_at IS NULL"];
    const params: (string | number)[] = [];
    if (input.quoteId !== undefined) { conditions.push("q.id = ?"); params.push(input.quoteId); }
    if (input.kind !== undefined) { conditions.push("n.kind = ?"); params.push(input.kind); }
    if (input.beforeId !== undefined) { conditions.push("n.id < ?"); params.push(input.beforeId); }
    if (input.query !== undefined) {
      conditions.push("(n.content LIKE ? ESCAPE '\\' OR q.title LIKE ? ESCAPE '\\' OR q.customer_name LIKE ? ESCAPE '\\' OR q.quote_no LIKE ? ESCAPE '\\')");
      const term = `%${input.query.replace(/[\\%_]/g, "\\$&")}%`;
      params.push(term, term, term, term);
    }
    params.push(input.limit);
    return db
      .prepare(
        `SELECT n.id, n.quote_id AS quoteId, n.revision_no AS revisionNo, n.kind, n.content, n.created_by AS createdBy, n.created_at * 1000 AS createdAt, COALESCE(u.display_name, u.username) AS creatorName, q.quote_no AS quoteNo, q.title AS quoteTitle, q.customer_name AS customerName FROM quote_memory_notes n JOIN quotes q ON q.id = n.quote_id JOIN users u ON u.id = n.created_by WHERE ${conditions.join(
          " AND "
        )} ORDER BY n.id DESC LIMIT ?`
      )
      .all(...params) as QuoteMemoryRow[];
  }),
});
