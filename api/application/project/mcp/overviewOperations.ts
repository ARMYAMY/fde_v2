import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { ProjectActor } from "../../../../domain/project/access";
import { canEditProject, canManageProject } from "../../../../domain/project/access";
import { overviewSnapshot } from "../../../../domain/project/overviewChanges";
import { overviewTransaction, type OverviewProject, type OverviewStore } from "@db/repositories/project/overviewStore";
import { overviewFingerprint } from "../../../core/project/overviewOperation";
import { conflict, notFound } from "../writeAccess";
import { changeBlockedIn, changeStageIn, changeStatusIn } from "../overviewChanges";
import { updateProjectIn } from "../updateProject";
import { createKeyItemIn, updateKeyItemIn } from "../keyItems";

type Common = { projectId: number; operationId: string };
type Versioned = Common & { expectedVersion: number };
type Command =
  | { kind: "stage"; input: Versioned & { stageId: number | null; reason: string } }
  | { kind: "status"; input: Versioned & { status: "active" | "on_hold" | "completed" | "blocked"; reason: string } }
  | { kind: "overview"; input: Versioned & Partial<Record<typeof overviewFields[number], string | null>> }
  | { kind: "createItem"; input: Common & { text: string } }
  | { kind: "editItem"; input: Versioned & { key: string; text: string } };

export const overviewFields = ["background", "objective", "scope", "acceptance"] as const;

function fieldsFor(command: Command) {
  switch (command.kind) {
    case "stage": return ["stageId"];
    case "status": return ["status", "isBlocked", "completedAt"];
    case "overview": return overviewFields.filter(field => command.input[field] !== undefined);
    case "createItem":
    case "editItem": return ["key", "text"];
  }
}

function visibleProject(store: OverviewStore, actor: ProjectActor, projectId: number) {
  const account = store.account(actor.id);
  if (!account || account.status !== "approved" || account.mustChangePassword || account.role !== actor.role)
    throw new TRPCError({ code: "UNAUTHORIZED", message: "账号状态已变化，请重新认证" });
  return store.readable(actor, projectId) ?? notFound();
}

export function listOverviewItems(actor: ProjectActor, { projectId }: { projectId: number }) {
  return overviewTransaction(store => {
    const project = visibleProject(store, actor, projectId);
    const items = store.items(projectId).map(({ key, text, version }) => ({ key, text, version }));
    return { projectId, projectVersion: project.version, items };
  });
}

function applyCommand(store: OverviewStore, actor: ProjectActor, project: OverviewProject, command: Command) {
  const { projectId, operationId } = command.input;
  if (command.kind !== "createItem" && command.kind !== "editItem" &&
      command.input.expectedVersion !== project.version) conflict();
  switch (command.kind) {
    case "overview": {
      const { background, objective, scope, acceptance, expectedVersion } = command.input;
      updateProjectIn(store, actor, project, {
        projectId, expectedVersion, background, objective, scope, acceptance,
      });
      break;
    }
    case "stage":
      changeStageIn(store, actor, project, command.input);
      break;
    case "status": {
      const { status, reason, expectedVersion } = command.input;
      const saved = status === "blocked" || (status === "active" && project.status === "active" && project.isBlocked)
        ? changeBlockedIn(store, actor, project, { blocked: status === "blocked", reason, expectedVersion })
        : changeStatusIn(store, actor, project, { status, reason, expectedVersion });
      // Same-state acknowledgements do not advance the version or emit a state change.
      if (saved === project)
        store.audit(actor.id, "project", projectId, "project.status_unchanged", project, project);
      break;
    }
    case "createItem":
      createKeyItemIn(store, actor, { projectId, key: operationId, text: command.input.text });
      break;
    case "editItem":
      updateKeyItemIn(store, actor, command.input);
      break;
  }
}

function operationConflict(): never {
  throw new TRPCError({ code: "CONFLICT", message: "操作编号已使用或无法核实原操作，请刷新后核对" });
}

const receiptSchema = z.object({
  projectId: z.int(), operationId: z.string(), fingerprint: z.string(), projectVersion: z.int(),
});

export function writeOverview(actor: ProjectActor, command: Command) {
  const { projectId, operationId } = command.input;
  const fields = fieldsFor(command);
  const fingerprint = overviewFingerprint(command.kind, command.input);
  return overviewTransaction(store => {
    const project = visibleProject(store, actor, projectId);
    const allowed = command.kind === "status"
      ? canManageProject(actor, project)
      : canEditProject(actor, project, store.membership(projectId, actor.id) ?? null);
    if (!allowed) throw new TRPCError({ code: "FORBIDDEN", message: "没有执行该项目操作的权限" });

    // Check authority before replay. Never infer success from matching text or
    // a newer version. The UUID binds the operation, actor and normalized input.
    const prior = store.receipt(projectId, actor.id, operationId);
    if (prior === null) operationConflict();
    if (!prior) applyCommand(store, actor, project, command);

    const row = prior ?? store.written();
    const receipt = receiptSchema.safeParse(row?.afterJson?.mcpOverview);
    if (!row || !row.afterJson || !row.createdAt || row.actorUserId !== actor.id || !receipt.success ||
        receipt.data.fingerprint !== fingerprint || receipt.data.projectId !== projectId ||
        receipt.data.operationId !== operationId) {
      operationConflict();
    }
    if (prior && (command.kind === "createItem" || command.kind === "editItem")) {
      const key = command.kind === "createItem" ? operationId : command.input.key;
      const current = store.item(projectId, key);
      if (!current || current.deletedAt || current.id !== row.entityId)
        throw new TRPCError({ code: "CONFLICT", message: "原操作已完成，事项已移除，未重复写入" });
    }
    return {
      action: row.action, actorId: row.actorUserId, savedAt: row.createdAt.toISOString(),
      before: row.beforeJson && overviewSnapshot(row.beforeJson, fields),
      after: overviewSnapshot(row.afterJson, fields),
      replayed: !!prior, projectVersion: receipt.data.projectVersion,
      currentProjectVersion: prior ? project.version : receipt.data.projectVersion,
    };
  }, { projectId, operationId, fingerprint, fields });
}
