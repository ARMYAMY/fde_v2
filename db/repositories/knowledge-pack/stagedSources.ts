import { and, eq } from "drizzle-orm";
import { integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { AppTransaction } from "../../../api/queries/connection";
import { users } from "../../schema";

// Declaration for #382, never install or migrate in a request.
export const stagedSources = sqliteTable("knowledge_staged_sources", {
  actorId:integer("actor_id").notNull().references(()=>users.id),
  operationId:text("operation_id").notNull(),
  draftId:text("draft_id").notNull(),
  sourceId:text("source_id").notNull(),
  version:integer("version").notNull(),
  digest:text("digest").notNull(),
  name:text("name").notNull(),
  position:integer("position").notNull(),
  expiresAt:integer("expires_at").notNull(),
  status:text("status").$type<"pending"|"failed"|"ready">().notNull(),
  content:text("content"),
  locators:text("locators",{mode:"json"}).$type<Record<string,unknown>[]>(),
  reviewRequired:integer("review_required",{mode:"boolean"}).notNull(),
  attempt:text("attempt").notNull(),
  startedAt:integer("started_at").notNull(),
}, t=>[
  primaryKey({columns:[t.actorId,t.operationId]}),
  uniqueIndex("staged_source_version").on(t.sourceId,t.version),
]);

export type StagedRow = typeof stagedSources.$inferSelect;

export function draftSources(tx:AppTransaction,actorId:number,draftId:string) {
  const t = stagedSources;
  return tx.select({actorId:t.actorId,operationId:t.operationId,draftId:t.draftId,sourceId:t.sourceId,
    version:t.version,digest:t.digest,name:t.name,position:t.position,expiresAt:t.expiresAt,status:t.status,
    reviewRequired:t.reviewRequired,attempt:t.attempt,startedAt:t.startedAt})
    .from(t).where(and(eq(t.actorId,actorId),eq(t.draftId,draftId)))
    .orderBy(t.position,t.operationId).all();
}

export function uploadOperation(tx:AppTransaction,actorId:number,operationId:string) {
  const t = stagedSources;
  return tx.select().from(t).where(and(eq(t.actorId,actorId),eq(t.operationId,operationId))).get();
}

export function finishUpload(tx:AppTransaction,row:StagedRow,parsed:{
  text:string;locators:Record<string,unknown>[];requiresReview:boolean;
}|null) {
  const t = stagedSources;
  const written = tx.update(t).set({status:parsed ? "ready":"failed",content:parsed?.text ?? null,
    locators:parsed?.locators ?? null,reviewRequired:parsed?.requiresReview ?? false})
    .where(and(eq(t.actorId,row.actorId),eq(t.operationId,row.operationId),
      eq(t.attempt,row.attempt),eq(t.status,"pending"))).returning().get();
  if (!written) throw Error("材料处理状态已变化，请刷新");
  return written;
}
