import { z } from "zod";

// Shared default for masters that do not yet have an explicit setting.
export const DEFAULT_CONTACT_ANONYMOUS = true;

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const version = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const getContactPrivacyInput = z.object({ groupId: id }).strict();
export const setContactPrivacyInput = getContactPrivacyInput.extend({
  anonymous: z.boolean(),
  expectedVersion: version.max(Number.MAX_SAFE_INTEGER - 1),
  expectedOwnerUserId: id,
  operationId: z.string().uuid(),
}).strict();

export const contactPrivacySetting = z.object({ anonymous: z.boolean(), version }).strict();
export type ContactPrivacySetting = z.infer<typeof contactPrivacySetting>;
export type SetContactPrivacyInput = z.infer<typeof setContactPrivacyInput>;
export type ContactPrivacyState = ContactPrivacySetting & { ownerUserId: number | null; canManage: boolean };
