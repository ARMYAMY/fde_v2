import { eq } from "drizzle-orm";
import type { AppDatabase } from "../../api/queries/connection";
import * as schema from "@db/schema";

// Real saved rows in the caller's isolated database. No model, parser or file storage.
export function seedExportHistory(
  db: AppDatabase,
  projectId: number,
  ownerId: number,
  memberId: number
) {
  const project = db
    .select()
    .from(schema.projects)
    .where(eq(schema.projects.id, projectId))
    .get();
  if (!project) throw Error("Missing synthetic export project");
  const { customerGroupId } = project;
  function batch(label: string, createdAt: Date, archived: boolean) {
    const source = db
      .insert(schema.sourceDocuments)
      .values({
        projectId,
        customerGroupId,
        sourceType: "meeting",
        title: label,
        contentText: "仅供夹具核对的来源原文",
        occurredAt: createdAt,
        archivedAt: archived ? new Date("2026-04-01T00:00:00Z") : null,
        createdBy: ownerId,
      })
      .returning()
      .get();
    const run = db
      .insert(schema.projectAiRuns)
      .values({
        projectId,
        createdAt,
        createdBy: memberId,
        sourceScopeJson: [source.id],
        model: "fixture-no-model",
        promptVersion: "fixture",
        inputHash: label,
        status: "done",
      })
      .returning()
      .get();
    return { id: run.id, sourceId: source.id };
  }
  function candidate(
    run: { id: number; sourceId: number },
    status: "accepted" | "rejected" | "pending",
    title: string
  ) {
    return db
      .insert(schema.projectAiCandidates)
      .values({
        projectId,
        aiRunId: run.id,
        sourceDocumentId: run.sourceId,
        candidateType: "requirement",
        payloadJson: {
          title,
          sourceDocumentId: run.sourceId,
          evidenceQuote: "内部引文",
        },
        evidenceQuote: "内部引文",
        evidenceLocatorJson: {},
        status,
        dedupeKey: [projectId, run.id, title].join("-"),
        reviewedBy: status === "pending" ? null : ownerId,
        reviewedAt:
          status === "pending" ? null : new Date("2026-03-08T02:00:00Z"),
      })
      .returning()
      .get().id;
  }
  // Deliberately insert the newer batch first: neither run nor candidate ID gives the chronology.
  const recent = batch("本期会议", new Date("2026-03-07T00:00:00Z"), false);
  const earlier = batch("前期会议", new Date("2026-02-07T00:00:00Z"), true);
  const accepted = candidate(recent, "accepted", "交付确认新版");
  const rejected = candidate(earlier, "rejected", "保留旧版建议");
  candidate(recent, "pending", "待审核不可导出");
  return { recent, earlier, accepted, rejected };
}

// Seed after all existing browser fixtures to preserve their IDs and review queues.
export function seedBrowserExportHistory(db: AppDatabase) {
  const projectId = 5,
    ownerId = 2,
    memberId = 3;
  db.insert(schema.projects)
    .values({
      id: projectId,
      code: "BROWSER-005",
      name: "合成多批导出",
      customerGroupId: 1,
      ownerUserId: ownerId,
      accessLevel: "restricted",
      businessType: "project",
      background: "跨账号概览样例",
    })
    .run();
  for (const userId of [ownerId, memberId]) {
    db.insert(schema.projectMembers)
      .values({
        projectId,
        userId,
        role: userId === ownerId ? "owner" : "developer",
        createdBy: ownerId,
      })
      .run();
  }
  seedExportHistory(db, projectId, ownerId, memberId);
}
