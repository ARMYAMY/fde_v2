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
import { requestFingerprint } from "../../../api/core/knowledge-pack/request";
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

export function commitAdoption(actor: Actor, input: Adoption, analyze: boolean,
  writeProject: (tx:AppTransaction, actor:Actor, input:Adoption, groupId:number)=>ProjectKnowledgeResult & {
    source:{sourceId:string;version:number;digest:string};
  }) {
  const hash = requestFingerprint(input);
  const action = "knowledge.adopt." + input.requestId;
  const { project, visit } = input;
  return getDb().transaction(tx => {
    const canAssociate = customerAssociationIn(tx);
    const account = tx.select().from(users).where(eq(users.id, actor.id)).get();
    if (!account || account.status !== "approved" || account.role !== actor.role) forbidden();
    // The immediate transaction serializes receipt lookup and all writes, even across processes.
    const prior = tx.select().from(auditLogs).where(and(eq(auditLogs.actorUserId, actor.id),
      eq(auditLogs.action, action), eq(auditLogs.entityType, "knowledge_pack"))).get()?.afterJson;
    if (prior) {
      // Recheck the saved targets, including IDs allocated on the first submission.
      const groupId = Number(prior.groupId);
      const projectId = Number(prior.projectId) || null;
      const slug = typeof prior.slug === "string" ? prior.slug : null;
      const savedVisit = slug ? tx.select().from(customers).where(eq(customers.slug, slug)).get() : null;
      if (!groupId || (!slug && !projectId)) forbidden();
      if (slug && (!savedVisit || savedVisit.customerGroupId !== groupId ||
        !canAssociate(actor, groupId))) forbidden();
      if (savedVisit) requireCustomerWrite(tx, actor, savedVisit.id);
      if (projectId) {
        const savedProject = tx.select().from(projects).where(eq(projects.id, projectId)).get();
        if (!savedProject || savedProject.customerGroupId !== groupId || !canManageProject(actor, savedProject)) forbidden();
      }
      if (prior.hash !== hash && prior.hash !== requestFingerprint(input, true))
        conflict("这次提交已保存，请先核对原结果");
      return { replay: true, customerGroupId: groupId, visitId: savedVisit?.id ?? null,
        projectId, slug, projectVersion:prior.projectVersion ?? null, itemRefs:prior.itemRefs ?? [], analysisTaskId: null };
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
    writeAudit(tx, actor.id, "knowledge_pack", saved?.customerId ?? projectId!, action, null,
      { hash, groupId, projectId, slug, fields: Object.keys(project?.changes ?? {}),
        projectVersion, itemRefs, source:applied?.source ?? null });
    return { replay: false, customerGroupId: groupId, visitId: saved?.customerId ?? null,
      projectId, slug, projectVersion, itemRefs, analysisTaskId: saved?.analysisTaskId ?? null };
  }, { behavior: "immediate" });
}
