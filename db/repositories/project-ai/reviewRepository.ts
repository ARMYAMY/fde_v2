import { and, eq, sql } from "drizzle-orm";
import type { ProjectAiCandidate } from "@contracts/projectMemoryAi";
import {
  backgroundJobs,
  evidenceLinks,
  projectAiCandidates,
  projectPlanItems,
  projects,
  projectTaskRequirementLinks,
} from "@db/schema";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import {
  assertReviewDeliveryAllowed,
  assertReviewPhaseExists,
  assertReviewRequirementsFound,
  checkReviewKeysAndResolvePhase,
  checkReviewRequirementKeys,
  indexReviewKeys,
  type ReviewDependencyItem,
} from "../../../domain/project-ai/reviewDependencies";
import {
  countReviewRequirements,
  createReviewEntities,
} from "./reviewEntities";

// Both preview and commit validate against the caller's transaction, in input order.
export function validateStoredReviewDependencies(
  tx: AppTransaction,
  projectId: number,
  items: readonly ReviewDependencyItem[],
  deliveryEnabled: boolean
) {
  const requireKey = indexReviewKeys(items);
  for (const item of items) {
    const phase = checkReviewKeysAndResolvePhase(item, requireKey);
    if (phase) {
      const phaseId =
        "taskId" in phase
          ? tx
              .select({ parentId: projectPlanItems.parentId })
              .from(projectPlanItems)
              .where(
                and(
                  eq(projectPlanItems.id, phase.taskId),
                  eq(projectPlanItems.projectId, projectId),
                  eq(projectPlanItems.itemType, "task")
                )
              )
              .get()?.parentId
          : phase.phaseId;
      const found =
        phaseId &&
        tx
          .select({ id: projectPlanItems.id })
          .from(projectPlanItems)
          .where(
            and(
              eq(projectPlanItems.id, phaseId),
              eq(projectPlanItems.projectId, projectId),
              eq(projectPlanItems.itemType, "phase")
            )
          )
          .get();
      assertReviewPhaseExists(Boolean(found));
    }
    const ids = checkReviewRequirementKeys(item.payload, requireKey);
    if (ids.length) {
      const found = countReviewRequirements(tx, projectId, ids);
      assertReviewRequirementsFound(ids.length, found);
    }
    if (item.payload.type === "delivery_draft")
      assertReviewDeliveryAllowed(item.payload, deliveryEnabled);
  }
}

type Project = typeof projects.$inferSelect;
type Acceptance = {
  expectedVersion: number;
  memoryRevision: number;
  actorId: number;
  candidateId: number;
  payload: ProjectAiCandidate;
  entityType: string;
  entityId: number;
  title: string;
  projectPatch?: Partial<
    Pick<Project, "background" | "objective" | "scope" | "currentSituation">
  >;
  batchKey?: string | null;
};

function acceptanceChange(project: Project, input: Acceptance) {
  return {
    project: {
      ...project,
      version: input.expectedVersion,
      memoryRevision: input.memoryRevision,
    },
    actorId: input.actorId,
    entityType: input.entityType,
    entityId: input.entityId,
    action: `${input.entityType}.ai_candidate_accepted`,
    eventType: ["requirement", "decision"].includes(input.entityType)
      ? input.entityType
      : "project_state",
    title: input.title,
    summary: "AI建议已经审核，原文证据请在来源资料中查看。",
    batchKey: input.batchKey,
    uniqueKey: `project-ai-candidate:${input.candidateId}:accepted`,
    beforeJson: { candidateId: input.candidateId },
    afterJson: { sourceDocumentId: input.payload.sourceDocumentId },
    auditSource: "ai_accept" as const,
    projectPatch: input.projectPatch,
  };
}

type WriteChange = (
  tx: AppTransaction,
  change: ReturnType<typeof acceptanceChange>
) => number;

function createReviewTx(
  tx: AppTransaction,
  project: Project,
  writeChange: WriteChange,
  summaryPromptVersion: string
) {
  return {
    ...createReviewEntities(tx, project.id),

    addEvidence(
      entityType: "requirement" | "decision",
      entityId: number,
      sourceId: number,
      actorId: number
    ) {
      tx.insert(evidenceLinks)
        .values({
          projectId: project.id,
          entityType,
          entityId,
          sourceDocumentId: sourceId,
          createdBy: actorId,
        })
        .onConflictDoNothing()
        .run();
    },

    recordAcceptance(input: Acceptance) {
      return writeChange(tx, acceptanceChange(project, input));
    },

    markAccepted(input: {
      candidate: { id: number; version: number };
      payload: ProjectAiCandidate;
      targetMode?: "draft" | "confirm";
      actorId: number;
      entityType: string;
      entityId: number;
    }) {
      const { candidate, payload } = input;
      const updated = tx
        .update(projectAiCandidates)
        .set({
          status: "accepted",
          targetMode: input.targetMode ?? "confirm",
          payloadJson: { ...payload },
          evidenceQuote: payload.evidenceQuote,
          evidenceLocatorJson: { ...payload.evidenceLocator },
          acceptedEntityType: input.entityType,
          acceptedEntityId: input.entityId,
          operationType: payload.operation ?? "create",
          targetEntityType: payload.targetEntityType ?? null,
          targetEntityId: payload.targetEntityId ?? null,
          candidateKey: payload.candidateKey ?? null,
          dependencyKeysJson: payload.dependsOnKeys ?? [],
          reviewedBy: input.actorId,
          reviewedAt: new Date(),
          version: sql`${projectAiCandidates.version} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(projectAiCandidates.id, candidate.id),
            eq(projectAiCandidates.status, "pending"),
            eq(projectAiCandidates.version, candidate.version)
          )
        )
        .run();
      if (updated.changes !== 1) throw new Error("候选已被其他人处理");
    },

    linkTaskRequirement(
      taskId: number,
      requirementId: number,
      actorId: number
    ) {
      tx.insert(projectTaskRequirementLinks)
        .values({
          projectId: project.id,
          taskId,
          requirementId,
          createdBy: actorId,
        })
        .onConflictDoNothing()
        .run();
    },

    enqueueSummary(memoryRevision: number, actorId: number) {
      tx.insert(backgroundJobs)
        .values({
          jobType: "project_summary_generate",
          businessKey: `project-summary:${project.id}:${memoryRevision}:${summaryPromptVersion}`,
          payloadJson: { projectId: project.id, memoryRevision },
          createdBy: actorId,
        })
        .onConflictDoNothing()
        .run();
    },

    validateDependencies(
      items: readonly ReviewDependencyItem[],
      deliveryEnabled: boolean
    ) {
      validateStoredReviewDependencies(tx, project.id, items, deliveryEnabled);
    },
  };
}

export type ReviewTx = ReturnType<typeof createReviewTx>;
export type RunReviewTransaction = <
  T extends { nextRevision: number; then?: never },
>(
  review: (tx: ReviewTx) => T
) => T;

export function reviewTransactionFor(
  project: Project,
  writeChange: WriteChange,
  summaryPromptVersion: string
): RunReviewTransaction {
  return review =>
    getDb().transaction(tx => {
      const result = review(
        createReviewTx(tx, project, writeChange, summaryPromptVersion)
      );
      if ("then" in result && typeof result.then === "function")
        throw new TypeError("项目候选审核事务必须同步完成");
      return result;
    });
}
