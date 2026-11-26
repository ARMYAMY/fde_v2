import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";
import { quotes } from "@db/schema";
import { migrateQuoteWrites } from "@db/quote-write-schema";
import { getSqliteClient } from "../queries/connection";
import { ensurePermissionSchema } from "./permissionGrants";
import { PERMISSIONS } from "./quoteAccessPolicy";

type Policy = { amountCents: number | null; approverId: number | null; version: number };
type Assignee = { id: number; name: string };
export type ApprovalAssignment = { assigneeId: number; submittedBy: number; name: string };

export function readQuoteApprovalPolicy(): Policy {
  const db = getSqliteClient();
  migrateQuoteWrites(db);
  return db.prepare("SELECT amount_cents AS amountCents, approver_id AS approverId, version FROM quote_approval_policy WHERE id = 1").get() as Policy | undefined
    ?? { amountCents: null, approverId: null, version: 0 };
}

function eligibleApprovers() {
  return getSqliteClient().prepare(`SELECT u.id, coalesce(nullif(u.display_name, ''), u.username) AS name
    FROM users u WHERE u.status = 'approved' AND coalesce(u.must_change_password, 0) = 0 AND (u.role = 'admin' OR EXISTS (
      SELECT 1 FROM user_permissions p WHERE p.user_id = u.id AND p.permission = ?
    )) ORDER BY CASE WHEN u.role = 'admin' THEN 0 ELSE 1 END, u.id`).all(PERMISSIONS.quoteApprove) as Assignee[];
}

export function quoteApprovalSettings() {
  ensurePermissionSchema();
  return { ...readQuoteApprovalPolicy(), approvers: eligibleApprovers() };
}

export function updateQuoteApprovalSettings(input: Policy, actorId: number) {
  ensurePermissionSchema();
  readQuoteApprovalPolicy();
  const db = getSqliteClient();
  return db.transaction(() => {
    const current = readQuoteApprovalPolicy();
    if (current.version !== input.version) throw new TRPCError({ code: "CONFLICT", message: "审批规则已更新，请刷新后重试" });
    if (input.approverId !== null && !eligibleApprovers().some(user => user.id === input.approverId)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "请选择具备报价审批权限的账号" });
    }
    db.prepare(`INSERT INTO quote_approval_policy(id, amount_cents, approver_id, version) VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET amount_cents=excluded.amount_cents, approver_id=excluded.approver_id, version=excluded.version`)
      .run(input.amountCents, input.approverId, input.version + 1);
    db.prepare(`INSERT INTO audit_logs(actor_user_id, entity_type, entity_id, action, before_json, after_json, source, created_at)
      VALUES (?, 'quote_approval_policy', 1, 'quote.approval_policy_updated', ?, ?, 'human', unixepoch())`)
      .run(actorId, JSON.stringify(current), JSON.stringify({ ...input, version: input.version + 1 }));
    return quoteApprovalSettings();
  }).immediate();
}

export function assignQuoteApproval(quoteId: number, revisionNo: number, ownerId: number | null, actorId: number) {
  const { approverId } = readQuoteApprovalPolicy();
  const candidates = eligibleApprovers().filter(user => user.id !== ownerId && user.id !== actorId);
  const recipient = candidates.find(user => user.id === approverId) ?? candidates[0];
  if (!recipient) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "没有可用的其他审批人，请由管理员在用户管理中授权" });
  getSqliteClient().prepare(`INSERT INTO quote_approval_assignments (quote_id, revision_no, assignee_id, submitted_by)
    VALUES (?, ?, ?, ?) ON CONFLICT(quote_id, revision_no) DO UPDATE SET assignee_id=excluded.assignee_id, submitted_by=excluded.submitted_by`)
    .run(quoteId, revisionNo, recipient.id, actorId);
  return recipient;
}

export function readQuoteApprovalAssignment(quoteId: number, revisionNo: number): ApprovalAssignment | null {
  return getSqliteClient().prepare(`SELECT a.assignee_id AS assigneeId, a.submitted_by AS submittedBy,
    coalesce(nullif(u.display_name, ''), u.username) AS name FROM quote_approval_assignments a
    JOIN users u ON u.id = a.assignee_id WHERE a.quote_id = ? AND a.revision_no = ?`).get(quoteId, revisionNo) as ApprovalAssignment | undefined ?? null;
}

export function mayDecideQuoteApproval(actorId: number, ownerId: number | null, assignment: ApprovalAssignment | null) {
  if (actorId === ownerId || actorId === assignment?.submittedBy) return false;
  const eligible = eligibleApprovers();
  return eligible.some(user => user.id === actorId) && (!assignment || actorId === assignment.assigneeId || !eligible.some(user => user.id === assignment.assigneeId));
}

export function quoteApprovalInboxFilter(actorId: number) {
  const eligible = eligibleApprovers().map(user => user.id);
  if (!eligible.includes(actorId)) return sql`0`;
  const approverIds = sql.join(eligible.map(id => sql`${id}`), sql`, `);
  return sql`${quotes.status} = 'pending_approval'
    AND ${quotes.ownerUserId} IS NOT ${actorId}
    AND NOT EXISTS (
      SELECT 1 FROM quote_approval_assignments a WHERE a.quote_id = ${quotes.id}
        AND a.revision_no = ${quotes.currentRevisionNo}
        AND (a.submitted_by = ${actorId} OR (a.assignee_id <> ${actorId} AND a.assignee_id IN (${approverIds})))
    )`;
}
