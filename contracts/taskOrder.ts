import { z } from "zod";

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const TaskOrderSchema = z.object({
  projectId: id,
  requirementId: id,
  expectedActorId: id,
  taskIds: z.array(id).min(1),
  expectedVersion: z.string().regex(/^[a-f0-9]{64}$/),
  operationId: z.string().uuid(),
}).strict();

export type TaskOrderInput = z.infer<typeof TaskOrderSchema>;
export type TaskOrder = { taskIds: number[]; version: string; sortable: boolean };
