import { validatedPlanDates } from "../project/planDates";
import type { ProjectAiCandidate } from "@contracts/projectMemoryAi";
import type { ReviewEntities } from "../../../db/repositories/project-ai/reviewEntities";
import { assertReviewDeliveryAllowed } from "../../../domain/project-ai/reviewDependencies";

export type ReviewedEntityInput = {
  project: { id: number };
  actorId: number;
  payload: ProjectAiCandidate;
  targetMode?: "draft" | "confirm";
  phaseId?: number;
  ownerUserId?: number | null;
  deliveryRequirementIds?: number[];
};

export type ReviewedEntityResult = {
  entityType: string;
  entityId: number;
  title: string;
  projectPatch?: Pick<
    Extract<ProjectAiCandidate, { type: "project_profile" }>,
    "background" | "objective" | "scope" | "currentSituation"
  >;
};

function requirementFields(record: {
  title: string;
  customerStatement: string | null;
  businessValue: string | null;
  priority: string;
}) {
  const { title, customerStatement, businessValue, priority } = record;
  return { title, customerStatement, businessValue, priority };
}

function confirmationFields(confirmed: boolean, actorId: number) {
  return {
    status: confirmed ? "confirmed" : "proposed",
    confirmationNote: confirmed ? "由项目负责人确认AI候选" : null,
    confirmedBy: confirmed ? actorId : null,
  };
}

export function writeReviewedEntity(
  tx: ReviewEntities,
  input: ReviewedEntityInput,
  deliveryEnabled: boolean
): ReviewedEntityResult {
  const { payload, actorId } = input;
  const updating = (payload.operation ?? "create") !== "create";
  const targetId = updating ? payload.targetEntityId : undefined;

  switch (payload.type) {
    case "project_profile": {
      const { background, objective, scope, currentSituation } = payload;
      return {
        entityType: "project",
        entityId: input.project.id,
        title: "更新项目概览",
        projectPatch: { background, objective, scope, currentSituation },
      };
    }
    case "requirement": {
      const confirmed = input.targetMode === "confirm";
      const existing = targetId ? tx.findRequirement(targetId) : undefined;
      if (updating && !existing)
        throw new Error("要更新的需求不存在，请重新分析或改为新建");
      const fields = requirementFields(payload);
      const row = existing
        ? tx.updateRequirement(existing.id, fields)
        : tx.createRequirement({
            ...fields,
            ...confirmationFields(confirmed, actorId),
            createdBy: actorId,
          });
      if (existing) {
        tx.addRequirementRevision({
          requirementId: existing.id,
          revision: existing.version + 1,
          beforeJson: requirementFields(existing),
          afterJson: requirementFields(row),
          changeReason: "负责人确认AI增量更新",
          changedBy: actorId,
        });
      }
      return {
        entityType: "requirement",
        entityId: row.id,
        title: `${existing ? "更新" : confirmed ? "确认" : "保存"}需求：${row.code} ${row.title}`,
      };
    }
    case "decision": {
      const confirmed = input.targetMode === "confirm";
      const existing = targetId ? tx.findDecision(targetId) : undefined;
      if (updating && !existing)
        throw new Error("要更新的决策不存在，请重新分析或改为新建");
      if (existing && existing.status !== "proposed")
        throw new Error("已确认决策不能被AI直接覆盖，请新建替代决策或补充证据");
      const { title, problem, finalChoice, rationale } = payload;
      const fields = { title, problem, finalChoice, rationale };
      const row = existing
        ? tx.updateDecision(existing.id, fields)
        : tx.createDecision({
            ...fields,
            ...confirmationFields(confirmed, actorId),
            createdBy: actorId,
          });
      if (existing) tx.clearDecisionOptions(existing.id);
      for (const option of payload.options) {
        tx.addDecisionOption({
          decisionId: row.id,
          title: option.title,
          pros: option.pros,
          cons: option.cons,
          rejectionReason: option.rejectionReason,
        });
      }
      return {
        entityType: "decision",
        entityId: row.id,
        title: `${existing ? "更新" : confirmed ? "确认" : "保存"}决策：${row.code} ${row.title}`,
      };
    }
    case "plan_phase": {
      const existing = targetId
        ? tx.findPlanItem(targetId, "phase")
        : undefined;
      if (updating && !existing)
        throw new Error("要更新的项目阶段不存在，请重新分析或改为新建");
      const {
        title,
        description,
        plannedStartDate,
        plannedEndDate,
        expectedOutcome,
      } = payload;
      const fields = {
        title,
        description,
        ...validatedPlanDates({ plannedStartDate, plannedEndDate }, existing),
        expectedOutcome,
      };
      const row = existing
        ? tx.updatePlanItem(existing.id, fields)
        : tx.createPlanItem({
            itemType: "phase",
            ...fields,
            createdBy: actorId,
          });
      return {
        entityType: "project_phase",
        entityId: row.id,
        title: `${existing ? "更新" : "创建"}项目阶段：${row.code} ${row.title}`,
      };
    }
    case "action_item": {
      const existing = targetId ? tx.findPlanItem(targetId, "task") : undefined;
      if (updating && !existing)
        throw new Error("要更新的项目任务不存在，请重新分析或改为新建");
      const parentId = input.phaseId ?? existing?.parentId ?? undefined;
      if (!parentId) throw new Error("行动项确认时必须选择项目阶段");
      if (!tx.findPlanItem(parentId, "phase"))
        throw new Error("所选项目阶段不存在");
      const fields = {
        parentId,
        title: payload.title,
        description: payload.description,
        ownerUserId: input.ownerUserId ?? existing?.ownerUserId ?? null,
        assignedBy: input.ownerUserId
          ? actorId
          : (existing?.assignedBy ?? null),
        priority: payload.priority,
        ...validatedPlanDates({ plannedStartDate: payload.plannedStartDate, plannedEndDate: payload.dueDate }, existing),
        expectedOutcome: payload.expectedOutcome ?? null,
        dependencyNote: payload.dependencyNote ?? null,
      };
      const row = existing
        ? tx.updatePlanItem(existing.id, {
            ...fields,
            assignedAt: input.ownerUserId ? new Date() : existing.assignedAt,
          })
        : tx.createPlanItem({
            itemType: "task",
            ...fields,
            createdBy: actorId,
          });
      return {
        entityType: "project_task",
        entityId: row.id,
        title: `${existing ? "更新" : "创建"}任务：${row.code} ${row.title}`,
      };
    }
    case "progress_update": {
      const row = tx.addProgress({
        title: payload.title,
        completedItems: payload.completedItems,
        inProgressItems: payload.inProgressItems,
        blockers: payload.blockers,
        nextSteps: payload.nextSteps,
        occurredAt: payload.occurredAt
          ? new Date(payload.occurredAt)
          : new Date(),
        sourceDocumentId: payload.sourceDocumentId,
        origin: "ai_confirmed",
        createdBy: actorId,
      });
      return {
        entityType: "project_progress",
        entityId: row.id,
        title: `记录项目进展：${row.title}`,
      };
    }
    case "risk": {
      const existing = targetId ? tx.findRisk(targetId) : undefined;
      if (updating && !existing)
        throw new Error("要更新的风险不存在，请重新分析或改为新建");
      const fields = {
        description: payload.description,
        impact: payload.impact,
        likelihood: payload.likelihood,
        mitigation: payload.mitigation,
        ownerUserId: input.ownerUserId ?? existing?.ownerUserId ?? null,
        sourceDocumentId: payload.sourceDocumentId,
      };
      const row = existing
        ? tx.updateRisk(existing.id, fields)
        : tx.createRisk({ ...fields, createdBy: actorId });
      return {
        entityType: "risk",
        entityId: row.id,
        title: `${existing ? "更新" : "确认"}风险：${row.code} ${row.description.slice(0, 80)}`,
      };
    }
    case "stakeholder": {
      const existing = targetId ? tx.findStakeholder(targetId) : undefined;
      if (updating && !existing)
        throw new Error("要更新的关键人不存在，请重新分析或改为新建");
      const {
        name,
        title,
        projectRole,
        concerns,
        influence,
        attitude,
        sourceDocumentId,
      } = payload;
      const fields = {
        name,
        title,
        projectRole,
        concerns,
        influence,
        attitude,
        sourceDocumentId,
      };
      const row = existing
        ? tx.updateStakeholder(existing.id, fields)
        : tx.createStakeholder({ ...fields, createdBy: actorId });
      return {
        entityType: "stakeholder",
        entityId: row.id,
        title: `${existing ? "更新" : "确认"}关键人：${row.name}`,
      };
    }
    case "delivery_draft": {
      assertReviewDeliveryAllowed(payload, deliveryEnabled);
      const row = tx.createDeliveryVersion({
        versionNo: payload.versionNo,
        name: payload.name,
        scope: payload.scope,
        status: "draft",
        plannedReleaseDate: payload.plannedReleaseDate,
        knownIssues: payload.knownIssues,
        createdBy: actorId,
      });
      for (const artifact of payload.artifacts) {
        tx.addDeliveryArtifact({
          deliveryVersionId: row.id,
          artifactType: artifact.artifactType,
          name: artifact.name,
          externalUrl: artifact.externalUrl,
          description: artifact.description,
          createdBy: actorId,
        });
      }
      const requirementIds = [
        ...new Set(
          input.deliveryRequirementIds ?? payload.requirementIds ?? []
        ),
      ];
      if (requirementIds.length) {
        if (tx.countRequirements(requirementIds) !== requirementIds.length)
          throw new Error("部分交付需求不存在或不属于当前项目");
        for (const requirementId of requirementIds)
          tx.addDeliveryRequirement(row.id, requirementId, actorId);
      }
      return {
        entityType: "delivery_version",
        entityId: row.id,
        title: `创建AI交付草稿：${row.versionNo} ${row.name}`,
      };
    }
  }
}
