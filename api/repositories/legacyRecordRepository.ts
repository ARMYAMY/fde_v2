import { and, desc, eq, sql } from "drizzle-orm";
import {
  actionItems,
  customers,
  legacyRecordAssignments,
  milestones,
  projects,
  projectSourceLinks,
  transcripts,
  visitBriefs,
  visitSummaries,
  weeklyProgress,
} from "@db/schema";
import type { LegacySourceType } from "@contracts/legacyRecords";
import { getDb } from "../queries/connection";
import { projectScope } from "./projectRepository";
import type { ProjectActor } from "../services/projectPolicy";

export type LegacySourceIdentity = {
  sourceType: LegacySourceType;
  sourceId: number;
  customerGroupId: number;
  visitId: number | null;
  assignmentMode: "multi" | "single";
};

export async function resolveLegacySource(
  sourceType: LegacySourceType,
  sourceId: number
): Promise<LegacySourceIdentity | null> {
  const db = getDb();
  if (sourceType === "visit") {
    const rows = await db
      .select({ customerGroupId: customers.customerGroupId })
      .from(customers)
      .where(eq(customers.id, sourceId))
      .limit(1);
    return rows[0]?.customerGroupId
      ? { sourceType, sourceId, customerGroupId: rows[0].customerGroupId, visitId: sourceId, assignmentMode: "multi" }
      : null;
  }
  if (sourceType === "transcript") {
    const rows = await db
      .select({ customerGroupId: customers.customerGroupId, visitId: customers.id })
      .from(transcripts)
      .innerJoin(customers, eq(customers.id, transcripts.customerId))
      .where(eq(transcripts.id, sourceId))
      .limit(1);
    return rows[0]?.customerGroupId
      ? { sourceType, sourceId, customerGroupId: rows[0].customerGroupId, visitId: rows[0].visitId, assignmentMode: "multi" }
      : null;
  }
  if (sourceType === "visit_summary") {
    const rows = await db
      .select({ customerGroupId: customers.customerGroupId, visitId: customers.id })
      .from(visitSummaries)
      .innerJoin(customers, eq(customers.id, visitSummaries.customerId))
      .where(eq(visitSummaries.id, sourceId))
      .limit(1);
    return rows[0]?.customerGroupId
      ? { sourceType, sourceId, customerGroupId: rows[0].customerGroupId, visitId: rows[0].visitId, assignmentMode: "multi" }
      : null;
  }
  if (sourceType === "visit_brief") {
    const rows = await db
      .select({ customerGroupId: visitBriefs.customerGroupId })
      .from(visitBriefs)
      .where(eq(visitBriefs.id, sourceId))
      .limit(1);
    return rows[0]
      ? { sourceType, sourceId, customerGroupId: rows[0].customerGroupId, visitId: null, assignmentMode: "multi" }
      : null;
  }
  if (sourceType === "action_item") {
    const rows = await db
      .select({ customerGroupId: actionItems.customerGroupId, visitId: actionItems.sourceVisitId })
      .from(actionItems)
      .where(eq(actionItems.id, sourceId))
      .limit(1);
    return rows[0]
      ? { sourceType, sourceId, customerGroupId: rows[0].customerGroupId, visitId: rows[0].visitId, assignmentMode: "single" }
      : null;
  }
  if (sourceType === "milestone") {
    const rows = await db
      .select({
        customerGroupId: sql<number | null>`coalesce(${milestones.customerGroupId}, ${customers.customerGroupId})`,
        visitId: customers.id,
      })
      .from(milestones)
      .leftJoin(customers, eq(customers.id, milestones.customerId))
      .where(eq(milestones.id, sourceId))
      .limit(1);
    return rows[0]?.customerGroupId
      ? { sourceType, sourceId, customerGroupId: rows[0].customerGroupId, visitId: rows[0].visitId, assignmentMode: "single" }
      : null;
  }
  const rows = await db
    .select({ customerGroupId: customers.customerGroupId, visitId: customers.id })
    .from(weeklyProgress)
    .innerJoin(customers, eq(customers.id, weeklyProgress.customerId))
    .where(eq(weeklyProgress.id, sourceId))
    .limit(1);
  return rows[0]?.customerGroupId
    ? { sourceType, sourceId, customerGroupId: rows[0].customerGroupId, visitId: rows[0].visitId, assignmentMode: "single" }
    : null;
}

export async function listLegacyRecords(actor: ProjectActor, customerGroupId: number) {
  const db = getDb();
  const scope = projectScope(actor);
  const [visits, transcriptRows, summaries, briefs, tasks, milestoneRows, progressRows, links, suggestions] =
    await Promise.all([
      db
        .select({
          sourceId: customers.id,
          title: customers.name,
          subtitle: customers.visitPurpose,
          occurredAt: customers.visitAt,
        })
        .from(customers)
        .where(eq(customers.customerGroupId, customerGroupId))
        .orderBy(desc(customers.visitAt), desc(customers.id)),
      db
        .select({
          sourceId: transcripts.id,
          visitId: customers.id,
          title: customers.name,
          occurredAt: customers.visitAt,
        })
        .from(transcripts)
        .innerJoin(customers, eq(customers.id, transcripts.customerId))
        .where(eq(customers.customerGroupId, customerGroupId))
        .orderBy(desc(customers.visitAt), desc(transcripts.id)),
      db
        .select({
          sourceId: visitSummaries.id,
          visitId: customers.id,
          version: visitSummaries.version,
          title: customers.name,
          occurredAt: customers.visitAt,
        })
        .from(visitSummaries)
        .innerJoin(customers, eq(customers.id, visitSummaries.customerId))
        .where(and(eq(customers.customerGroupId, customerGroupId), eq(visitSummaries.isCurrent, 1)))
        .orderBy(desc(customers.visitAt), desc(visitSummaries.id)),
      db
        .select({ sourceId: visitBriefs.id, version: visitBriefs.version, occurredAt: visitBriefs.createdAt })
        .from(visitBriefs)
        .where(and(eq(visitBriefs.customerGroupId, customerGroupId), eq(visitBriefs.isCurrent, 1)))
        .orderBy(desc(visitBriefs.id)),
      db
        .select({
          sourceId: actionItems.id,
          title: actionItems.content,
          occurredAt: actionItems.createdAt,
          projectId: actionItems.projectId,
        })
        .from(actionItems)
        .where(eq(actionItems.customerGroupId, customerGroupId))
        .orderBy(desc(actionItems.id)),
      db
        .select({
          sourceId: milestones.id,
          title: milestones.title,
          occurredAt: milestones.createdAt,
          projectId: milestones.projectId,
        })
        .from(milestones)
        .leftJoin(customers, eq(customers.id, milestones.customerId))
        .where(
          sql`coalesce(${milestones.customerGroupId}, ${customers.customerGroupId}) = ${customerGroupId}`
        )
        .orderBy(desc(milestones.id)),
      db
        .select({
          sourceId: weeklyProgress.id,
          title: weeklyProgress.weekStart,
          occurredAt: weeklyProgress.createdAt,
          projectId: weeklyProgress.projectId,
        })
        .from(weeklyProgress)
        .innerJoin(customers, eq(customers.id, weeklyProgress.customerId))
        .where(eq(customers.customerGroupId, customerGroupId))
        .orderBy(desc(weeklyProgress.id)),
      db
        .select({
          sourceType: projectSourceLinks.sourceType,
          sourceId: projectSourceLinks.sourceId,
          projectId: projectSourceLinks.projectId,
        })
        .from(projectSourceLinks)
        .innerJoin(projects, eq(projects.id, projectSourceLinks.projectId))
        .where(
          and(eq(projectSourceLinks.customerGroupId, customerGroupId), ...(scope ? [scope] : []))
        ),
      db
        .select({
          id: legacyRecordAssignments.id,
          sourceType: legacyRecordAssignments.sourceType,
          sourceId: legacyRecordAssignments.sourceId,
          projectId: legacyRecordAssignments.suggestedProjectId,
          status: legacyRecordAssignments.status,
          version: legacyRecordAssignments.version,
        })
        .from(legacyRecordAssignments)
        .innerJoin(projects, eq(projects.id, legacyRecordAssignments.suggestedProjectId))
        .where(
          and(eq(legacyRecordAssignments.customerGroupId, customerGroupId), ...(scope ? [scope] : []))
        ),
    ]);

  const linkedBySource = new Map<string, number[]>();
  for (const link of links) {
    const key = `${link.sourceType}:${link.sourceId}`;
    linkedBySource.set(key, [...(linkedBySource.get(key) ?? []), link.projectId]);
  }
  const suggestionsBySource = new Map<string, typeof suggestions>();
  for (const suggestion of suggestions) {
    const key = `${suggestion.sourceType}:${suggestion.sourceId}`;
    suggestionsBySource.set(key, [...(suggestionsBySource.get(key) ?? []), suggestion]);
  }
  const decorateEvidence = (sourceType: string, sourceId: number) => ({
    assignmentMode: "multi" as const,
    linkedProjectIds: linkedBySource.get(`${sourceType}:${sourceId}`) ?? [],
    suggestions: suggestionsBySource.get(`${sourceType}:${sourceId}`) ?? [],
  });
  const decorateExecution = (sourceType: string, sourceId: number, projectId: number | null) => ({
    assignmentMode: "single" as const,
    projectId,
    suggestions: suggestionsBySource.get(`${sourceType}:${sourceId}`) ?? [],
  });

  return [
    ...visits.map((row) => ({ sourceType: "visit" as const, ...row, ...decorateEvidence("visit", row.sourceId) })),
    ...transcriptRows.map((row) => ({
      sourceType: "transcript" as const,
      ...row,
      title: `${row.title} · 原稿`,
      ...decorateEvidence("transcript", row.sourceId),
    })),
    ...summaries.map((row) => ({
      sourceType: "visit_summary" as const,
      ...row,
      title: `${row.title} · 总结 v${row.version}`,
      ...decorateEvidence("visit_summary", row.sourceId),
    })),
    ...briefs.map((row) => ({
      sourceType: "visit_brief" as const,
      ...row,
      title: `拜访前简报 v${row.version}`,
      ...decorateEvidence("visit_brief", row.sourceId),
    })),
    ...tasks.map((row) => ({ sourceType: "action_item" as const, ...row, ...decorateExecution("action_item", row.sourceId, row.projectId) })),
    ...milestoneRows.map((row) => ({ sourceType: "milestone" as const, ...row, ...decorateExecution("milestone", row.sourceId, row.projectId) })),
    ...progressRows.map((row) => ({
      sourceType: "weekly_progress" as const,
      ...row,
      title: `周进展 ${row.title}`,
      ...decorateExecution("weekly_progress", row.sourceId, row.projectId),
    })),
  ].sort((a, b) => (b.occurredAt?.getTime?.() ?? 0) - (a.occurredAt?.getTime?.() ?? 0));
}

export async function findLegacyAssignment(assignmentId: number) {
  const rows = await getDb()
    .select()
    .from(legacyRecordAssignments)
    .where(eq(legacyRecordAssignments.id, assignmentId))
    .limit(1);
  return rows[0] ?? null;
}
