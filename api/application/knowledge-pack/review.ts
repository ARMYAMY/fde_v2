import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import type { VisitMaterialResultReference } from "@contracts/visitMaterialOrganization";
import { reviewRound } from "@contracts/knowledgeReview";
import { users } from "@db/schema";
import { readVisitAnalysisSnapshotIn } from "@db/repositories/customer/visitAnalysisHistory";
import { readFixedVisitMaterialRun, readVisitMaterialAccess, readVisitMaterialReview } from "@db/repositories/customer/visitMaterialRuns";
import { reviews, receipts, decisions, hasCustomerFacts, hasReviewStore, reviewBy, receiptBy,
  type FrozenReview, type ItemRef, type Receipt } from "@db/repositories/knowledge-pack/reviews";
import { decideRound } from "../../../domain/knowledge-pack/review";
import { getDb, type AppTransaction } from "../../queries/connection";
import { canEditGroupChild, type CustomerActor } from "../../services/customerPolicy";
import { canReadRawDataFor, canReviewVisitFor } from "../../services/visitAccessPolicy";
import { candidateKey } from "../../core/knowledge-pack/candidate";
import { materialReviewToken } from "../../core/customer/materialIdentity";
import { fingerprint } from "../../core/knowledge-pack/request";
import { authorizeSubmission } from "@db/repositories/knowledge-pack/adoption";
import { adoptionContext, writeCustomerSelection } from "./customerAdoption";
import { projectVisitContacts } from "../customer/contactPrivacyProjection";

function deny():never {
  throw new TRPCError({code:"FORBIDDEN",message:"无权访问该核对或来源"});
}
function stale():never {
  throw new TRPCError({code:"CONFLICT",message:"核对或材料已变化，请重新读取"});
}
export function reviewAvailability(snapshotRegistered:boolean) {
  return getDb().transaction(tx=>({
    review:hasReviewStore(tx),snapshot:snapshotRegistered && hasCustomerFacts(tx),
  }));
}
function ready(tx:AppTransaction,actor:CustomerActor) {
  const user = tx.select({role:users.role,status:users.status}).from(users).where(eq(users.id,actor.id)).get();
  if (user?.status !== "approved" || user.role !== actor.role) deny();
  if (!hasReviewStore(tx)) throw new TRPCError({code:"PRECONDITION_FAILED",message:"核对存储尚未启用"});
}
function fixed(tx:AppTransaction,actor:CustomerActor,source:VisitMaterialResultReference) {
  const {visit,assignments} = readVisitMaterialAccess(tx,source.visitId);
  if (!visit || visit.source === "deleted" || visit.customerGroupId !== source.customerGroupId ||
    !canEditGroupChild(actor,source.customerGroupId,tx) ||
    !canReadRawDataFor(actor,{creatorUserId:visit.creatorUserId,assignedUserIds:assignments.map(a=>a.userId)}) ||
    !canReviewVisitFor(actor,{creatorUserId:visit.creatorUserId,
      projectManagerUserIds:assignments.filter(a=>a.role==="project_manager").map(a=>a.userId)})) deny();
  const run = readFixedVisitMaterialRun(tx,source);
  const history = readVisitAnalysisSnapshotIn(tx,source.visitId,source.summaryId);
  const state = readVisitMaterialReview(tx,source.visitId,source.summaryId);
  if (!run || run.status !== "done" || run.resultId !== source.summaryId || !history || !state ||
    history.customerGroupId !== source.customerGroupId || history.materialVersion !== source.version) stale();
  return {history,taskVersion:run.taskVersion,reviewToken:materialReviewToken(source.summaryId,state.summaryRaw,state.confirmState)};
}
function authorized(tx:AppTransaction,actor:CustomerActor,id:string) {
  const row = reviewBy(tx,{id});
  // A fixed source has one shared review. Recheck the current reviewer's
  // permissions on every access; receipts remain scoped to their submitter.
  if (!row) deny();
  return {review:row.review,current:fixed(tx,actor,row.review.source)};
}
function present(review:FrozenReview,current:ReturnType<typeof fixed>) {
  const items = new Map(current.history.snapshot.candidates.map(c=>[c.id,c]));
  return {...review,stale:review.reviewToken !== current.reviewToken || review.taskVersion !== current.taskVersion ||
    review.analysisVersion !== current.history.analysisVersion,
    candidates:review.candidates.map(c=>{
      const item = items.get(review.identities[c.candidateKey]);
      if (!item) stale();
      return {...c,content:item.content,category:item.category,evidence:item.evidence};
    })};
}

export function prepareReview(actor:CustomerActor,source:VisitMaterialResultReference) {
  return getDb().transaction(tx=>{
    ready(tx,actor);
    const current = fixed(tx,actor,source);
    const sourceKey = fingerprint(source);
    const existing = reviewBy(tx,{sourceKey});
    if (existing) {
      return withOptions(tx,actor,existing.review,current);
    }
    const identities:Record<string,string> = {};
    const candidates = current.history.snapshot.candidates.map(item=>{
      const key = candidateKey(sourceKey,"customer",item.category,item.id);
      if (identities[key]) stale();
      identities[key] = item.id;
      return {candidateKey:key,kind:item.category==="commitment" ? "commitment" as const : "customer" as const,
        status:"pending" as const,conflict:!item.evidence};
    });
    const frozen:FrozenReview = {reviewId:randomUUID(),version:1,scope:"customer",customerGroupId:source.customerGroupId,
      visitId:source.visitId,source,reviewToken:current.reviewToken,taskVersion:current.taskVersion,
      analysisVersion:current.history.analysisVersion,candidates,identities};
    tx.insert(reviews).values({id:frozen.reviewId,sourceKey,actorId:actor.id,version:1,frozen,createdAt:Date.now()}).run();
    return withOptions(tx,actor,frozen,current);
  },{behavior:"immediate"});
}

function withOptions(tx:AppTransaction, actor:CustomerActor, review:FrozenReview, current:ReturnType<typeof fixed>) {
  const view=present(review,current);
  const context=view.stale ? null : adoptionContext(tx,actor,review);
  // Mask only the response. Frozen bindings and adoption must use the original values.
  return projectVisitContacts(review.visitId, {...view,archiveToken:context?.token,candidates:view.candidates.map(row=>({
    ...row,adoption:context?.available.get(row.candidateKey)?.kind,
  }))});
}

export function getReview(actor:CustomerActor,key:{reviewId:string}|{source:VisitMaterialResultReference}) {
  return getDb().transaction(tx=>{
    ready(tx,actor);
    if ("source" in key) {
      fixed(tx,actor,key.source);
      const found = reviewBy(tx,{sourceKey:fingerprint(key.source)});
      if (!found) return null;
      key = {reviewId:found.review.reviewId};
    }
    const {review,current} = authorized(tx,actor,key.reviewId);
    return withOptions(tx,actor,review,current);
  });
}
export function getReceipt(actor:CustomerActor,requestId:string,expectedHash?:string) {
  return getDb().transaction(tx=>{
    ready(tx,actor);
    const prior = receiptBy(tx,actor.id,requestId);
    if (!prior) return null;
    if ("submission" in prior.result) {
      authorizeSubmission(tx,actor,prior.result);
      if (expectedHash && expectedHash!==prior.requestHash) stale();
      return prior.result;
    }
    authorized(tx,actor,prior.reviewId);
    return prior.result;
  });
}

type Round = z.infer<typeof reviewRound>;
type Writer = (tx:AppTransaction,actor:CustomerActor,review:FrozenReview,items:Round["decisions"])=>ItemRef[];

// Only a bound, synchronous domain writer can accept items. No business writes for defer/reject.
export function commitRound(actor:CustomerActor,raw:Round,write?:Writer) {
  const input = reviewRound.parse(raw);
  const requestHash = fingerprint(input);
  return getDb().transaction(tx=>{
    ready(tx,actor);
    const prior = receiptBy(tx,actor.id,input.requestId);
    if (prior) {
      if ("submission" in prior.result) stale();
      authorized(tx,actor,prior.reviewId);
      if (prior.requestHash !== requestHash) stale();
      return {...prior.result,replay:true};
    }
    const {review,current} = authorized(tx,actor,input.reviewId);
    if (present(review,current).stale) stale();
    const plan = decideRound(review,input,[]);
    const selected = plan.decisions.filter(d=>d.decision==="adopt");
    const saved = selected.length && !write
      ? writeCustomerSelection(tx,actor,review,selected,input.expectedArchive) : null;
    const itemRefs = saved?.refs ?? (selected.length && write ? write(tx,actor,review,selected) : []);
    if (itemRefs.length !== selected.length || selected.some(d=>!itemRefs.some(r=>r.candidateKey===d.candidateKey))) stale();
    const receiptId = randomUUID();
    const result:Receipt = {receiptId,reviewId:review.reviewId,reviewVersion:plan.reviewVersion,
      requestId:input.requestId,customerGroupId:review.source.customerGroupId,visitId:review.visitId,
      projectId:null,itemRefs,remaining:plan.remaining};
    if (tx.update(reviews).set({version:plan.reviewVersion,
      ...(saved && saved.reviewToken!==review.reviewToken ? {frozen:{...review,reviewToken:saved.reviewToken}} : {}),
    }).where(and(eq(reviews.id,review.reviewId),
      eq(reviews.version,review.version))).run().changes !== 1) stale();
    tx.insert(receipts).values({id:receiptId,reviewId:review.reviewId,actorId:actor.id,
      requestId:input.requestId,requestHash,result,createdAt:Date.now()}).run();
    for (const d of plan.decisions) tx.insert(decisions).values({receiptId,reviewId:review.reviewId,
      revision:plan.reviewVersion,candidateKey:d.candidateKey,decision:d.decision,previousVersion:d.expectedVersion}).run();
    return {...result,replay:false};
  },{behavior:"immediate"});
}
