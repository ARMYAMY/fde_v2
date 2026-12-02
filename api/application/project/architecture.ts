import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  architectureLimits,
  type ArchitectureCommit,
  type ArchitectureSnapshot,
} from "../../../contracts/projectArchitecture";
import {
  canEditProject,
  type ProjectActor,
} from "../../../domain/project/access";
import * as repo from "../../../db/repositories/project/architectureRepository";
import { getProjectRow } from "../../repositories/projectRepository";
import {
  withProjectWriteTransaction,
  updateProjectFields,
  writeAudit,
} from "../../repositories/projectWriteRepository";
import type { ProjectWriteTransaction } from "../../repositories/projectWriteRepository";
import { enqueueDomainEvent } from "../../services/domainOutbox";
import { assertProjectSpaceEnabled } from "../../services/featureFlags";
import { env } from "../../lib/env";
import {
  inspectArchitectureImage,
  storeArchitectureImage,
  loadArchitectureImage,
  removeStagedArchitectureImage,
} from "../../core/projectArchitectureFiles";
import { editableProject, notFound, conflict } from "./writeAccess";

type FileRow = NonNullable<ReturnType<typeof repo.architectureFile>>;
function authorizeWrite(
  tx: ProjectWriteTransaction,
  actor: ProjectActor,
  projectId: number
) {
  const project = repo.architectureProject(tx, projectId);
  if (!project) notFound();
  if (
    !canEditProject(
      actor,
      project,
      repo.architectureMembership(tx, projectId, actor.id)
    )
  )
    throw new TRPCError({ code: "FORBIDDEN", message: "没有项目编辑权限" });
  return project;
}
function activeDraft(
  row: ReturnType<typeof repo.architectureDraft>,
  actorId: number
) {
  if (
    row &&
    (row.actorId !== actorId || row.cancelled || row.expiresAt <= new Date())
  )
    collision();
}
function draftExpiry() {
  return new Date(Date.now() + architectureLimits.stagedHours * 3600000);
}
function collision(): never {
  throw new TRPCError({
    code: "CONFLICT",
    message: "架构图片已更新或本次操作已失效，请核对最新内容；本次编辑已保留",
  });
}
async function readable(actor: ProjectActor, projectId: number) {
  assertProjectSpaceEnabled();
  if (!(await getProjectRow(actor, projectId))) notFound();
}
async function editable(actor: ProjectActor, projectId: number) {
  assertProjectSpaceEnabled();
  if (!env.featureProjectMemoryWrite)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "项目写入功能当前未启用",
    });
  await editableProject(actor, projectId);
}
function snapshot(
  projectId: number,
  revision?: ReturnType<typeof repo.architectureRevision>
): ArchitectureSnapshot {
  if (!revision)
    return { version: 0, operationId: null, system: [], business: [] };
  const items = (keys: string[]) =>
    keys.map(key => {
      const row = repo.architectureFile(projectId, key);
      if (!row || row.state !== "published") throw Error("架构图片记录不完整");
      return {
        id: row.key,
        name: row.name,
        mimeType: row.mimeType,
        size: row.size,
      };
    });
  return {
    version: revision.version,
    operationId: revision.operationId,
    system: items(revision.snapshot.system),
    business: items(revision.snapshot.business),
  };
}
export async function readArchitecture(
  actor: ProjectActor,
  projectId: number,
  version?: number
) {
  await readable(actor, projectId);
  const target = version ?? repo.architectureVersion(projectId);
  const revision = target
    ? repo.architectureRevision(projectId, target)
    : undefined;
  if (target && !revision) notFound();
  return snapshot(projectId, revision);
}
export async function readArchitectureOperation(
  actor: ProjectActor,
  projectId: number,
  operationId: string
) {
  await readable(actor, projectId);
  const revision = repo.architectureOperation(projectId, operationId);
  return revision?.createdBy === actor.id
    ? snapshot(projectId, revision)
    : null;
}
export async function clearOneArchitectureTemporary(projectId: number) {
  const row = withProjectWriteTransaction(tx =>
    repo.claimArchitectureGarbage(tx, projectId, new Date())
  );
  if (!row) return false;
  await removeStagedArchitectureImage(row.storageKey);
  withProjectWriteTransaction(tx => repo.markArchitectureCleared(tx, row.id));
  return true;
}
export async function stageArchitectureImage(
  actor: ProjectActor,
  input: { projectId: number; key: string; draftId: string },
  file: File
) {
  await editable(actor, input.projectId);
  if (file.size > architectureLimits.fileBytes)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "单张图片不能超过10MB",
    });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const metadata = inspectArchitectureImage(file, bytes);
  activeDraft(repo.architectureDraft(input.projectId, input.draftId), actor.id);
  function existing(row: FileRow) {
    if (
      row.uploadedBy !== actor.id ||
      row.draftId !== input.draftId ||
      row.sha256 !== metadata.sha256 ||
      row.name !== metadata.name ||
      row.mimeType !== metadata.mimeType ||
      row.size !== metadata.size
    )
      collision();
    if (
      row.state === "discarded" ||
      (row.state === "staged" && row.expiresAt <= new Date())
    )
      collision();
    return {
      id: row.key,
      name: row.name,
      mimeType: row.mimeType,
      size: row.size,
    };
  }
  const previous = repo.architectureFile(input.projectId, input.key);
  if (previous) {
    const result = existing(previous);
    await loadArchitectureImage(previous);
    return result;
  }
  // Opportunistic, bounded cleanup of this project's unreferenced temporary files only.
  await clearOneArchitectureTemporary(input.projectId);
  const storageKey = await storeArchitectureImage(
    input.projectId,
    metadata.extension,
    bytes
  );
  let retained = false;
  try {
    await editable(actor, input.projectId);
    const result = withProjectWriteTransaction(tx => {
      authorizeWrite(tx, actor, input.projectId);
      activeDraft(
        repo.ensureArchitectureDraft(
          tx,
          input.projectId,
          input.draftId,
          actor.id,
          draftExpiry()
        ),
        actor.id
      );
      const replay = repo.architectureFile(input.projectId, input.key, tx);
      if (replay) return existing(replay);
      if (
        repo.architectureUsage(input.projectId, tx) + metadata.size >
        architectureLimits.projectBytes
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "本项目架构图片（含暂存及历史）已达到200MB，请联系负责人核对存储",
        });
      const now = new Date();
      const { name, mimeType, size, sha256 } = metadata;
      const details = { name, mimeType, size, sha256 };
      const row = repo.insertArchitectureFile(tx, {
        ...input,
        ...details,
        storageKey,
        uploadedBy: actor.id,
        createdAt: now,
        expiresAt: new Date(
          now.getTime() + architectureLimits.stagedHours * 3600000
        ),
      });
      return existing(row);
    });
    retained =
      repo.architectureFile(input.projectId, input.key)?.storageKey ===
      storageKey;
    return result;
  } finally {
    if (!retained) await removeStagedArchitectureImage(storageKey);
  }
}
export async function commitArchitecture(
  actor: ProjectActor,
  input: ArchitectureCommit
) {
  await editable(actor, input.projectId);
  const requestHash = createHash("sha256")
    .update(JSON.stringify(input))
    .digest("hex");
  const prior = repo.architectureOperation(input.projectId, input.operationId);
  if (prior) {
    if (prior.createdBy !== actor.id || prior.requestHash !== requestHash)
      collision();
    return snapshot(input.projectId, prior);
  }
  const keys = [...input.system, ...input.business];
  // Fail before publishing if storage was lost; publication never deletes or renames originals.
  for (const key of keys) {
    const row = repo.architectureFile(input.projectId, key);
    if (!row || row.state === "discarded") notFound();
    if (
      row.state === "staged" &&
      (row.draftId !== input.draftId ||
        row.uploadedBy !== actor.id ||
        row.expiresAt <= new Date())
    )
      collision();
    await loadArchitectureImage(row);
  }
  await editable(actor, input.projectId);
  const revision = withProjectWriteTransaction(tx => {
    const project = authorizeWrite(tx, actor, input.projectId);
    const replay = repo.architectureOperation(
      input.projectId,
      input.operationId,
      tx
    );
    if (replay) {
      if (replay.createdBy !== actor.id || replay.requestHash !== requestHash)
        collision();
      return replay;
    }
    activeDraft(
      repo.ensureArchitectureDraft(
        tx,
        input.projectId,
        input.draftId,
        actor.id,
        draftExpiry()
      ),
      actor.id
    );
    if (repo.architectureVersion(input.projectId, tx) !== input.expectedVersion)
      collision();
    for (const key of keys) {
      const row = repo.architectureFile(input.projectId, key, tx);
      if (
        !row ||
        row.state === "discarded" ||
        (row.state === "staged" &&
          (row.draftId !== input.draftId ||
            row.uploadedBy !== actor.id ||
            row.expiresAt <= new Date()))
      )
        collision();
    }
    const before = input.expectedVersion
      ? repo.architectureRevision(input.projectId, input.expectedVersion, tx)
      : null;
    const now = new Date();
    const after = repo.publishArchitecture(
      tx,
      {
        projectId: input.projectId,
        version: input.expectedVersion + 1,
        operationId: input.operationId,
        requestHash,
        snapshot: { system: input.system, business: input.business },
        createdBy: actor.id,
        createdAt: now,
      },
      keys
    );
    if (!after) collision();
    if (
      updateProjectFields(tx, project.id, project.version, {}, now).changes !==
      1
    )
      conflict();
    writeAudit(
      tx,
      actor.id,
      "project_architecture",
      after.id,
      "project.architecture_published",
      before ?? null,
      after
    );
    enqueueDomainEvent(tx, {
      eventType: "project.updated",
      aggregateType: "project",
      aggregateId: project.id,
      aggregateVersion: project.version + 1,
      payload: {
        projectId: project.id,
        changedFields: ["architectureImages"],
        architectureVersion: after.version,
      },
    });
    return after;
  });
  return snapshot(input.projectId, revision);
}
export async function discardArchitectureDraft(
  actor: ProjectActor,
  input: { projectId: number; draftId: string }
) {
  await editable(actor, input.projectId);
  withProjectWriteTransaction(tx => {
    authorizeWrite(tx, actor, input.projectId);
    const draft = repo.ensureArchitectureDraft(
      tx,
      input.projectId,
      input.draftId,
      actor.id,
      draftExpiry()
    );
    if (draft.actorId !== actor.id) collision();
    repo.cancelArchitectureDraft(tx, input.projectId, input.draftId);
    repo.abandonArchitectureDraft(tx, input.projectId, input.draftId, actor.id);
  });
  // One explicit candidate per request. Remaining discarded files are retried by later uploads/discards.
  await clearOneArchitectureTemporary(input.projectId);
  return { discarded: true };
}
export async function architectureImage(
  actor: ProjectActor,
  projectId: number,
  key: string
) {
  await readable(actor, projectId);
  const row = repo.architectureFile(projectId, key);
  if (!row || row.state !== "published") notFound();
  return {
    bytes: await loadArchitectureImage(row),
    name: row.name,
    mimeType: row.mimeType,
  };
}
