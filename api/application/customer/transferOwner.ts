import { TRPCError } from "@trpc/server";
import type { TransferCustomerOwner } from "@contracts/customerOwner";
import { withCustomerOwnerChange } from "../../../db/repositories/customer/owner";
import { canTransferCustomerOwner } from "../../../domain/customer/masterAccess";

export function transferCustomerOwner(actorId: number, input: TransferCustomerOwner) {
  const { groupId, expectedOwnerUserId, ownerUserId } = input;
  return withCustomerOwnerChange(groupId, actorId, ({ actor, ownerId, isApproved, save }) => {
    if (!actor || actor.status !== "approved" || actor.mustChangePassword) {
      throw new TRPCError({ code: "FORBIDDEN", message: "当前账号暂不能操作" });
    }
    if (ownerId === undefined) throw new TRPCError({ code: "NOT_FOUND", message: "客户不存在" });
    if (!canTransferCustomerOwner(actor, ownerId)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "仅管理员或当前客户负责人可以移交" });
    }
    if (expectedOwnerUserId !== ownerId) {
      throw new TRPCError({ code: "CONFLICT", message: "客户负责人已变更，请刷新后重新确认" });
    }
    if (ownerUserId === ownerId) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "请选择其他成员接手" });
    }
    if (!isApproved(ownerUserId)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "接收账号不可用，请重新选择" });
    }
    save(ownerUserId);
    return { groupId, ownerUserId, canStillManage: actor.role === "admin" || actor.id === ownerUserId };
  });
}
