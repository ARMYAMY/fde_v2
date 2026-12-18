import { TRPCError } from "@trpc/server";
import type { RecycleChange, RecycleList, RecycleResult } from "../../../contracts/projectLibraryRecycle";
import { libraryRecycleTransaction, type RecycleStore } from "../../../db/repositories/project/libraryRecycle";
import type { ProjectActor } from "../../../domain/project/access";
import { verifyRestoreOriginal } from "../../core/project/verifyRestoreOriginal";
import { env } from "../../lib/env";
import { requireRiskProject } from "./riskAccess";

export function listRecycledEntries(actor: ProjectActor, input: RecycleList) {
  return libraryRecycleTransaction(input.projectId, false, store => {
    requireRiskProject(store.access, actor, input.projectId, "read");
    return store.list(input, env.featureProjectGithubSync);
  });
}

function checkTransition(store: RecycleStore, actor: ProjectActor, input: RecycleChange) {
  const { projectId, kind, id, action, expectedVersion, operationId } = input;
  const binding = kind === "repository" && id.startsWith("github:");
  const { project } = requireRiskProject(store.access, actor, projectId, binding ? "manage" : "edit");
  if (binding && !env.featureProjectGithubSync) {
    throw new TRPCError({ code: "NOT_FOUND", message: "仓库绑定不可用" });
  }

  const batchKey = `library-recycle:${kind}:${id}`;
  const uniqueKey = `library-recycle-operation:${projectId}:${actor.id}:${operationId}`;
  const prior = store.receipt(uniqueKey);
  const latest = store.latest(batchKey);
  if (prior) {
    const data = prior.metadataJson;
    const resource = kind === "file" ? store.files : store.repositories;
    if (prior.id !== latest?.id || data?.action !== action || data.expectedVersion !== expectedVersion ||
        typeof data.version !== "number" || resource.readVersion(id) !== data.version) {
      throw new TRPCError({ code: "CONFLICT", message: "原操作内容或对象状态已改变，请刷新后核对" });
    }
    const replay: RecycleResult = { kind, id, action, version: data.version };
    return { project, batchKey, uniqueKey, replay };
  }

  const recycled = latest?.actionType === "library.recycled";
  if ((action === "restore") !== recycled) {
    throw new TRPCError({
      code: "CONFLICT",
      message: recycled ? "该记录已移入回收站，请重新核对" : "该记录不在回收站，请重新核对",
    });
  }
  return { project, batchKey, uniqueKey, replay: null };
}

export async function changeLibraryEntry(actor: ProjectActor, input: RecycleChange): Promise<RecycleResult> {
  const { kind, id, action, expectedVersion, projectId } = input;
  let original: Awaited<ReturnType<typeof verifyRestoreOriginal>> | undefined;
  if (kind === "file" && action === "restore") {
    // Hash outside the write transaction. Recheck authorization, version and file identity at commit.
    const check = libraryRecycleTransaction(projectId, false, store => {
      const { replay } = checkTransition(store, actor, input);
      return { replay, file: replay ? null : store.files.restoreOriginal(id, expectedVersion) };
    });
    if (check.replay) return check.replay;
    original = await verifyRestoreOriginal(check.file);
  }

  return libraryRecycleTransaction(projectId, true, store => {
    const { project, batchKey, uniqueKey, replay } = checkTransition(store, actor, input);
    if (replay) return replay;
    const changed = kind === "file"
      ? store.files.change(id, expectedVersion, action, original)
      : store.repositories.change(id, expectedVersion, action);
    const result: RecycleResult = { kind, id, action, version: changed.version };
    const recycled = action === "recycle";
    store.record({
      project, actorId: actor.id, batchKey, uniqueKey,
      eventType: "library_recycle",
      action: recycled ? "library.recycled" : "library.restored",
      entityType: kind === "file" ? "source_document" : "project",
      entityId: kind === "file" ? Number(id) : projectId,
      title: `${recycled ? "移入回收站" : "从回收站恢复"}：${changed.name}`,
      metadata: { ...result, name: changed.name, expectedVersion },
      beforeJson: { kind, id, recycled: !recycled, version: expectedVersion },
      afterJson: { kind, id, recycled, version: changed.version },
    });
    return result;
  });
}
