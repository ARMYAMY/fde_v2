import { z } from "zod";
import { createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { generateTasks } from "@db/schema";
import { eq } from "drizzle-orm";

export const generateTaskRouter = createRouter({
  // ── Create a new generate task ──────────────────
  create: protectedQuery
    .input(
      z.object({
        transcriptText: z.string(),
        customerName: z.string(),
        customerIndustry: z.string().optional(),
        visitNumber: z.number().int().optional(),
        visitPurpose: z.string().optional(),
        participants: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();
      const result = await db.insert(generateTasks).values({
        status: "pending",
        step: "idle",
        progress: 0,
        transcriptText: input.transcriptText,
        customerName: input.customerName,
        customerIndustry: input.customerIndustry || null,
        visitNumber: input.visitNumber || null,
        visitPurpose: input.visitPurpose || null,
        participants: input.participants || null,
      }).returning({ id: generateTasks.id });

      return { taskId: result[0].id };
    }),

  // ── Get task status ─────────────────────────────
  status: protectedQuery
    .input(z.object({ taskId: z.number().int() }))
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db
        .select()
        .from(generateTasks)
        .where(eq(generateTasks.id, input.taskId))
        .limit(1);

      if (result.length === 0) {
        throw new Error("任务不存在");
      }

      const task = result[0];
      return {
        id: task.id,
        status: task.status,
        step: task.step,
        progress: task.progress,
        resultJson: task.resultJson,
        errorMsg: task.errorMsg,
        rawResponse: task.rawResponse,
        completedAt: task.completedAt,
      };
    }),

  // ── Update task progress ────────────────────────
  updateProgress: protectedQuery
    .input(
      z.object({
        taskId: z.number().int(),
        status: z.enum(["pending", "running", "done", "failed"]).optional(),
        step: z.string().optional(),
        progress: z.number().int().min(0).max(100).optional(),
        resultJson: z.string().optional(),
        rawResponse: z.string().optional(),
        errorMsg: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();
      const { taskId, ...updates } = input;
      const updateData: Record<string, unknown> = {};

      if (updates.status !== undefined) updateData.status = updates.status;
      if (updates.step !== undefined) updateData.step = updates.step;
      if (updates.progress !== undefined) updateData.progress = updates.progress;
      if (updates.resultJson !== undefined) updateData.resultJson = updates.resultJson;
      if (updates.rawResponse !== undefined) updateData.rawResponse = updates.rawResponse;
      if (updates.errorMsg !== undefined) updateData.errorMsg = updates.errorMsg;

      if (updates.status === "done" || updates.status === "failed") {
        updateData.completedAt = new Date();
      }

      await db
        .update(generateTasks)
        .set(updateData)
        .where(eq(generateTasks.id, taskId));

      return { success: true };
    }),

  // ── Delete task ─────────────────────────────────
  delete: protectedQuery
    .input(z.object({ taskId: z.number().int() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.delete(generateTasks).where(eq(generateTasks.id, input.taskId));
      return { success: true };
    }),
});
