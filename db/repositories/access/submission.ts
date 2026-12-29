import { availableObject } from "./grants";
import { and, eq } from "drizzle-orm";
import type { AccessSubmission } from "@contracts/accessSubmission";
import { getDb, getSqliteClient } from "../../../api/queries/connection";
import { customerGroups, users } from "../../schema";

export function withSubmissionTransaction<T>(submit: () => T) {
  return getSqliteClient().transaction(submit).immediate();
}

export function currentApplicant(id: number) {
  return getDb().select({ id: users.id, role: users.role, status: users.status,
    mustChangePassword: users.mustChangePassword }).from(users).where(eq(users.id, id)).get();
}

export function customerExists(id: number) {
  return Boolean(getDb().select({ id: customerGroups.id }).from(customerGroups).where(and(eq(customerGroups.id, id), availableObject("customer", customerGroups.id))).get());
}

export function savePendingRequest(userId: number, input: AccessSubmission) {
  const db = getSqliteClient();
  const key = [userId, input.objectType, input.objectId];
  const result = db.prepare(`
    INSERT INTO access_requests (applicant_id, object_type, object_id, reason)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(applicant_id, object_type, object_id) WHERE status = 'pending' DO NOTHING
  `).run(...key, input.reason);
  const request = db.prepare(`
    SELECT id FROM access_requests
    WHERE applicant_id=? AND object_type=? AND object_id=? AND status='pending'
  `).get(...key) as { id: number };
  return { status: "pending" as const, requestId: request.id, created: result.changes === 1 };
}
