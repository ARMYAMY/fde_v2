import { createHash, randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { knowledgeChange, type KnowledgeChange, type KnowledgeSnapshot, type Source } from "@contracts/customerKnowledge";
import { currentFacts, fixedVisit, knowledgeAccess, revisions } from "@db/repositories/customer/knowledgeRevisions";
import { getDb, type AppTransaction } from "../../queries/connection";
import { readVisitMaterialAccess } from "@db/repositories/customer/visitMaterialRuns";
import { canReadRawDataFor, canReviewVisitFor } from "../../services/visitAccessPolicy";
import { canEditGroupChild, type CustomerActor } from "../../services/customerPolicy";

function deny():never {
  throw new TRPCError({code:"FORBIDDEN",message:"当前账号无法访问该客户或材料版本"});
}
function conflict():never {
  throw new TRPCError({code:"CONFLICT",message:"客户档案或采纳状态已变化，请重新核对"});
}
function invalid():never {
  throw new TRPCError({code:"BAD_REQUEST",message:"请核对条目、操作和最终值"});
}

function readIn(tx:AppTransaction, actor:CustomerActor, groupId:number) {
  const {account,group} = knowledgeAccess(tx,groupId,actor.id);
  if (!account || account.status !== "approved" || account.role !== actor.role || !group ||
      !canEditGroupChild(actor,groupId,tx)) deny();
  const rows = currentFacts(tx,groupId);
  const allowed = new Map<string,boolean>();
  function readable(source:Source, review = false) {
    const key = JSON.stringify([source.visitId,source.batchId,source.version,review]);
    if (!allowed.has(key)) {
      const {visit,assignments} = readVisitMaterialAccess(tx,source.visitId);
      allowed.set(key,!!visit && visit.source !== "deleted" && visit.customerGroupId === groupId &&
        !!fixedVisit(tx,groupId,source) && canReadRawDataFor(actor,{
          creatorUserId:visit.creatorUserId, assignedUserIds:assignments.map(a => a.userId),
        }) && (!review || canReviewVisitFor(actor,{
          creatorUserId:visit.creatorUserId,
          projectManagerUserIds:assignments.filter(a => a.role === "project_manager").map(a => a.userId),
        })));
    }
    return allowed.get(key);
  }
  const snapshot:KnowledgeSnapshot = {
    customerGroupId:groupId,
    snapshotVersion:createHash("sha256").update(JSON.stringify([groupId,group,
      rows.map(r => [r.field,r.itemId,r.revision])])).digest("hex"),
    deletedSlots:rows.flatMap(r => r.value === null && (r.field === "overview" || r.field === "profile") &&
      r.itemId === "main" && r.sources.length && r.sources.every(s => readable(s))
      ? [{fieldKey:r.field,itemId:"main" as const,revision:r.revision}] : []),
    items:rows.flatMap(r => r.value !== null && r.sources.length && r.sources.every(s => readable(s))
      ? [{fieldKey:r.field,itemId:r.itemId,revision:r.revision,value:r.value,sourceRefs:r.sources}] : []),
  };
  return {snapshot,rows,readable};
}

export function knowledgeSnapshot(actor:CustomerActor, groupId:number) {
  return getDb().transaction(tx => readIn(tx,actor,groupId).snapshot);
}

// Internal only. The outer caller supplies the frozen candidate bindings after review authorization.
export function applyCustomerKnowledgeIn(tx:AppTransaction, actor:CustomerActor, raw:KnowledgeChange) {
  const input = knowledgeChange.parse(raw);
  const {customerGroupId:groupId,reviewId,source} = input;
  const {snapshot,rows,readable} = readIn(tx,actor,groupId);
  if (!readable(source,true)) deny();
  if (input.expectedSnapshotVersion !== snapshot.snapshotVersion) conflict();
  const touched = new Set<string>();
  const candidates = new Set<string>();
  const writes = input.items.map(item => {
    const {fieldKey:field,operation,candidateKey} = item;
    const creating = operation === "create";
    if (creating ? item.itemId || item.expectedVersion : !item.itemId || !item.expectedVersion) invalid();
    if ((creating || operation === "update") !== (item.value !== undefined)) invalid();
    const single = field === "overview" || field === "profile";
    const itemId = item.itemId ?? (single ? "main" : randomUUID());
    if (single && itemId !== "main") invalid();
    const key = JSON.stringify([field,itemId]);
    if (touched.has(key) || candidates.has(candidateKey)) invalid();
    touched.add(key);
    candidates.add(candidateKey);
    if (tx.select({id:revisions.itemId}).from(revisions).where(and(eq(revisions.reviewId,reviewId),
        eq(revisions.candidateKey,candidateKey))).get()) conflict();
    const old = rows.find(r => r.field === field && r.itemId === itemId);
    // Refill a deleted singleton by updating its explicit tombstone revision.
    if (creating ? !!old : !old || old.revision !== item.expectedVersion) conflict();
    if (old && old.value === null && (!single || operation !== "update")) conflict();
    if (old && !old.sources.every(s => readable(s))) deny();
    const sources = operation === "addEvidence" && old ? [...old.sources] : [];
    if (sources.some(s => s.visitId === source.visitId && s.batchId === source.batchId &&
        s.version === source.version)) conflict();
    sources.push(source);
    return {groupId,field,itemId,revision:(old?.revision ?? 0)+1,operation,
      value:operation === "remove" ? null : item.value ?? old!.value,
      sources,actorId:actor.id,confirmedAt:Date.now(),reviewId,candidateKey};
  });
  for (const row of writes) tx.insert(revisions).values(row).run();
  return {customerGroupId:groupId,visitId:source.visitId,
    snapshotVersion:readIn(tx,actor,groupId).snapshot.snapshotVersion,
    itemRefs:writes.map(({candidateKey,itemId,revision}) => ({candidateKey,itemId,revision}))};
}
