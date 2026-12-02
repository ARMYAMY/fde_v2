import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { SaveTechStackInput } from "@contracts/projectTechStack";
import { canEditProject, type ProjectActor } from "../../../domain/project/access";
import { getCatalogMember } from "../../../db/repositories/project/catalogRepository";
import {
  getReadableTechStack,
  getStackOperation,
  persistStack,
  recordStackOperation,
  withStackWriteTransaction,
} from "../../../db/repositories/project/techStackRepository";
import { updateProjectFields, writeAudit } from "../../repositories/projectWriteRepository";
import { enqueueDomainEvent } from "../../services/domainOutbox";
import { conflict, notFound } from "./writeAccess";

export function readProjectTechStack(actor: ProjectActor, projectId: number) {
  const result = getReadableTechStack(actor, projectId);
  if (!result) notFound();
  return result.stack;
}

export function saveProjectTechStack(actor: ProjectActor, input: SaveTechStackInput) {
  const { projectId, operationId, expectedVersion } = input;
  const rows = input.rows.filter(row => row.item);
  const rowsJson = JSON.stringify(rows);
  const payloadHash = createHash("sha256").update(rowsJson).digest("hex");

  return withStackWriteTransaction(tx => {
    const current = getReadableTechStack(actor, projectId, tx);
    if (!current) notFound();
    const membership = actor.role === "admin" ? null : (getCatalogMember(tx, projectId, actor.id) ?? null);
    if (!canEditProject(actor, current.project, membership)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "没有项目编辑权限" });
    }

    const key = { projectId, actorId: actor.id, operationId };
    const receipt = getStackOperation(tx, key);
    if (receipt) {
      if (receipt.expectedVersion !== expectedVersion || receipt.payloadHash !== payloadHash) {
        throw new TRPCError({ code: "CONFLICT", message: "同一次提交的内容已变化，请重新核对技术栈。" });
      }
      // A late replay acknowledges the original save and displays the newest table.
      return current.stack;
    }
    if (expectedVersion !== current.stack.version) {
      throw new TRPCError({ code: "CONFLICT", message: "技术栈已被其他成员修改，请核对最新表格后再保存。" });
    }
    const savedIds = new Set(current.stack.rows.map(row => row.id));
    const emptyIndex = input.rows.findIndex(row => !row.item && savedIds.has(row.id));
    if (emptyIndex !== -1) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `第 ${emptyIndex + 1} 行技术项必填，移除已保存的行请使用删除操作。`,
      });
    }

    const version = expectedVersion + 1;
    persistStack(tx, projectId, version, rowsJson);
    recordStackOperation(tx, { ...key, expectedVersion, payloadHash });
    if (updateProjectFields(tx, projectId, current.project.version, {}, new Date()).changes !== 1) conflict();
    writeAudit(tx, actor.id, "project_tech_stack", projectId, "project.tech_stack_saved",
      { version: expectedVersion, rowCount: current.stack.rows.length },
      { version, rowCount: rows.length, operationId });
    enqueueDomainEvent(tx, {
      eventType: "project.updated",
      aggregateType: "project",
      aggregateId: projectId,
      aggregateVersion: current.project.version + 1,
      payload: { projectId, changedFields: ["techStack"], version, operationId },
    });
    return { version, rows };
  });
}
