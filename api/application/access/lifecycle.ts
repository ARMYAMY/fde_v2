import { TRPCError } from "@trpc/server";
import type { GrantReview, MemberReview, ObjectKey } from "@contracts/accessLifecycle";
import { withLifecycle, type LifecycleStore } from "../../../db/repositories/access/lifecycle";

function deny(): never {
  throw new TRPCError({ code: "NOT_FOUND", message: "对象不存在或无权处理" });
}
function conflict(): never {
  throw new TRPCError({ code: "CONFLICT", message: "状态已变化，请刷新后重新核对" });
}
function run<T>(actor: number, perform: (store: LifecycleStore) => T) {
  return withLifecycle(actor, store => {
    if (!store.role) deny();
    if (!store.ready) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "尚未接入授权变更记录" });
    return perform(store);
  });
}
function authority(store: LifecycleStore, actor: number, key: ObjectKey, ownerOnly = false) {
  const target = store.target(key);
  if (!target || (target.owner !== actor && (store.role !== "admin" || (ownerOnly && target.owner != null)))) deny();
  return target;
}

// Internal hooks only. The owning customer/project operation must share this transaction.
// No public delete endpoint is introduced by the access module.
export function recordObjectChange(actor: number, key: ObjectKey, action: "deleted" | "restored", expectedEventId: number | null) {
  return run(actor, store => {
    const current = authority(store, actor, key);
    const last = store.latest(key);
    if ((last?.id ?? null) !== expectedEventId || (action === "restored") !== (last?.action === "deleted")) conflict();
    const prior = action === "deleted" ? current.level : last?.prior ?? null;
    const eventId = store.record(key, action, prior);
    if (action === "deleted") {
      store.suspend(key, eventId);
    } else if (key.objectType === "project" && prior === "internal") {
      // Restoration never implicitly reopens an internal project to the whole team.
      if (current.level !== "internal") conflict();
      store.setLevel(key.objectId, "restricted");
    }
    return { eventId, action };
  });
}

export function reviewReadGrant(actor: number, input: GrantReview) {
  return run(actor, store => {
    const row = store.request(input.requestId);
    if (!row || row.status !== "approved") deny();
    const restore = input.action === "reinstate";
    const current = authority(store, actor, row, restore);
    if (row.last === "revoked") conflict();
    if (restore) {
      if (row.last !== "suspended" || row.account !== "approved" || row.applicant === actor ||
          store.newerDecision(input.requestId) || store.latest(row)?.action === "deleted") conflict();
      if (row.objectType === "project" && (!["active","on_hold","completed"].includes(current.status)
        || (current.level !== "restricted" && !(current.level === "confidential"
          && store.activeMember(row.objectId, row.applicant) === 1)))) conflict();
    }
    const action = restore ? "reinstated" : "revoked";
    store.grant(input.requestId, action);
    return { requestId: input.requestId, action };
  });
}

export function reviewFormerMember(actor: number, input: MemberReview) {
  return run(actor, store => {
    const member = store.member(input.membershipId, input.deletionId);
    if (!member) deny();
    const key = { objectType: "project" as const, objectId: member.projectId };
    const current = authority(store,actor,key,true);
    const last = store.latest(key);
    if (!last || last.action === "deleted" || !["active","on_hold","completed"].includes(current.status)) conflict();
    if (input.restore && (member.userId === actor || member.role === "owner" || member.status !== "approved" ||
      store.activeMember(member.projectId, member.userId) !== undefined ||
      (input.confirmConfidential && member.clearance !== 1) ||
      (current.level === "confidential" && !input.confirmConfidential))) conflict();
    store.finishMember(input.membershipId, member, input.restore, input.confirmConfidential);
    return { membershipId: input.membershipId, restored: input.restore };
  });
}

export function confirmInternalAccess(actor: number, projectId: number, restorationId: number) {
  return run(actor, store => {
    const key = { objectType: "project" as const, objectId: projectId };
    const current = authority(store, actor, key, true);
    const last = store.latest(key);
    if (last?.id !== restorationId || last.action !== "restored" || last.prior !== "internal"
      || current.level !== "restricted" || !["active","on_hold","completed"].includes(current.status)) conflict();
    store.setLevel(projectId, "internal");
    return { eventId: store.record(key, "reopened", "internal") };
  });
}
