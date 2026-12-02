import { TRPCError } from "@trpc/server";
import type { z } from "zod";
import type {
  KeyItemCreateSchema,
  KeyItemUpdateSchema,
  KeyItemDeleteSchema,
} from "@contracts/projectKeyItems";
import type { ProjectActor } from "../../../domain/project/access";
import { getProjectRow } from "../../repositories/projectRepository";
import {
  withProjectWriteTransaction,
  updateProjectFields,
  writeAudit,
} from "../../repositories/projectWriteRepository";
import type { ProjectWriteTransaction } from "../../repositories/projectWriteRepository";
import { enqueueDomainEvent } from "../../services/domainOutbox";
import { editableProject, notFound, conflict } from "./writeAccess";
import {
  listKeyItemRows,
  getKeyItemRow,
  getKeyItemProject,
  insertKeyItem,
  changeKeyItem,
} from "../../../db/repositories/project/keyItemsRepository";

type Row = NonNullable<ReturnType<typeof getKeyItemRow>>;
function itemConflict(): never {
  throw new TRPCError({
    code: "CONFLICT",
    message: "这条关键事项已被修改或删除，请核对最新内容；本次输入尚未保存",
  });
}
async function readable(actor: ProjectActor, projectId: number) {
  if (!(await getProjectRow(actor, projectId))) notFound();
}
export async function listProjectKeyItems(
  actor: ProjectActor,
  projectId: number
) {
  await readable(actor, projectId);
  return listKeyItemRows(projectId);
}
export async function readProjectKeyItem(
  actor: ProjectActor,
  input: { projectId: number; key: string }
) {
  await readable(actor, input.projectId);
  return getKeyItemRow(input.projectId, input.key) ?? null;
}
function record(
  tx: ProjectWriteTransaction,
  actor: ProjectActor,
  before: Row | null,
  after: Row,
  action: string
) {
  const project = getKeyItemProject(tx, after.projectId);
  if (!project) notFound();
  if (
    updateProjectFields(tx, project.id, project.version, {}, new Date())
      .changes !== 1
  )
    conflict();
  writeAudit(tx, actor.id, "project_key_item", after.id, action, before, after);
  enqueueDomainEvent(tx, {
    eventType: "project.updated",
    aggregateType: "project",
    aggregateId: project.id,
    aggregateVersion: project.version + 1,
    payload: {
      projectId: project.id,
      changedFields: ["keyItems"],
      keyItemId: after.id,
      action,
    },
  });
}
export async function createProjectKeyItem(
  actor: ProjectActor,
  input: z.infer<typeof KeyItemCreateSchema>
) {
  await editableProject(actor, input.projectId);
  return withProjectWriteTransaction(tx => {
    const existing = getKeyItemRow(input.projectId, input.key, tx);
    if (existing) {
      if (
        existing.createdBy !== actor.id ||
        existing.initialText !== input.text
      )
        itemConflict();
      // A retry after later edits/deletion returns that same identity, never resurrects it.
      return existing;
    }
    const after = insertKeyItem(tx, input, actor.id, new Date());
    record(tx, actor, null, after, "project.key_item_created");
    return after;
  });
}
export async function updateProjectKeyItem(
  actor: ProjectActor,
  input: z.infer<typeof KeyItemUpdateSchema>
) {
  await editableProject(actor, input.projectId);
  return withProjectWriteTransaction(tx => {
    const before = getKeyItemRow(input.projectId, input.key, tx);
    if (!before) notFound();
    if (
      before.lastOperation === input.operationId &&
      before.updatedBy === actor.id &&
      before.version === input.expectedVersion + 1 &&
      before.text === input.text &&
      !before.deletedAt
    )
      return before;
    if (before.deletedAt || before.version !== input.expectedVersion)
      itemConflict();
    const after = changeKeyItem(tx, input, actor.id, new Date(), {
      text: input.text,
    });
    if (!after) itemConflict();
    record(tx, actor, before, after, "project.key_item_updated");
    return after;
  });
}
export async function deleteProjectKeyItem(
  actor: ProjectActor,
  input: z.infer<typeof KeyItemDeleteSchema>
) {
  await editableProject(actor, input.projectId);
  return withProjectWriteTransaction(tx => {
    const before = getKeyItemRow(input.projectId, input.key, tx);
    if (!before) notFound();
    if (
      before.lastOperation === input.operationId &&
      before.updatedBy === actor.id &&
      before.version === input.expectedVersion + 1 &&
      before.deletedAt
    )
      return before;
    if (before.deletedAt || before.version !== input.expectedVersion)
      itemConflict();
    const after = changeKeyItem(tx, input, actor.id, new Date(), {
      deletedAt: new Date(),
    });
    if (!after) itemConflict();
    record(tx, actor, before, after, "project.key_item_deleted");
    return after;
  });
}
