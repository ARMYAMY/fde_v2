import { TRPCError } from "@trpc/server";
import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { quoteMemoryNotes, quotes, users } from "@db/schema";
import { getDb, getSqliteClient } from "../queries/connection";
import { createRouter, protectedQuery } from "../middleware";
import { addQuoteMemoryNote, QuoteMemoryAddInputSchema } from "../services/quoteMemoryService";
import { migrateQuoteDeleteSchema } from "@db/quote-delete-schema";
import { migrateQuoteMemory } from "@db/quote-memory-schema";
import { quoteScope } from "../repositories/accessScope";
import { assertQuoteReadable } from "../services/quoteAccess";
import { loadPermissionGrants } from "../services/permissionGrants";
import { hasDomainReadAll } from "../services/quoteAccessPolicy";

const id = z.number().int().positive();
const kind = z.enum(["feedback", "outcome"]);

export const quoteMemoryRouter = createRouter({
  add: protectedQuery.input(QuoteMemoryAddInputSchema).mutation(async ({ ctx, input }) => {
    // 新库首次访问时幂等建表，避免“运行时先 add 再 500”。
    migrateQuoteMemory(getSqliteClient());
    // 只能给自己可读的报价补经验；不可读统一 404，避免把备注写到别人看不到的单据上。
    await assertQuoteReadable(ctx.user, input.quoteId);
    return addQuoteMemoryNote(ctx.user.id, input);
  }),
  remove: protectedQuery.input(z.object({ id })).mutation(({ ctx, input }) => {
    const db = getSqliteClient();
    migrateQuoteMemory(db);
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
  })).query(async ({ ctx, input }) => {
    const db = getDb();
    migrateQuoteMemory(getSqliteClient());
    migrateQuoteDeleteSchema(getSqliteClient());
    const grants = await loadPermissionGrants(ctx.user.id);
    const scope = quoteScope(ctx.user, { readAll: hasDomainReadAll(grants) });
    // 经验是团队资产，但只限当前账号可读的报价；已删除（回收站）报价的经验不参与检索。
    const conditions = [isNull(quotes.deletedAt), ...(scope ? [scope] : [])];
    if (input.quoteId !== undefined) conditions.push(eq(quoteMemoryNotes.quoteId, input.quoteId));
    if (input.kind !== undefined) conditions.push(eq(quoteMemoryNotes.kind, input.kind));
    if (input.beforeId !== undefined) conditions.push(lt(quoteMemoryNotes.id, input.beforeId));
    if (input.query !== undefined) {
      const term = `%${input.query.replace(/[\\%_]/g, "\\$&")}%`;
      conditions.push(or(
        sql`${quoteMemoryNotes.content} LIKE ${term} ESCAPE '\\'`,
        sql`${quotes.title} LIKE ${term} ESCAPE '\\'`,
        sql`${quotes.customerName} LIKE ${term} ESCAPE '\\'`,
        sql`${quotes.quoteNo} LIKE ${term} ESCAPE '\\'`,
      )!);
    }
    return db
      .select({
        id: quoteMemoryNotes.id,
        quoteId: quoteMemoryNotes.quoteId,
        revisionNo: quoteMemoryNotes.revisionNo,
        kind: quoteMemoryNotes.kind,
        content: quoteMemoryNotes.content,
        createdBy: quoteMemoryNotes.createdBy,
        createdAt: sql<number>`${quoteMemoryNotes.createdAt} * 1000`,
        creatorName: sql<string>`coalesce(${users.displayName}, ${users.username})`,
        quoteNo: quotes.quoteNo,
        quoteTitle: quotes.title,
        customerName: quotes.customerName,
      })
      .from(quoteMemoryNotes)
      .innerJoin(quotes, eq(quotes.id, quoteMemoryNotes.quoteId))
      .innerJoin(users, eq(users.id, quoteMemoryNotes.createdBy))
      .where(and(...conditions))
      .orderBy(desc(quoteMemoryNotes.id))
      .limit(input.limit)
      .all();
  }),
});
