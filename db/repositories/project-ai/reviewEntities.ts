import { TRPCError } from "@trpc/server";
import { readTaskCollaborators, validateTaskPeople } from "../project-plan/taskPeople";
import { readRiskCollaborators, validateRiskPeople } from "../project-risk/riskPeople";
import { and, isNull, desc, eq, inArray, like, sql } from "drizzle-orm";
import {
  decisionOptions,
  decisions,
  deliveryArtifacts,
  deliveryRequirementLinks,
  deliveryVersions,
  projectPlanItems,
  projectProgressUpdates,
  projectRisks,
  projectStakeholders,
  requirementRevisions,
  requirements,
} from "@db/schema";
import type { AppTransaction } from "../../../api/queries/connection";

type RequirementFields = Pick<
  typeof requirements.$inferSelect,
  "title" | "customerStatement" | "businessValue" | "priority"
>;
type DecisionFields = Pick<
  typeof decisions.$inferSelect,
  "title" | "problem" | "finalChoice" | "rationale"
>;
type Confirmation = Pick<
  typeof requirements.$inferSelect,
  "status" | "confirmationNote" | "confirmedBy"
>;
type PhaseFields = Pick<
  typeof projectPlanItems.$inferSelect,
  | "title"
  | "description"
  | "plannedStartDate"
  | "plannedEndDate"
  | "expectedOutcome"
>;
type TaskFields = PhaseFields &
  Pick<
    typeof projectPlanItems.$inferSelect,
    | "parentId"
    | "ownerUserId"
    | "assignedBy"
    | "assignedAt"
    | "priority"
    | "dependencyNote"
  >;
type NewPlanItem = { createdBy: number } & (
  | (PhaseFields & { itemType: "phase" })
  | (Omit<TaskFields, "assignedAt"> & { itemType: "task" })
);
type RiskFields = Pick<
  typeof projectRisks.$inferSelect,
  | "description"
  | "impact"
  | "likelihood"
  | "mitigation"
  | "ownerUserId"
  | "sourceDocumentId"
>;
type StakeholderFields = Pick<
  typeof projectStakeholders.$inferSelect,
  | "name"
  | "title"
  | "projectRole"
  | "concerns"
  | "influence"
  | "attitude"
  | "sourceDocumentId"
>;

function nextCode(
  tx: AppTransaction,
  table:
    | typeof requirements
    | typeof decisions
    | typeof projectRisks
    | typeof projectPlanItems,
  projectId: number,
  prefix: string
) {
  const row = tx
    .select({ code: table.code })
    .from(table)
    .where(and(eq(table.projectId, projectId), like(table.code, `${prefix}-%`)))
    .orderBy(desc(table.code))
    .limit(1)
    .get() as { code: string } | undefined;
  const value = row
    ? Number.parseInt(row.code.slice(prefix.length + 1), 10) + 1
    : 1;
  return `${prefix}-${String(Number.isFinite(value) ? value : 1).padStart(3, "0")}`;
}

export function countReviewRequirements(
  tx: AppTransaction,
  projectId: number,
  ids: number[]
) {
  return tx
    .select({ id: requirements.id })
    .from(requirements)
    .where(
      and(isNull(requirements.deletedAt), eq(requirements.projectId, projectId), inArray(requirements.id, ids))
    )
    .all().length;
}

export function createReviewEntities(tx: AppTransaction, projectId: number) {
  return {
    findRequirement(id: number) {
      return tx
        .select()
        .from(requirements)
        .where(
          and(isNull(requirements.deletedAt), eq(requirements.id, id), eq(requirements.projectId, projectId))
        )
        .get();
    },
    createRequirement(
      fields: RequirementFields & Confirmation & { createdBy: number }
    ) {
      return tx
        .insert(requirements)
        .values({
          projectId,
          code: nextCode(tx, requirements, projectId, "REQ"),
          ...fields,
          confirmedAt: fields.confirmedBy === null ? null : new Date(),
        })
        .returning()
        .get();
    },
    updateRequirement(id: number, fields: RequirementFields) {
      return tx
        .update(requirements)
        .set({
          ...fields,
          version: sql`${requirements.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(requirements.id, id))
        .returning()
        .get();
    },
    addRequirementRevision(
      fields: Pick<
        typeof requirementRevisions.$inferSelect,
        | "requirementId"
        | "revision"
        | "beforeJson"
        | "afterJson"
        | "changeReason"
        | "changedBy"
      >
    ): void {
      tx.insert(requirementRevisions).values(fields).run();
    },

    findDecision(id: number) {
      return tx
        .select()
        .from(decisions)
        .where(and(eq(decisions.id, id), eq(decisions.projectId, projectId)))
        .get();
    },
    createDecision(
      fields: DecisionFields & Confirmation & { createdBy: number }
    ) {
      return tx
        .insert(decisions)
        .values({
          projectId,
          code: nextCode(tx, decisions, projectId, "DEC"),
          ...fields,
          confirmedAt: fields.confirmedBy === null ? null : new Date(),
        })
        .returning()
        .get();
    },
    updateDecision(id: number, fields: DecisionFields) {
      return tx
        .update(decisions)
        .set({
          ...fields,
          version: sql`${decisions.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(decisions.id, id))
        .returning()
        .get();
    },
    clearDecisionOptions(decisionId: number): void {
      tx.delete(decisionOptions)
        .where(eq(decisionOptions.decisionId, decisionId))
        .run();
    },
    addDecisionOption(
      fields: Pick<
        typeof decisionOptions.$inferSelect,
        "decisionId" | "title" | "pros" | "cons" | "rejectionReason"
      >
    ): void {
      tx.insert(decisionOptions).values(fields).run();
    },

    findPlanItem(id: number, itemType: "phase" | "task") {
      return tx
        .select()
        .from(projectPlanItems)
        .where(
          and(
            isNull(projectPlanItems.deletedAt),
            eq(projectPlanItems.id, id),
            eq(projectPlanItems.projectId, projectId),
            eq(projectPlanItems.itemType, itemType)
          )
        )
        .get();
    },
    createPlanItem(fields: NewPlanItem) {
      if (fields.itemType === "task")
        validateTaskPeople(tx, projectId, fields.ownerUserId ?? null, []);
      const code = nextCode(
        tx,
        projectPlanItems,
        projectId,
        fields.itemType === "phase" ? "PHASE" : "TASK"
      );
      return tx
        .insert(projectPlanItems)
        .values({
          projectId,
          code,
          ...fields,
          ...(fields.itemType === "task"
            ? { assignedAt: fields.ownerUserId ? new Date() : null }
            : {}),
        })
        .returning()
        .get();
    },
    updatePlanItem(id: number, fields: PhaseFields | TaskFields) {
      if ("ownerUserId" in fields) {
        const collaboratorIds = readTaskCollaborators(tx, projectId)
          .filter(person => person.taskId === id).map(person => person.userId);
        validateTaskPeople(tx, projectId, fields.ownerUserId ?? null, collaboratorIds);
      }
      return tx
        .update(projectPlanItems)
        .set({
          ...fields,
          version: sql`${projectPlanItems.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(projectPlanItems.id, id))
        .returning()
        .get();
    },

    addProgress(
      fields: Pick<
        typeof projectProgressUpdates.$inferSelect,
        | "title"
        | "completedItems"
        | "inProgressItems"
        | "blockers"
        | "nextSteps"
        | "occurredAt"
        | "sourceDocumentId"
        | "origin"
        | "createdBy"
      >
    ) {
      return tx
        .insert(projectProgressUpdates)
        .values({ projectId, ...fields })
        .returning()
        .get();
    },
    findRisk(id: number) {
      return tx
        .select()
        .from(projectRisks)
        .where(
          and(eq(projectRisks.id, id), eq(projectRisks.projectId, projectId), isNull(projectRisks.deletedAt))
        )
        .get();
    },
    createRisk(fields: RiskFields & { createdBy: number }) {
      validateRiskPeople(tx, projectId, fields.ownerUserId, []);
      return tx
        .insert(projectRisks)
        .values({
          projectId,
          code: nextCode(tx, projectRisks, projectId, "RISK"),
          ...fields,
        })
        .returning()
        .get();
    },
    updateRisk(id: number, fields: RiskFields) {
      const previous = tx.select().from(projectRisks)
        .where(and(eq(projectRisks.id, id), eq(projectRisks.projectId, projectId), isNull(projectRisks.deletedAt))).get();
      if (!previous) throw new TRPCError({ code: "NOT_FOUND", message: "风险不存在或已删除" });
      const collaboratorIds = readRiskCollaborators(tx, projectId)
        .filter(person => person.riskId === id).map(person => person.userId);
      // AI review does not edit the collaborator roster: a conflicting role must be resolved
      // through the atomic personnel editor instead of silently dropping another assignment.
      validateRiskPeople(tx, projectId, fields.ownerUserId, collaboratorIds,
        previous ? { ownerUserId: previous.ownerUserId, collaboratorIds } : undefined);
      return tx
        .update(projectRisks)
        .set({
          ...fields,
          version: sql`${projectRisks.version} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(projectRisks.id, id), eq(projectRisks.projectId, projectId), isNull(projectRisks.deletedAt)))
        .returning()
        .get();
    },

    findStakeholder(id: number) {
      return tx
        .select()
        .from(projectStakeholders)
        .where(
          and(
            eq(projectStakeholders.id, id),
            eq(projectStakeholders.projectId, projectId)
          )
        )
        .get();
    },
    createStakeholder(fields: StakeholderFields & { createdBy: number }) {
      return tx
        .insert(projectStakeholders)
        .values({ projectId, ...fields })
        .returning()
        .get();
    },
    updateStakeholder(id: number, fields: StakeholderFields) {
      return tx
        .update(projectStakeholders)
        .set({
          ...fields,
          version: sql`${projectStakeholders.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(projectStakeholders.id, id))
        .returning()
        .get();
    },

    createDeliveryVersion(
      fields: Pick<
        typeof deliveryVersions.$inferSelect,
        | "versionNo"
        | "name"
        | "scope"
        | "status"
        | "plannedReleaseDate"
        | "knownIssues"
        | "createdBy"
      >
    ) {
      return tx
        .insert(deliveryVersions)
        .values({ projectId, ...fields })
        .returning()
        .get();
    },
    addDeliveryArtifact(
      fields: Pick<
        typeof deliveryArtifacts.$inferSelect,
        | "deliveryVersionId"
        | "artifactType"
        | "name"
        | "externalUrl"
        | "description"
        | "createdBy"
      >
    ): void {
      tx.insert(deliveryArtifacts).values(fields).run();
    },
    countRequirements(ids: number[]) {
      return countReviewRequirements(tx, projectId, ids);
    },
    addDeliveryRequirement(
      deliveryVersionId: number,
      requirementId: number,
      createdBy: number
    ): void {
      tx.insert(deliveryRequirementLinks)
        .values({ projectId, deliveryVersionId, requirementId, createdBy })
        .onConflictDoNothing()
        .run();
    },
  };
}

export type ReviewEntities = ReturnType<typeof createReviewEntities>;
