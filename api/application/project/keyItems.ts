import { TRPCError } from "@trpc/server";
import type { z } from "zod";
import type {
  KeyItemCreateSchema,
  KeyItemUpdateSchema,
  KeyItemDeleteSchema,
} from "@contracts/projectKeyItems";
import type { ProjectActor } from "../../../domain/project/access";
import { getProjectRow } from "../../repositories/projectRepository";
import { overviewTransaction, type OverviewStore } from "../../../db/repositories/project/overviewStore";
import { editableProject, notFound, conflict } from "./writeAccess";
import {
  listKeyItemRows,
  getKeyItemRow,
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
  store: OverviewStore,
  actor: ProjectActor,
  before: Row | null,
  after: Row,
  action: string
) {
  const project = store.project(after.projectId);
  if (!project) notFound();
  if (store.update(project.id, project.version, {}, new Date()) !== 1) conflict();
  store.audit(actor.id, "project_key_item", after.id, action, before, after);
  store.enqueue({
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
  return overviewTransaction(store => createKeyItemIn(store, actor, input));
}

export function createKeyItemIn(
  store: OverviewStore,
  actor: ProjectActor,
  input: z.infer<typeof KeyItemCreateSchema>
) {
  const existing = store.item(input.projectId, input.key);
  if (existing) {
    if (
      existing.createdBy !== actor.id ||
      existing.initialText !== input.text
    )
      itemConflict();
    // A retry after later edits/deletion returns that same identity, never resurrects it.
    return existing;
  }
  const after = store.insertItem(input, actor.id);
  record(store, actor, null, after, "project.key_item_created");
  return after;
}
export async function updateProjectKeyItem(
  actor: ProjectActor,
  input: z.infer<typeof KeyItemUpdateSchema>
) {
  await editableProject(actor, input.projectId);
  return overviewTransaction(store => updateKeyItemIn(store, actor, input));
}

export function updateKeyItemIn(
  store: OverviewStore,
  actor: ProjectActor,
  input: z.infer<typeof KeyItemUpdateSchema>
) {
  const before = store.item(input.projectId, input.key);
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
  const after = store.changeItem(input, actor.id, {
    text: input.text,
  });
  if (!after) itemConflict();
  record(store, actor, before, after, "project.key_item_updated");
  return after;
}
export async function deleteProjectKeyItem(
  actor: ProjectActor,
  input: z.infer<typeof KeyItemDeleteSchema>
) {
  await editableProject(actor, input.projectId);
  return overviewTransaction(store => {
    const before = store.item(input.projectId, input.key);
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
    const after = store.changeItem(input, actor.id, {
      deletedAt: new Date(),
    });
    if (!after) itemConflict();
    record(store, actor, before, after, "project.key_item_deleted");
    return after;
  });
}
