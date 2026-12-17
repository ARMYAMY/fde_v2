import { TRPCError } from "@trpc/server";
import type { AccessDecision } from "@contracts/accessDecision";
import { withPendingDecision } from "../../../db/repositories/access/decision";

function conflict(): never {
  throw new TRPCError({ code: "CONFLICT", message: "申请已处理，请刷新列表" });
}

export function decideAccessRequest(actorId: number, input: AccessDecision) {
  return withPendingDecision(actorId, input, (row, save) => {
    // Only unassigned customers go directly to an admin. Delegation is separate (#173).
    const fallback = row?.objectType === "customer" && row.ownerId === null;
    if (!row || (fallback ? row.actorRole !== "admin" : row.ownerId !== actorId)) {
      throw new TRPCError({ code: "NOT_FOUND", message: "申请不存在或无权处理" });
    }
    if (row.status !== "pending") conflict();
    if (row.applicantId === actorId) {
      throw new TRPCError({ code: "FORBIDDEN", message: "不能审批本人的申请" });
    }
    if (fallback && !input.note) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "请填写管理员兜底处理原因" });
    }
    if (input.decision === "approved") {
      if (row.applicantStatus !== "approved") {
        throw new TRPCError({ code: "CONFLICT", message: "申请账号已不可用" });
      }
      if (row.objectType === "project" && row.level !== "restricted" &&
          !(row.level === "confidential" && row.hasClearance === 1)) {
        throw new TRPCError({ code: "CONFLICT", message: "项目可见范围或保密资格已变化" });
      }
    }
    if (!save()) conflict();
    return { requestId: input.requestId, status: input.decision };
  });
}
