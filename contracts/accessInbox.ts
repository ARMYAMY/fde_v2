import { z } from "zod";

export const inboxQuery = z.object({
  view: z.enum(["pending", "mine", "processed", "all"]),
  cursor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  limit: z.number().int().min(1).max(50).default(15),
}).strict();

export type InboxQuery = z.infer<typeof inboxQuery>;
export type InboxItem = {
  id: number;
  objectType: "customer" | "project";
  objectId: number;
  name: string | null;
  applicant: string;
  reason: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  createdAt: number;
  processedAt: number | null;
  processor: string | null;
  representedOwner: string | null;
  canDecide: boolean;
  delegation: { ownerId: number; name: string } | null;
  note: string | null;
  requiresReason: boolean;
};
