import { TRPCError } from "@trpc/server";
import { assertUnmaskedGroupWrite } from "./contactPrivacyProjection";
import {
  findActionItemDetailsDuplicateIn,
  readActionItemDetailsIn,
  saveActionItemDetailsIn,
  withActionItemDetailsTransaction,
} from "../../../db/repositories/customer/actionItemDetails";
import type { AppTransaction } from "../../queries/connection";
import { canManageTask, type TaskActor } from "../../services/actionItemPolicy";
import { makeActionItemFingerprint } from "../../services/candidateDedupe";

export type UpdateActionItemDetailsInput = {
  itemId: number;
  expectedVersion: number;
  content?: string;
  dueDate?: string | null;
  priority?: "high" | "medium" | "normal";
  notes?: string | null;
};

function versionConflict(expectedVersion: number): never {
  throw new TRPCError({
    code: "CONFLICT",
    message: `任务已被其他人更新，请刷新后重试（当前页面版本 ${expectedVersion}）`,
  });
}

export function updateActionItemDetailsIn(
  tx: AppTransaction,
  actor: TaskActor,
  input: UpdateActionItemDetailsInput,
) {
  const item = readActionItemDetailsIn(tx, input.itemId);
  if (!item) throw new TRPCError({ code: "NOT_FOUND", message: "任务不存在" });
  if (!canManageTask(actor, item)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "只有负责人、指派人、创建人或管理员可以修改该任务" });
  }
  if (item.version !== input.expectedVersion) versionConflict(input.expectedVersion);
  assertUnmaskedGroupWrite(item.customerGroupId, input, item);

  const details = {
    content: input.content ?? item.content,
    dueDate: input.dueDate !== undefined ? input.dueDate : item.dueDate,
    priority: input.priority ?? item.priority,
    notes: input.notes !== undefined ? input.notes : item.notes,
  };
  let fingerprint: string | undefined;
  if (details.content !== item.content &&
      (item.sourceType === "accepted_ai_candidate" || item.sourceType === "visit_commitment")) {
    if (item.owner !== "customer" && item.owner !== "us") {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "承诺方信息无效，请先核对该行动项" });
    }
    fingerprint = makeActionItemFingerprint({
      groupId: item.customerGroupId,
      owner: item.owner,
      content: details.content,
    });
    if (findActionItemDetailsDuplicateIn(tx, item, fingerprint, details.content)) {
      throw new TRPCError({ code: "CONFLICT", message: "正式行动项已存在，请刷新后核对" });
    }
  }

  const after = saveActionItemDetailsIn(tx, actor.id, item, input.expectedVersion, details, fingerprint);
  if (!after) versionConflict(input.expectedVersion);
  return { before: item, after };
}

export function updateActionItemDetails(actor: TaskActor, input: UpdateActionItemDetailsInput) {
  return withActionItemDetailsTransaction(tx => {
    updateActionItemDetailsIn(tx, actor, input);
    return { success: true };
  });
}
