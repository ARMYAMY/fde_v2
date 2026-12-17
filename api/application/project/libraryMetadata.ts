import { hasProjectGrant } from "../../../db/repositories/access/grants";
import { readLibraryStorageUsage } from "../../../db/repositories/project/libraryCapacity";
import { requireProjectAccess } from "../../services/projectMemoryAccess";
import { TRPCError } from "@trpc/server";
import { canEditProject, type ProjectActor } from "../../../domain/project/access";
import { libraryCounts, libraryNameKey, normalizeLibraryName } from "../../../domain/project/libraryMetadata";
import { libraryMetadataTransaction, type LibraryMetadataStore, type MetadataPatch } from "../../../db/repositories/project/libraryMetadata";
import type { LibraryMetadataInput } from "../../../contracts/libraryMetadata";
function access(store: LibraryMetadataStore, actor: ProjectActor, projectId: number, edit = false) {
  const user = store.account(actor.id);
  if (user?.status !== "approved" || user.mustChangePassword) throw new TRPCError({code:"FORBIDDEN"});
  const project = store.project(user,projectId);
  if (!project) throw new TRPCError({code:"NOT_FOUND"});
  const member = store.member(projectId,user.id) ?? null;
  if (edit && !canEditProject(user,project,member)) throw new TRPCError({code:"FORBIDDEN"});
  return {project, canReadRaw:user.role === "admin" || member !== null};
}
export function listLibrarySources(actor: ProjectActor, input: {projectId:number;includeArchived:boolean}) {
  return libraryMetadataTransaction(store => {
    const {canReadRaw} = access(store,actor,input.projectId);
    // An approved project reader gets active library files only. Do not extend
    // the broader raw-data flag used by the organizer and project export.
    const granted = !canReadRaw && hasProjectGrant(actor.id, input.projectId);
    const rows = store.list(input.projectId, !granted && input.includeArchived);
    const active = rows.filter(row => !row.archivedAt);
    return {
      canReadRaw,
      ...(granted ? { grantedFileIds: active.filter(row => row.storageKey).map(row => row.id) } : {}),
      counts: libraryCounts(active),
      items: rows.map(row => canReadRaw ? row : {
        ...row, storageKey: null, externalUrl: null,
        contentText: granted && !row.archivedAt ? row.contentText : null,
        originalFileName: granted && !row.archivedAt ? row.originalFileName : null,
      }),
    };
  });
}
export function updateLibraryMetadata(actor: ProjectActor, input: LibraryMetadataInput) {
  return libraryMetadataTransaction(store => {
    const current = store.source(input.sourceDocumentId);
    if (!current || current.archivedAt) throw new TRPCError({code:"NOT_FOUND",message:"资料不存在或已归档"});
    const {project} = access(store,actor,current.projectId,true);
    if (project.version !== input.expectedProjectVersion || current.version !== input.expectedVersion)
      throw new TRPCError({code:"CONFLICT",message:"资料或项目已更新，请核对后重新保存，输入已保留"});
    const patch: MetadataPatch = {};
    if (input.title !== undefined) {
      try { patch.title = normalizeLibraryName(input.title,current.originalFileName); }
      catch (error) {throw new TRPCError({code:"BAD_REQUEST",message:(error as Error).message});}
      if (store.list(project.id).some(row => row.id !== current.id && libraryNameKey(row.title,row.originalFileName) === libraryNameKey(patch.title!,current.originalFileName)))
        throw new TRPCError({code:"CONFLICT",message:"项目中已有同名资料"});
    }
    if (input.materialStage !== undefined) patch.materialStage=input.materialStage;
    if (input.summary !== undefined) patch.summary=input.summary;
    if (input.occurredAt !== undefined) patch.occurredAt=input.occurredAt;
    const updated=store.update(current.id,input.expectedVersion,patch);
    if (!updated) throw new TRPCError({code:"CONFLICT"});
    store.record({project,actorId:actor.id,entityType:"source_document",entityId:current.id,action:"source.updated",eventType:"source",title:`更新资料：${updated.title}`,occurredAt:updated.occurredAt,uniqueKey:`source:${current.id}:v${updated.version}`,beforeJson:{title:current.title,materialStage:current.materialStage,summary:current.summary},afterJson:{title:updated.title,materialStage:updated.materialStage,summary:updated.summary}});
    return updated;
  });
}

export async function getLibraryStorageUsage(actor: ProjectActor, projectId: number) {
  await requireProjectAccess(actor, projectId, "read");
  return readLibraryStorageUsage();
}
