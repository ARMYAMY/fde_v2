import { and, eq, sql } from "drizzle-orm";
import { foreignKey, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { VisitMaterialResultReference } from "@contracts/visitMaterialOrganization";
import type { Review } from "../../../domain/knowledge-pack/review";
import type { AppTransaction } from "../../../api/queries/connection";
import { users } from "../../schema";

export type FrozenReview = Review & {
  visitId:number; source:VisitMaterialResultReference; taskVersion:number; reviewToken:string;
  analysisVersion:number; identities:Record<string,string>;
};
export type ItemRef = {candidateKey:string;id:string|number;version:number};
export type Receipt = {
  receiptId:string;reviewId:string;requestId:string;reviewVersion:number;
  customerGroupId:number;visitId:number;projectId:number|null;
  itemRefs:ItemRef[];remaining:{candidateKey:string;status:string}[];
};

export type SubmittedReceipt = {
  submission:true;receiptId:string;reviewId:string;requestId:string;reviewVersion:number;
  customerGroupId:number;visitId:number|null;projectId:number|null;slug:string|null;
  itemRefs:import("@contracts/projectKnowledge").ProjectItemRef[];projectVersion:number|null;
  fields:string[];facts:{candidateKey:string;itemId:string;revision:number}[];
};
type SubmittedReview = {
  submission:true;reviewId:string;customerGroupId:number;visitId:number|null;projectId:number|null;
  digest:string;materials?:import("@contracts/knowledgePack").Adoption["materials"];source:{sourceId:string;version:number;digest:string}|null;candidateKeys:string[];
};

// Metadata only. The coordinated migration belongs to #382.
export const reviews = sqliteTable("knowledge_reviews",{
  id:text("review_id").primaryKey(),sourceKey:text("source_key").notNull().unique(),
  actorId:integer("actor_id").notNull().references(()=>users.id),
  version:integer("review_version").notNull(),
  frozen:text("frozen",{mode:"json"}).$type<FrozenReview|SubmittedReview>().notNull(),
  createdAt:integer("created_at").notNull(),
});
export const receipts = sqliteTable("knowledge_adoption_receipts",{
  id:text("receipt_id").primaryKey(),reviewId:text("review_id").notNull().references(()=>reviews.id),
  actorId:integer("actor_id").notNull().references(()=>users.id),requestId:text("request_id").notNull(),
  requestHash:text("request_hash").notNull(),result:text("result",{mode:"json"}).$type<Receipt|SubmittedReceipt>().notNull(),
  createdAt:integer("created_at").notNull(),
},t=>[
  uniqueIndex("knowledge_request").on(t.actorId,t.requestId),
  uniqueIndex("knowledge_receipt_review").on(t.reviewId,t.id),
]);
export const decisions = sqliteTable("knowledge_review_decisions",{
  reviewId:text("review_id").notNull(),receiptId:text("receipt_id").notNull(),
  candidateKey:text("candidate_key").notNull(),decision:text("decision").$type<"adopt"|"reject"|"defer">().notNull(),
  revision:integer("review_version").notNull(),previousVersion:integer("previous_version"),
},t=>[
  primaryKey({columns:[t.receiptId,t.candidateKey]}),
  foreignKey({columns:[t.reviewId,t.receiptId],foreignColumns:[receipts.reviewId,receipts.id]}),
  uniqueIndex("knowledge_final_decision").on(t.reviewId,t.candidateKey)
    .where(sql`decision in ('adopt','reject')`),
]);

export function hasReviewStore(tx:AppTransaction) {
  return tx.all(sql`select name from sqlite_master where type='table' and name in
    ('knowledge_reviews','knowledge_adoption_receipts','knowledge_review_decisions')`).length === 3;
}
export function hasCustomerFacts(tx:AppTransaction) {
  return tx.all(sql`select name from sqlite_master where type='table' and name='customer_knowledge_revisions'`).length===1;
}
export function reviewBy(tx:AppTransaction,key:{id:string}|{sourceKey:string}) {
  const row = tx.select().from(reviews).where("id" in key ? eq(reviews.id,key.id) :
    eq(reviews.sourceKey,key.sourceKey)).get();
  if (!row || "submission" in row.frozen) return null;
  const history = tx.select().from(decisions).where(eq(decisions.reviewId,row.id))
    .orderBy(decisions.revision).all();
  const latest = new Map(history.map(d=>[d.candidateKey,d.decision]));
  const review:FrozenReview = {...row.frozen,version:row.version,
    candidates:row.frozen.candidates.map(c=>({...c,status:latest.get(c.candidateKey) ?? c.status}))};
  return {review,actorId:row.actorId};
}
export function receiptBy(tx:AppTransaction,actorId:number,requestId:string) {
  return tx.select().from(receipts).where(and(eq(receipts.actorId,actorId),
    eq(receipts.requestId,requestId))).get();
}
