import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { RequirementStore } from "../../../db/repositories/project/requirements";

export type RequirementOperation = { projectId: number; operationId: string };

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

// Called under the requirement write lock, after rechecking authorization.
// Receipts belong to this member and project, across both create and update.
export function prepareRequirementOperation(
  store: RequirementStore,
  actorId: number,
  operation: RequirementOperation,
  input: {
    expectedProjectVersion: number; requirementId?: number; expectedVersion?: number;
    title?: string; stage?: string; changeReason?: string;
  }
) {
  const { projectId, operationId } = operation;
  const action = input.requirementId === undefined ? "requirement.created" : "requirement.updated";
  const version = input.expectedVersion === undefined ? 0 : input.expectedVersion + 1;
  const projectVersion = input.expectedProjectVersion + 1;
  // Timeline metadata can be read by other project members. Do not store the
  // caller's UUID, arguments or a second copy of the response.
  const batchKey = "mcp-requirement:" + digest([actorId, projectId, operationId]);
  const requestHash = digest([
    batchKey, action, input.expectedProjectVersion, input.requirementId, input.expectedVersion,
    input.title, input.stage, input.changeReason,
  ]);
  const read = () => store.receipt(projectId, actorId, batchKey);

  function replay() {
    const prior = read();
    if (!prior) return;
    if (prior.action !== action || prior.metadata?.requestHash !== requestHash ||
        prior.metadata.projectVersion !== projectVersion ||
        !prior.targetId || (input.requirementId !== undefined && input.requirementId !== prior.targetId) ||
        prior.key !== `requirement:${prior.targetId}:v${version}`) {
      throw new TRPCError({ code: "CONFLICT", message: "操作标识已使用，请核对原提交内容和版本" });
    }
    const row = store.find(prior.targetId, projectId)?.requirement;
    if (!row || row.version !== version ||
        (input.stage !== undefined && row.stage !== input.stage) ||
        (input.title !== undefined && row.title !== input.title)) {
      throw new TRPCError({ code: "CONFLICT", message: "原操作已保存，需求随后已变更或移除，请重新核对" });
    }
    return {
      ...row, duplicateCodes: input.title === undefined ? [] : store.duplicates(row),
      replayed: true, projectVersion,
    };
  }

  function record(change: Parameters<RequirementStore["record"]>[0]) {
    store.record({
      ...change, batchKey,
      metadata: { ...change.metadata, channel: "mcp", requestHash, projectVersion },
      afterJson: { ...change.afterJson, channel: "mcp" },
    });
    // writeMemoryChange tolerates event-key conflicts. A write without its
    // receipt must instead roll back here, including the revision and outbox.
    const saved = read();
    if (!saved || saved.key !== change.uniqueKey || saved.action !== action ||
        saved.targetId !== change.entityId || saved.metadata?.requestHash !== requestHash ||
        saved.projectVersion !== projectVersion || saved.metadata.projectVersion !== projectVersion) {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "需求操作记录未写入" });
    }
  }
  return { replay, record, projectVersion };
}
