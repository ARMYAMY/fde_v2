import { and, eq, sql } from "drizzle-orm";
import { integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { AppTransaction } from "../../../api/queries/connection";
import type { FactField, Source } from "@contracts/customerKnowledge";
import { customerGroups, customerMasterProfiles, customers, users } from "../../schema";
import { visitMaterialVersions } from "./visitMaterialSchema";

// Declaration for #382. Only the shared bootstrap may install the table.
export const revisions = sqliteTable("customer_knowledge_revisions", {
  groupId:integer("customer_group_id").notNull().references(() => customerGroups.id),
  field:text("field_key").$type<FactField>().notNull(),
  itemId:text("item_id").notNull(),
  revision:integer("revision").notNull(),
  operation:text("operation").notNull(),
  value:text("value"),
  sources:text("sources",{mode:"json"}).$type<Source[]>().notNull(),
  actorId:integer("actor_id").notNull().references(() => users.id),
  confirmedAt:integer("confirmed_at").notNull(),
  reviewId:text("review_id").notNull(),
  candidateKey:text("candidate_key").notNull(),
}, t => [
  primaryKey({columns:[t.groupId,t.field,t.itemId,t.revision]}),
  uniqueIndex("customer_fact_candidate").on(t.reviewId,t.candidateKey),
]);

export function knowledgeAccess(tx:AppTransaction, groupId:number, actorId:number) {
  const account = tx.select({role:users.role,status:users.status}).from(users).where(eq(users.id,actorId)).get();
  const group = tx.select({name:customerGroups.name, industry:customerMasterProfiles.industry,
    owner:customerMasterProfiles.initialFollowerUserId}).from(customerGroups)
    .leftJoin(customerMasterProfiles,eq(customerGroups.id,customerMasterProfiles.customerGroupId))
    .where(eq(customerGroups.id,groupId)).get();
  return {account,group};
}

export function fixedVisit(tx:AppTransaction, groupId:number, source:Source) {
  const v = visitMaterialVersions;
  return tx.select({userId:customers.userId}).from(v).innerJoin(customers,eq(customers.id,v.visitId))
    .where(and(eq(customers.customerGroupId,groupId),eq(v.visitId,source.visitId),
      eq(v.batchId,source.batchId),eq(v.version,source.version))).get();
}

export function currentFacts(tx:AppTransaction, groupId:number) {
  const t = revisions;
  const latest = tx.select({field:t.field, itemId:t.itemId, revision:sql<number>`max(${t.revision})`.as("last_revision")})
    .from(t).where(eq(t.groupId,groupId)).groupBy(t.field,t.itemId).as("latest");
  return tx.select({fact:t}).from(t).innerJoin(latest,and(eq(t.field,latest.field),
    eq(t.itemId,latest.itemId),eq(t.revision,latest.revision))).where(eq(t.groupId,groupId))
    .orderBy(t.field,t.itemId).all().map(row => row.fact);
}
