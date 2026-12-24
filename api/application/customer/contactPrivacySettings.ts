import { TRPCError } from "@trpc/server";
import { getContactPrivacyInput, setContactPrivacyInput } from "@contracts/customerContactPrivacy";
import type { ContactPrivacyState, SetContactPrivacyInput } from "@contracts/customerContactPrivacy";
import type { CustomerReader } from "../../../domain/customer/masterAccess";
import { contactPrivacyTransaction, readContactPrivacy, readContactPrivacyActor, readContactPrivacyOwner } from "../../../db/repositories/customer/contactPrivacy";
import { requireMasterRead } from "./masterRead";

function activeActor(actor: ReturnType<typeof readContactPrivacyActor>) {
  if (!actor || actor.status !== "approved" || actor.mustChangePassword) {
    throw new TRPCError({ code: "FORBIDDEN", message: "当前账号暂不能操作" });
  }
  return actor;
}

export function getContactPrivacy(actor: CustomerReader, groupId: number): ContactPrivacyState {
  getContactPrivacyInput.parse({ groupId });
  const currentActor = activeActor(readContactPrivacyActor(actor.id));
  requireMasterRead(currentActor, groupId);
  const owner = readContactPrivacyOwner(groupId);
  if (!owner) throw new TRPCError({ code: "NOT_FOUND", message: "客户不存在" });
  return { ...readContactPrivacy(groupId), ownerUserId: owner.ownerUserId,
    canManage: owner.ownerUserId === currentActor.id };
}

export function setContactPrivacy(actor: CustomerReader, raw: SetContactPrivacyInput): ContactPrivacyState {
  const input = setContactPrivacyInput.parse(raw);
  return contactPrivacyTransaction(store => {
    const currentActor = activeActor(store.actor(actor.id));
    const owner = store.owner(input.groupId);
    if (!owner) throw new TRPCError({ code: "NOT_FOUND", message: "客户不存在" });
    // Setting management is reserved for the explicit owner, including administrators.
    if (owner.ownerUserId !== currentActor.id) {
      throw new TRPCError({ code: "FORBIDDEN", message: "仅当前客户主档负责人可以修改联系人匿名设置" });
    }
    requireMasterRead(currentActor, input.groupId);
    if (owner.ownerUserId !== input.expectedOwnerUserId) {
      throw new TRPCError({ code: "CONFLICT", message: "客户负责人已变更，请刷新后重新确认" });
    }
    const current = store.read(input.groupId);
    const receipt = store.receipt(input.groupId, currentActor.id, input.operationId);
    if (receipt) {
      if (receipt.expectedVersion !== input.expectedVersion || receipt.expectedOwnerUserId !== input.expectedOwnerUserId
        || receipt.anonymous !== input.anonymous) {
        throw new TRPCError({ code: "CONFLICT", message: "同一次提交的内容已变化，请重新确认匿名设置" });
      }
      return { ...current, ownerUserId: owner.ownerUserId, canManage: true };
    }
    if (input.expectedVersion !== current.version) {
      throw new TRPCError({ code: "CONFLICT", message: "联系人匿名设置已变化，请刷新后重新确认" });
    }
    const next = { anonymous: input.anonymous, version: current.version + (current.anonymous === input.anonymous ? 0 : 1) };
    store.save(currentActor.id, input, current, next);
    return { ...next, ownerUserId: owner.ownerUserId, canManage: true };
  });
}
