import { TRPCError } from "@trpc/server";
import { projectKnowledgeSchema, type KnowledgeItem, type ProjectKnowledgeInput, type ProjectKnowledgeResult,
  type ProjectItemRef } from "@contracts/projectKnowledge";
import { projectKnowledgeStore, type ProjectKnowledgeStore } from "@db/repositories/project/projectKnowledge";
import type { AppTransaction } from "../../queries/connection";
import { canEditProject, canManageProject, type ProjectActor } from "../../../domain/project/access";
import { invalidSelection, overviewFields } from "../../../domain/project/projectKnowledge";
import { assertProjectMemoryWriteEnabled, assertProjectPlanEnabled, assertProjectSpaceEnabled } from "../../services/featureFlags";
import { claimOriginals, type PreparedOriginals } from "./knowledgeOriginals";
import type { VerifiedReservation } from "@db/repositories/project/insertProject";
import { applyKnowledgeItems, type KnowledgeContext } from "./knowledgeItems";

function forbidden(): never {
  throw new TRPCError({ code: "FORBIDDEN", message: "当前账号无法采纳到所选客户或项目" });
}

function conflict(): never {
  throw new TRPCError({ code: "CONFLICT", message: "项目或采纳记录已更新，请先查询回执并重新核对" });
}

function resolveProject(store: ProjectKnowledgeStore, actor: ProjectActor, input: ProjectKnowledgeInput,
  reservation?: VerifiedReservation) {
  const { target, customerGroupId } = input;
  if (target.kind === "new") {
    if (!store.canAssociate(actor, customerGroupId)) forbidden();
    if (store.hasName(customerGroupId, target.name)) conflict();
    return store.create(actor, customerGroupId, target.name, reservation);
  }
  const project = store.access.getReadableProject(actor, target.id);
  if (!project || project.customerGroupId !== customerGroupId || !canManageProject(actor, project)) forbidden();
  if (project.version !== target.version) conflict();
  return project;
}

// #374 owns getReceipt, fixed source/decision authorization, request hashing and
// the only IMMEDIATE transaction. A failed write always escapes this function.
export function applyProjectKnowledgeIn(
  tx: AppTransaction, session: ProjectActor, raw: ProjectKnowledgeInput, prepared?: PreparedOriginals
): ProjectKnowledgeResult {
  assertProjectSpaceEnabled();
  assertProjectMemoryWriteEnabled();
  const parsed = projectKnowledgeSchema.safeParse(raw);
  if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: "请核对项目采纳字段与来源" });
  const input = parsed.data;
  const error = invalidSelection(input);
  if (error) throw new TRPCError({ code: "BAD_REQUEST", message: error });
  if (input.items.some(i => i.kind === "task")) assertProjectPlanEnabled();

  const store = projectKnowledgeStore(tx);
  const account = store.access.getAccount(session.id);
  if (account?.status !== "approved" || account.mustChangePassword) forbidden();
  const actor = { id: account.id, role: account.role };
  const batchKey = "knowledge:" + actor.id + ":" + input.requestId;
  if (store.hasBatch(batchKey)) conflict();
  const originals = claimOriginals(tx, actor, input, prepared);
  let project = resolveProject(store, actor, input, originals?.reservation);
  const projectId = project.id;
  if (!canEditProject(actor, project, store.access.getMembership(projectId, actor.id) ?? null)) forbidden();

  const itemRefs: ProjectItemRef[] = [];
  const ctx: KnowledgeContext = {
    projectId, store, actor,
    record(keys, change) {
      const revision = store.record({
        ...change, project, actorId: actor.id, batchKey, auditSource: "ai_accept",
        uniqueKey: JSON.stringify(["knowledge", input.reviewId, ...keys]),
        metadata: { reviewId: input.reviewId, candidateKeys: keys },
      });
      const updated = store.access.getReadableProject(actor, projectId);
      if (!updated || updated.version !== project.version + 1 || updated.memoryRevision !== revision) conflict();
      project = updated;
    },
  };

  const fields = overviewFields(input);
  const changed = fields.filter(field => project[field] !== input.changes[field]);
  if (changed.length) {
    const patch = Object.fromEntries(changed.map(field => [field, input.changes[field]]));
    ctx.record(changed.map(field => input.changeRefs![field]!.candidateKey), {
      action: "project.updated", entityType: "project", entityId: projectId,
      eventType: "project_state", title: "采纳项目概览", projectPatch: patch,
      beforeJson: Object.fromEntries(changed.map(field => [field, project[field]])),
      afterJson: patch,
    });
  }
  for (const field of fields) itemRefs.push({
    candidateKey: input.changeRefs![field]!.candidateKey, kind: "project", id: projectId,
    field, version: project.version,
  });
  applyKnowledgeItems(ctx, input.items.filter((item): item is KnowledgeItem => item.kind !== "source_document"), itemRefs);
  if (originals) {
    const version = originals.register(projectId, project.version, itemRefs);
    const updated = store.access.getReadableProject(actor, projectId);
    if (!updated || updated.version !== version) conflict();
    project = updated;
  }
  return { projectId, slug: null, version: project.version, memoryRevision: project.memoryRevision, itemRefs };
}
