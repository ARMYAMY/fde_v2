import { and, eq, sql } from "drizzle-orm";
import { analysisTasks } from "@db/schema";
import { getDb } from "../queries/connection";

export type AnalysisTaskPatch = Partial<{
  status: "pending" | "running" | "done" | "failed";
  progress: number;
  step: string;
  resultId: number | null;
  errorMsg: string | null;
  retryCount: number;
  startedAt: Date;
  completedAt: Date | null;
}>;

export async function updateAnalysisTask(taskId: number, patch: AnalysisTaskPatch) {
  await getDb()
    .update(analysisTasks)
    .set({
      ...patch,
      version: sql`${analysisTasks.version} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(analysisTasks.id, taskId));
}

export async function claimAnalysisTask(taskId: number) {
  const db = getDb();
  const result = await db
    .update(analysisTasks)
    .set({
      status: "running",
      step: "loading",
      startedAt: new Date(),
      completedAt: null,
      version: sql`${analysisTasks.version} + 1`,
      updatedAt: new Date(),
    })
    .where(and(eq(analysisTasks.id, taskId), eq(analysisTasks.status, "pending")))
    .returning();
  return result[0] ?? null;
}
