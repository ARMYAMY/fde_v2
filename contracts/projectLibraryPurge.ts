import { z } from "zod";
import { recycleIdentity, validLibraryIdentity } from "./projectLibraryRecycle";

const previewFields = recycleIdentity.extend({
  expectedVersion: z.number().int().nonnegative(),
});
export const purgePreview = previewFields.refine(validLibraryIdentity);
export const purgeSubmit = previewFields
  .extend({
    operationId: z.string().uuid(),
    confirmationToken: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .refine(validLibraryIdentity);
export const cleanupRetry = recycleIdentity
  .extend({ operationId: z.string().uuid() })
  .refine(validLibraryIdentity);
export const purgeScope = recycleIdentity.pick({ projectId: true });

export type PurgeTarget = z.infer<typeof purgePreview>;
export type PurgeSubmit = z.infer<typeof purgeSubmit>;
export type CleanupRetry = z.infer<typeof cleanupRetry>;
export type PurgePreview = Pick<
  PurgeTarget,
  "kind" | "id" | "expectedVersion"
> & {
  name: string;
  effect: "blocked" | "keep-shared" | "remove-record" | "clean-original";
  reason: string;
  confirmationToken: string;
};
export type PurgeResult = Pick<CleanupRetry, "kind" | "id" | "operationId"> & {
  name: string;
  cleanup: "none" | "retained" | "pending" | "cleaned";
  lastAttemptFailed?: true;
};
