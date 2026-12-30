import { readLibraryStorageUsage } from "../../../db/repositories/project/libraryCapacity";
import { requireProjectAccess } from "../../services/projectMemoryAccess";
import { TRPCError } from "@trpc/server";
import { canEditProject, type ProjectActor } from "../../../domain/project/access";
import { libraryWriteIdentity } from "../../core/project/libraryWriteIdentity";
import { libraryCounts, libraryNameKey, normalizeLibraryName } from "../../../domain/project/libraryMetadata";
import { libraryMetadataTransaction, type LibraryMetadataStore, type MetadataPatch } from "../../../db/repositories/project/libraryMetadata";
import type { LibraryMetadataInput } from "../../../contracts/libraryMetadata";
function access(store: LibraryMetadataStore, actor: ProjectActor, projectId: number, edit = false) {
  const user = store.account(actor.id);
  if (user?.status !== "approved") throw new TRPCError({code:"FORBIDDEN"});
  const project = store.project(user,projectId);
  if (!project) throw new TRPCError({code:"NOT_FOUND"});
  const member = store.member(projectId,user.id) ?? null;
  if (edit && !canEditProject(user,project,member)) throw new TRPCError({code:"FORBIDDEN"});
  return {project, writerRole: user.role, mustChangePassword: user.mustChangePassword, canReadRaw:user.role === "admin" || member !== null};
}
export function listLibrarySources(actor: ProjectActor, input: {projectId:number;includeArchived:boolean}) {
  return libraryMetadataTransaction(store => {
    const {canReadRaw} = access(store,actor,input.projectId);
    const rows = store.list(input.projectId,input.includeArchived);
    return {canReadRaw, counts:libraryCounts(rows.filter(row => !row.archivedAt)), items:rows.map(row => canReadRaw ? row : {...row,contentText:null,externalUrl:null,storageKey:null,originalFileName:null})};
  });
}
export function updateLibraryMetadata(actor: ProjectActor, input: LibraryMetadataInput) {
  return saveMetadata(actor, input).item;
}

type FileEdit = Omit<LibraryMetadataInput, "summary" | "occurredAt"> & { projectId: number; operationId: string };

export function updateProjectFileMetadata(actor: ProjectActor, input: FileEdit) {
  const { projectId, operationId, sourceDocumentId, expectedProjectVersion, expectedVersion, title, materialStage } = input;
  return saveMetadata(actor, { sourceDocumentId, expectedProjectVersion, expectedVersion, title, materialStage }, {
    projectId,
    key: `mcp-library-metadata:${libraryWriteIdentity("metadata", [actor.id, operationId])}`,
    fingerprint: libraryWriteIdentity("metadata", [projectId, sourceDocumentId, expectedProjectVersion, expectedVersion, title, materialStage]),
  });
}

function saveMetadata(actor: ProjectActor, input: LibraryMetadataInput,
  operation?: { projectId: number; key: string; fingerprint: string }) {
  return libraryMetadataTransaction(store => {
    const current = store.source(input.sourceDocumentId, operation?.projectId);
    if (!current || current.archivedAt ||
        (operation && (!["file", "upload"].includes(current.sourceType) || !current.storageKey || !current.originalFileName)))
      throw new TRPCError({code:"NOT_FOUND",message:"资料不存在或已归档"});
    const { project, writerRole, mustChangePassword } = access(store, actor, current.projectId, true);
    if (operation && (mustChangePassword || writerRole !== actor.role))
      throw new TRPCError({ code: "FORBIDDEN", message: "账号权限已变化，请重新认证" });
    // Check current access before acknowledging a lost response. Never replay over a later edit.
    const receipt = operation && store.metadataReceipt(operation.key);
    if (operation && receipt) {
      if (receipt.actorId !== actor.id || receipt.projectId !== project.id ||
          receipt.action !== "source.updated" || receipt.targetId !== current.id ||
          receipt.data?.fingerprint !== operation.fingerprint || current.version !== input.expectedVersion + 1)
        throw new TRPCError({ code: "CONFLICT", message: "操作参数或资料版本已变化，请重新查询资料" });
      return { item: current, projectVersion: project.version, replayed: true };
    }
    if (project.version !== input.expectedProjectVersion || current.version !== input.expectedVersion)
      throw new TRPCError({code:"CONFLICT",message:"资料或项目已更新，请核对后重新保存，输入已保留"});
    const patch: MetadataPatch = {};
    if (input.title !== undefined) {
      try { patch.title = normalizeLibraryName(input.title,current.originalFileName); }
      catch (error) {throw new TRPCError({code:"BAD_REQUEST",message:(error as Error).message});}
      const nameKey = libraryNameKey(patch.title, current.originalFileName);
      if (store.activeNames(project.id).some(row => row.id !== current.id && libraryNameKey(row.title, row.originalFileName) === nameKey))
        throw new TRPCError({code:"CONFLICT",message:"项目中已有同名资料"});
    }
    if (input.materialStage !== undefined) patch.materialStage=input.materialStage;
    if (input.summary !== undefined) patch.summary=input.summary;
    if (input.occurredAt !== undefined) patch.occurredAt=input.occurredAt;
    const updated=store.update(current.id,input.expectedVersion,patch);
    if (!updated) throw new TRPCError({code:"CONFLICT"});
    store.record({
      project, actorId: actor.id, entityType: "source_document", entityId: current.id,
      action: "source.updated", eventType: "source", title: `更新资料：${updated.title}`, occurredAt: updated.occurredAt,
      uniqueKey: operation?.key ?? `source:${current.id}:v${updated.version}`,
      metadata: operation ? { fingerprint: operation.fingerprint } : null,
      beforeJson: { title: current.title, materialStage: current.materialStage, summary: current.summary },
      afterJson: { title: updated.title, materialStage: updated.materialStage, summary: updated.summary },
    });
    return { item: updated, projectVersion: project.version + 1, replayed: false };
  });
}

export async function getLibraryStorageUsage(actor: ProjectActor, projectId: number) {
  await requireProjectAccess(actor, projectId, "read");
  return readLibraryStorageUsage();
}
