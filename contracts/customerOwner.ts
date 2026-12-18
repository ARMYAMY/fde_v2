import { z } from "zod";

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const transferCustomerOwnerInput = z.object({
  groupId: id,
  // Explicit null means the caller saw an unassigned master.
  expectedOwnerUserId: id.nullable(),
  ownerUserId: id,
}).strict();

export type TransferCustomerOwner = z.infer<typeof transferCustomerOwnerInput>;
