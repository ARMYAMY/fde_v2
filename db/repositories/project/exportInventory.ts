import { processedReviewStatuses } from "../../../domain/project-ai/candidateRules";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import type { ProjectActor } from "../../../domain/project/access";
import { isLibrarySourceActive } from "../../../domain/project/libraryAvailability";
import { projectRiskImages as images } from "../../project-risk-images-schema";
import {
  projects,
  users,
  projectMembers as pm,
  projectKeyItems as keys,
  projectPlanItems as plan,
  projectTaskRequirementLinks as links,
  projectTaskCollaborators as tc,
  projectRiskCollaborators as rc,
  requirements as req,
  projectRisks as risk,
  sourceDocuments as source,
  projectAiCandidates as ai,
  projectAiRuns as runs,
} from "../../schema";
import { createRiskAccessReader } from "../project-risk/riskAccessRepository";
import {
  architectureVersion,
  architectureRevision,
  architectureFile,
} from "./architectureRepository";
import { readExportDisplay } from "./exportDisplay";
import { readLibraryEntries } from "./libraryRepositories";
import { getReadableTechStack } from "./techStackRepository";

function currentArchitecture(tx: AppTransaction, id: number) {
  const version = architectureVersion(id, tx);
  if (!version) return [];
  const revision = architectureRevision(id, version, tx);
  if (!revision) throw Error("缺少当前架构版本");
  return (["system", "business"] as const).flatMap(section =>
    revision.snapshot[section].map(key => {
      const file = architectureFile(id, key, tx);
      if (!file || file.state !== "published" || file.clearedAt !== null)
        throw Error("架构图片记录不完整");
      return { ...file, section };
    })
  );
}

function groupIds(rows: { parent: number; child: number }[]) {
  const groups = new Map<number, number[]>();
  for (const { parent, child } of rows) {
    const group = groups.get(parent) ?? [];
    group.push(child);
    groups.set(parent, group);
  }
  return (id: number) => groups.get(id) ?? [];
}

function workItems(tx: AppTransaction, id: number) {
  const requirements = tx
    .select()
    .from(req)
    .where(and(eq(req.projectId, id), isNull(req.deletedAt)))
    .orderBy(req.id)
    .all();
  const requirementsByTask = groupIds(
    tx
      .select({ parent: links.taskId, child: links.requirementId })
      .from(links)
      .innerJoin(req, eq(req.id, links.requirementId))
      .where(
        and(
          eq(links.projectId, id),
          eq(req.projectId, id),
          isNull(req.deletedAt)
        )
      )
      .orderBy(links.id)
      .all()
  );
  const taskPeople = groupIds(
    tx
      .select({ parent: tc.taskId, child: tc.userId })
      .from(tc)
      .where(eq(tc.projectId, id))
      .orderBy(tc.id)
      .all()
  );
  const tasks = tx
    .select()
    .from(plan)
    .where(
      and(
        eq(plan.projectId, id),
        eq(plan.itemType, "task"),
        isNull(plan.deletedAt)
      )
    )
    .orderBy(plan.id)
    .all()
    .map(row => ({
      ...row,
      requirementIds: requirementsByTask(row.id),
      collaboratorIds: taskPeople(row.id),
    }));
  const riskPeople = groupIds(
    tx
      .select({ parent: rc.riskId, child: rc.userId })
      .from(rc)
      .where(eq(rc.projectId, id))
      .orderBy(rc.id)
      .all()
  );
  const risks = tx
    .select()
    .from(risk)
    .where(and(eq(risk.projectId, id), isNull(risk.deletedAt)))
    .orderBy(risk.id)
    .all()
    .map(row => ({ ...row, collaboratorIds: riskPeople(row.id) }));
  const riskImages = tx
    .select({ image: images })
    .from(images)
    .innerJoin(risk, eq(images.riskId, risk.id))
    .where(
      and(
        eq(images.projectId, id),
        eq(risk.projectId, id),
        isNull(risk.deletedAt),
        eq(images.state, "active"),
        isNull(images.clearedAt)
      )
    )
    .orderBy(images.id)
    .all()
    .map(row => row.image);
  return { requirements, tasks, risks, riskImages };
}

function documents(tx: AppTransaction, id: number) {
  // Deliberately omit extracted text, file bytes and source URLs.
  return tx
    .select({
      id: source.id,
      projectId: source.projectId,
      title: source.title,
      sourceType: source.sourceType,
      originalFileName: source.originalFileName,
      mimeType: source.mimeType,
      materialStage: source.materialStage,
      fileSize: source.fileSize,
      fileSha256: source.fileSha256,
      storageKey: source.storageKey,
      version: source.version,
      createdBy: source.createdBy,
      createdAt: source.createdAt,
      occurredAt: source.occurredAt,
      archivedAt: source.archivedAt,
    })
    .from(source)
    .where(and(eq(source.projectId, id), isNull(source.archivedAt)))
    .orderBy(source.id)
    .all()
    .filter(isLibrarySourceActive);
}

// Only the optional history fingerprint needs these revisions. Never serialize them into preview.
function historyVersions(tx: AppTransaction, id: number) {
  const candidates = tx
    .select({
      id: ai.id,
      status: ai.status,
      version: ai.version,
      reviewedAt: ai.reviewedAt,
      reviewer: users.displayName,
      username: users.username,
      runId: runs.id,
      runStatus: runs.status,
      updatedAt: runs.updatedAt,
      sourceId: source.id,
      title: source.title,
      versionOfSource: source.version,
      archivedAt: source.archivedAt,
    })
    .from(ai)
    .innerJoin(runs, and(eq(runs.id, ai.aiRunId), eq(runs.projectId, id)))
    .innerJoin(
      source,
      and(eq(source.id, ai.sourceDocumentId), eq(source.projectId, id))
    )
    .leftJoin(users, eq(users.id, ai.reviewedBy))
    .where(
      and(eq(ai.projectId, id), inArray(ai.status, processedReviewStatuses))
    )
    .orderBy(ai.id)
    .all();
  if (!candidates.length) return null;
  const batches = tx
    .select({
      id: runs.id,
      sourceIds: runs.sourceScopeJson,
      started: runs.startedAt,
      completed: runs.completedAt,
      created: runs.createdAt,
      author: users.displayName,
      username: users.username,
    })
    .from(runs)
    .leftJoin(users, eq(users.id, runs.createdBy))
    .where(
      and(
        eq(runs.projectId, id),
        inArray(
          runs.id,
          tx
            .select({ id: ai.aiRunId })
            .from(ai)
            .where(
              and(
                eq(ai.projectId, id),
                inArray(ai.status, processedReviewStatuses)
              )
            )
        )
      )
    )
    .orderBy(runs.id)
    .all();
  const selectedSources = new Set(batches.flatMap(batch => batch.sourceIds));
  const labels = tx
    .select({
      id: source.id,
      title: source.title,
      archivedAt: source.archivedAt,
    })
    .from(source)
    .where(eq(source.projectId, id))
    .orderBy(source.id)
    .all()
    .filter(row => selectedSources.has(row.id));
  return { candidates, batches, labels };
}

function load(
  tx: AppTransaction,
  actor: ProjectActor,
  project: typeof projects.$inferSelect,
  showBindings: boolean
) {
  const id = project.id;
  const identity = {
    userId: users.id,
    username: users.username,
    displayName: users.displayName,
  };
  const members = tx
    .select({ ...identity, role: pm.role })
    .from(pm)
    .innerJoin(users, eq(pm.userId, users.id))
    .where(and(eq(pm.projectId, id), isNull(pm.leftAt)))
    .orderBy(pm.id)
    .all();
  const stack = getReadableTechStack(actor, id, tx)?.stack.rows;
  if (!Array.isArray(stack)) throw Error("项目资料不完整");
  const items = workItems(tx, id);
  const sources = documents(tx, id);
  const ids = new Set([
    project.ownerUserId,
    ...members.map(m => m.userId),
    ...items.requirements.map(r => r.ownerUserId),
    ...[...items.tasks, ...items.risks].flatMap(r => [
      r.ownerUserId,
      ...r.collaboratorIds,
    ]),
    ...sources.map(s => s.createdBy),
  ]);
  const display = readExportDisplay(
    tx,
    id,
    [...ids].filter((x): x is number => x !== null)
  );
  const keyItems = tx
    .select()
    .from(keys)
    .where(and(eq(keys.projectId, id), isNull(keys.deletedAt)))
    .orderBy(keys.createdAt, keys.id)
    .all();
  const repositories = readLibraryEntries(tx, id, showBindings).sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  return {
    project,
    members,
    display,
    keyItems,
    stack,
    architecture: currentArchitecture(tx, id),
    ...items,
    sources,
    repositories,
  };
}

function reader(tx: AppTransaction, id: number) {
  const access = createRiskAccessReader(tx);
  return {
    account: access.getAccount,
    project: (actor: ProjectActor) => access.getReadableProject(actor, id),
    membership: (userId: number) => access.getMembership(id, userId),
    load: (
      actor: ProjectActor,
      project: typeof projects.$inferSelect,
      bindings: boolean
    ) => load(tx, actor, project, bindings),
    historyVersions: () => historyVersions(tx, id),
  };
}

export function withExportReader<T>(
  id: number,
  read: (store: ReturnType<typeof reader>) => T
) {
  return getDb().transaction(tx => read(reader(tx, id)), {
    behavior: "deferred",
  });
}
