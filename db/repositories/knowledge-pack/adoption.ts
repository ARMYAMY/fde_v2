import { randomUUID } from "node:crypto";
import { reviews,receipts,decisions,hasReviewStore,receiptBy,type SubmittedReceipt } from "./reviews";
import { and, desc, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import type { Adoption } from "@contracts/knowledgePack";
import type { ProjectKnowledgeResult } from "@contracts/projectKnowledge";
import { auditLogs, customerGroups, customers, customerMasterProfiles, projects, users } from "@db/schema";
import { normalizeCustomerGroupName } from "@db/customerGroupIdentity";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { linkLegacyCustomerVisits } from "../customer/masterRead";
import { customerAssociationIn } from "../../../api/application/knowledge-pack/customerAssociation";
import { requireCustomerWrite } from "../../../api/services/customerPolicy";
import { canManageProject } from "../../../domain/project/access";
import { writeAudit } from "../../../api/repositories/projectWriteRepository";
import { fingerprint, requestFingerprint } from "../../../api/core/knowledge-pack/request";
import { insertInitialVisitMaterials } from "../customer/visitMaterials";
import { insertVisit } from "./visit";

export type Actor = { id: number; role: string; username: string; displayName?: string | null };

export function projectOptions(actor: Actor) {
  return getDb().select({
    id: projects.id, name: projects.name, customerGroupId: projects.customerGroupId,
    version: projects.version, background: projects.background, objective: projects.objective,
    scope: projects.scope, acceptance: projects.acceptance, currentSituation: projects.currentSituation,
  }).from(projects).where(actor.role === "admin" ? undefined : eq(projects.ownerUserId, actor.id))
    .orderBy(desc(projects.updatedAt)).all();
}

function conflict(message: string): never {
  throw new TRPCError({ code: "CONFLICT", message });
}
function forbidden(): never {
  throw new TRPCError({ code: "FORBIDDEN", message: "当前账号无法维护所选客户或项目" });
}

export function authorizeSubmission(tx:AppTransaction,actor:Pick<Actor,"id"|"role">,
  result:Pick<SubmittedReceipt,"customerGroupId"|"slug"|"projectId"|"visitId">) {
  const {customerGroupId,slug,projectId,visitId} = result;
  if (!customerGroupId || (!visitId && !projectId) || !!slug!==!!visitId) forbidden();
  if (visitId) {
    const visit=tx.select().from(customers).where(eq(customers.id,visitId)).get();
    if (!visit || visit.source==="deleted" || visit.slug!==slug ||
      visit.customerGroupId!==customerGroupId || !customerAssociationIn(tx)(actor,customerGroupId)) forbidden();
    requireCustomerWrite(tx,actor,visitId);
  }
  if (projectId) {
    const project=tx.select().from(projects).where(eq(projects.id,projectId)).get();
    if (!project || project.customerGroupId!==customerGroupId || !canManageProject(actor,project)) forbidden();
  }
}

function recordSubmission(tx:AppTransaction,actorId:number,requestId:string,requestHash:string,
  reviewId:string,materials:Adoption["materials"],saved:Pick<SubmittedReceipt,"customerGroupId"|"slug"|"projectId"|"visitId"|"projectVersion"|"itemRefs"|"fields"|"facts">,
  source:{sourceId:string;version:number;digest:string}|null) {
  const receiptId=randomUUID(), createdAt=Date.now();
  const {customerGroupId,visitId,projectId,fields,itemRefs}=saved;
  const candidateKeys=[...fields.map(key=>"customer-"+fingerprint({key})),...itemRefs.map(row=>row.candidateKey),
    ...saved.facts.map(row=>row.candidateKey)];
  const result:SubmittedReceipt={submission:true,...saved,requestId,reviewId,reviewVersion:2,receiptId};
  tx.insert(reviews).values({id:reviewId,actorId,version:2,createdAt,
    sourceKey:fingerprint({actorId,requestId,kind:"submission"}),
    frozen:{submission:true,reviewId,customerGroupId,visitId,projectId,digest:requestHash,materials,source,candidateKeys}}).run();
  tx.insert(receipts).values({id:receiptId,reviewId,actorId,requestId,requestHash,result,createdAt}).run();
  for (const candidateKey of candidateKeys) tx.insert(decisions).values({
    reviewId,receiptId,candidateKey,decision:"adopt",revision:2,
  }).run();
  return result;
}

export function commitAdoption(actor: Actor, input: Adoption, analyze: boolean,
  writeProject: (tx:AppTransaction, actor:Actor, input:Adoption, groupId:number)=>ProjectKnowledgeResult & {
    source:{sourceId:string;version:number;digest:string};
  },writeFacts:typeof import("../../../api/application/knowledge-pack/customerAdoption").writeVisitFacts,
  binding?:{reviewId:string;requestHash:string;validate:(tx:AppTransaction)=>void}) {
  const hash = binding?.requestHash ?? requestFingerprint(input);
  const action = "knowledge.adopt." + input.requestId;
  const { project, visit } = input;
  return getDb().transaction(tx => {
    const canAssociate = customerAssociationIn(tx);
    const account = tx.select().from(users).where(eq(users.id, actor.id)).get();
    if (!account || account.status !== "approved" || account.role !== actor.role) forbidden();
    // The immediate transaction serializes receipt lookup and all writes, even across processes.
    const durable=hasReviewStore(tx);
    const receipt=durable ? receiptBy(tx,actor.id,input.requestId) : null;
    if (receipt) {
      if (!("submission" in receipt.result)) conflict("请求号已用于另一份核对");
      authorizeSubmission(tx,actor,receipt.result);
      if (receipt.requestHash!==hash) conflict("这次提交已保存，请先核对原结果");
      return {...receipt.result,replay:true,analysisTaskId:null};
    }
    // Compatibility for submissions made before the coordinated #382 migration.
    const prior = tx.select().from(auditLogs).where(and(eq(auditLogs.actorUserId, actor.id),
      eq(auditLogs.action, action), eq(auditLogs.entityType, "knowledge_pack"))).get()?.afterJson;
    if (prior) {
      // Recheck the saved targets, including IDs allocated on the first submission.
      const groupId = Number(prior.groupId);
      const projectId = Number(prior.projectId) || null;
      const slug = typeof prior.slug === "string" ? prior.slug : null;
      const savedVisit = slug ? tx.select().from(customers).where(eq(customers.slug, slug)).get() : null;
      authorizeSubmission(tx,actor,{customerGroupId:groupId,slug,visitId:savedVisit?.id ?? null,projectId});
      if (prior.hash !== hash && prior.hash !== requestFingerprint(input, true))
        conflict("这次提交已保存，请先核对原结果");
      return { replay: true, customerGroupId: groupId, visitId: savedVisit?.id ?? null,
        projectId, slug, projectVersion:prior.projectVersion ?? null, itemRefs:Array.isArray(prior.itemRefs) ? prior.itemRefs : [], analysisTaskId: null };
    }
    if (input.materials) {
      if (!durable || !binding) conflict("受保护材料需要核对存储和有效授权");
      binding.validate(tx);
    }
    const target = project?.target;
    const existing = target?.kind === "existing"
      ? tx.select().from(projects).where(eq(projects.id, target.id)).get() : undefined;
    if (target?.kind === "existing" && (!existing || !canManageProject(actor, existing) ||
        existing.customerGroupId !== input.customerGroupId)) forbidden();
    let groupId = input.customerGroupId;
    if (groupId != null) {
      const group = tx.select().from(customerGroups).where(eq(customerGroups.id, groupId)).get();
      if (!group || ((visit || !existing) && !canAssociate(actor, groupId))) forbidden();
      if (visit && group.name !== visit.name) conflict("客户名称已更新，请重新选择");
    }
    if (existing && target?.kind === "existing" && existing.version !== target.version)
      conflict("项目已更新，请重新核对后采纳");
    if (visit && !groupId) {
      linkLegacyCustomerVisits(tx);
      const name = visit.name.trim();
      const normalizedName = normalizeCustomerGroupName(name);
      if (tx.select().from(customerGroups).where(eq(customerGroups.normalizedName, normalizedName)).get())
        conflict("已有同名客户，请选择已有客户");
      groupId = tx.insert(customerGroups).values({ name, normalizedName }).returning().get().id;
      tx.insert(customerMasterProfiles).values({
        customerGroupId: groupId, industry: visit.industry?.trim() || null, initialFollowerUserId: actor.id,
      }).run();
    }
    if (!groupId) forbidden();
    const slug = visit ? "pack-" + actor.id + "-" + input.requestId : null;
    const saved = visit && slug ? insertVisit(tx, actor, { ...visit, slug }, groupId, analyze) : null;
    if (saved && visit?.transcriptText) {
      insertInitialVisitMaterials(tx,{
        visitId:saved.customerId,content:visit.transcriptText,participants:visit.participants || null,
        requestHash:hash,
      });
    }
    const applied = project ? writeProject(tx,actor,input,groupId) : null;
    const projectId = applied?.projectId ?? null;
    const projectVersion = applied?.version ?? null;
    const itemRefs = applied?.itemRefs ?? [];
    const reviewId=binding?.reviewId ?? randomUUID();
    if (visit?.archive && !durable) conflict("累计入档尚未启用，请取消累计选择后重试");
    const facts=saved && visit?.archive && slug ? writeFacts(tx,actor,visit,groupId,saved.customerId,slug,reviewId) : [];
    const targetResult={facts,customerGroupId:groupId,visitId:saved?.customerId ?? null,
      projectId,slug,projectVersion,itemRefs,fields:Object.keys(visit?.data ?? {})};
    if (durable) recordSubmission(tx,actor.id,input.requestId,hash,reviewId,input.materials,targetResult,applied?.source ?? null);
    writeAudit(tx, actor.id, "knowledge_pack", saved?.customerId ?? projectId!, action, null,
      { hash, groupId, projectId, slug, fields: Object.keys(project?.changes ?? {}),
        projectVersion, itemRefs, source:applied?.source ?? null });
    return { replay: false, customerGroupId: groupId, visitId: saved?.customerId ?? null,
      projectId, slug, projectVersion, itemRefs, analysisTaskId: saved?.analysisTaskId ?? null };
  }, { behavior: "immediate" });
}
