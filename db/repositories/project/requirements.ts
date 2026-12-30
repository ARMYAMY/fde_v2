import { and, desc, eq, isNull, like, sql } from "drizzle-orm";
import {
  evidenceLinks, projectEvents, projectPlanItems, projects, projectTaskRequirementLinks,
  requirementRevisions, requirements, users,
} from "../../schema";
import { getDb, type AppDatabase, type AppTransaction } from "../../../api/queries/connection";
import { writeMemoryChange } from "../../../api/services/projectMemoryAccess";
import { duplicateRequirementCodes } from "../../../domain/project/requirementTitles";
import { createRiskAccessReader } from "../project-risk/riskAccessRepository";

export type Requirement = typeof requirements.$inferSelect;

// Only the manual creation endpoint writes this event, including before #321.
// A human reviewing an AI candidate can also be its creator. Never infer origin
// from confirmedBy, a missing note or the absence of linked evidence.
const manualCreation = and(
  eq(projectEvents.uniqueKey, sql<string>`'requirement:' || ${requirements.id} || ':v0'`),
  eq(projectEvents.projectId, requirements.projectId),
  eq(projectEvents.targetType, "requirement"),
  eq(projectEvents.targetId, requirements.id),
  eq(projectEvents.createdBy, requirements.createdBy),
  eq(projectEvents.actionType, "requirement.created"),
  eq(projectEvents.sourceState, "human")
);
const isManual = sql<number>`${projectEvents.id} is not null`.mapWith(Boolean);

export function listRequirements(projectId: number) {
  return getDb()
    .select({
      requirement: requirements,
      isManual,
      ownerName: sql<string | null>`coalesce(${users.displayName}, ${users.username})`,
      taskCount: sql<number>`(select count(*) from ${projectTaskRequirementLinks} ptrl inner join ${projectPlanItems} task on task.id = ptrl.task_id where ptrl.requirement_id = ${requirements.id} and task.deleted_at is null)`,
      sourceCount: sql<number>`(select count(*) from ${evidenceLinks} el where el.entity_type = 'requirement' and el.entity_id = ${requirements.id})`,
    })
    .from(requirements)
    .leftJoin(projectEvents, manualCreation)
    .leftJoin(users, eq(users.id, requirements.ownerUserId))
    .where(and(eq(requirements.projectId, projectId), isNull(requirements.deletedAt)))
    .orderBy(desc(requirements.id))
    .all()
    .map(({ requirement, ...info }) => ({ ...requirement, ...info }));
}

function projectDuplicateTitleCodes(
  reader: Pick<AppDatabase, "select">,
  projectId: number,
  title: string,
  excludeRequirementId?: number
) {
  const rows = reader
    .select({
      id: requirements.id,
      code: requirements.code,
      title: requirements.title,
    })
    .from(requirements)
    .where(and(eq(requirements.projectId, projectId), isNull(requirements.deletedAt)))
    .all();
  return duplicateRequirementCodes(rows, title, excludeRequirementId);
}

export function readDuplicateCodes(projectId: number, title: string, exclude?: number) {
  return projectDuplicateTitleCodes(getDb(), projectId, title, exclude);
}

function nextCode(
  tx: AppTransaction,
  projectId: number
) {
  const latest = tx
    .select({ code: requirements.code })
    .from(requirements)
    .where(
      and(
        eq(requirements.projectId, projectId),
        like(requirements.code, "REQ-%")
      )
    )
    .orderBy(desc(requirements.code))
    .limit(1)
    .get();
  const n = latest ? Number.parseInt(latest.code.slice(4), 10) + 1 : 1;
  return `REQ-${String(Number.isFinite(n) ? n : 1).padStart(3, "0")}`;
}

export function requirementOperations(tx: AppTransaction) {
  return {
    access: createRiskAccessReader(tx),
    find: (id: number, projectId?: number) => tx.select({ requirement: requirements, isManual })
      .from(requirements)
      .leftJoin(projectEvents, manualCreation)
      .where(and(eq(requirements.id, id), isNull(requirements.deletedAt),
        projectId === undefined ? undefined : eq(requirements.projectId, projectId)))
      .get(),
    // The IMMEDIATE transaction serializes lookup and insert. Keep the v0
    // event key intact: it also proves manual origin for subsequent edits.
    receipt: (projectId: number, actorId: number, batchKey: string) => tx.select({
      targetId: projectEvents.targetId, action: projectEvents.actionType,
      key: projectEvents.uniqueKey, metadata: projectEvents.metadataJson, projectVersion: projects.version,
    }).from(projectEvents)
      .innerJoin(projects, eq(projects.id, projectEvents.projectId))
      .where(and(
        eq(projectEvents.projectId, projectId), eq(projectEvents.createdBy, actorId),
        eq(projectEvents.batchKey, batchKey), eq(projectEvents.targetType, "requirement"),
        eq(projectEvents.sourceState, "human")
      )).get(),
    create: (values: Omit<typeof requirements.$inferInsert, "code">) =>
      tx.insert(requirements)
        .values({ ...values, code: nextCode(tx, values.projectId) })
        .returning().get(),
    update: (id: number, expectedVersion: number, changes: Partial<Requirement>) =>
      tx.update(requirements)
        .set({ ...changes, version: sql`${requirements.version} + 1`, updatedAt: new Date() })
        .where(and(eq(requirements.id, id), isNull(requirements.deletedAt),
          eq(requirements.version, expectedVersion)))
        .returning().get(),
    revise: (revision: typeof requirementRevisions.$inferInsert) =>
      tx.insert(requirementRevisions).values(revision).run(),
    record: (change: Parameters<typeof writeMemoryChange>[1]) => writeMemoryChange(tx, change),
    duplicates: (row: Requirement) =>
      projectDuplicateTitleCodes(tx, row.projectId, row.title, row.id),
  };
}

export type RequirementStore = ReturnType<typeof requirementOperations>;

export function writeRequirements<T>(work: (store: RequirementStore) => T) {
  return getDb().transaction(tx => work(requirementOperations(tx)), { behavior: "immediate" });
}
