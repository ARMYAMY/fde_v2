import { z } from "zod";

export const TaskDeletionTargetSchema = z.object({
  projectId: z.number().int().positive(),
  taskId: z.number().int().positive(),
});

export const TaskDeletionSchema = TaskDeletionTargetSchema.extend({
  expectedVersion: z.number().int().nonnegative(),
  expectedProjectVersion: z.number().int().nonnegative(),
  expectedFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  operationId: z.string().min(1).max(100),
});

export type TaskDeletionInput = z.infer<typeof TaskDeletionSchema>;
