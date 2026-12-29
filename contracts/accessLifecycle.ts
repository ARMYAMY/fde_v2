import { z } from "zod";

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const reviewGrant = z.object({
  requestId: id, action: z.enum(["revoke", "reinstate"]),
}).strict();
export const reviewMembership = z.object({
  membershipId: id, deletionId: id, restore: z.boolean(), confirmConfidential: z.boolean(),
}).strict();
export const reopenProject = z.object({ projectId: id, restorationId: id }).strict();
export type GrantReview = z.infer<typeof reviewGrant>;
export type MemberReview = z.infer<typeof reviewMembership>;
export type ObjectKey = { objectType: "customer" | "project"; objectId: number };
