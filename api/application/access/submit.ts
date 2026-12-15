import { TRPCError } from "@trpc/server";
import type { AccessSubmission } from "@contracts/accessSubmission";
import { projectByExactCode } from "../../../db/repositories/access/search";
import {
  currentApplicant, customerExists, savePendingRequest, withSubmissionTransaction,
} from "../../../db/repositories/access/submission";
import { projectDiscovery } from "../../../domain/access/projectDiscovery";
import { canReadProject } from "../../../domain/project/access";
import { canReadCustomerMaster } from "../customer/masterRead";

function unavailable(): never {
  throw new TRPCError({ code: "NOT_FOUND", message: "该对象不存在或暂不可申请" });
}

export function submitAccessRequest(userId: number, input: AccessSubmission) {
  return withSubmissionTransaction(() => {
    const actor = currentApplicant(userId);
    if (!actor || actor.status !== "approved" || actor.mustChangePassword) {
      throw new TRPCError({ code: "FORBIDDEN", message: "当前账号暂不能提交申请" });
    }
    const existing = { status: "already_readable" as const };
    if (input.objectType === "customer") {
      if (!customerExists(input.objectId)) unavailable();
      // A visit added after search may change the current reader when linked by masterHeader.
      if (canReadCustomerMaster(actor, input.objectId)) return existing;
    } else {
      const project = projectByExactCode(input.code, actor.id);
      if (!project || project.id !== input.objectId) unavailable();
      if (canReadProject(actor, project, project.membership)) return existing;
      if (!projectDiscovery(actor, project, project.membership)?.canApply) unavailable();
    }
    return savePendingRequest(actor.id, input);
  });
}
