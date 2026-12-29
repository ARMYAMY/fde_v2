import { createHash } from "node:crypto";
import { extname } from "node:path";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { libraryFileLimit } from "@contracts/libraryUpload";
import { originalSelection, type OriginalSelection, type ProjectItemRef,
  type ProjectKnowledgeInput } from "@contracts/projectKnowledge";
import { inspectOriginalTarget, originalStillOwned, attachOriginalIn,
  type OriginalTarget, type PreparedFile } from "@db/repositories/project/knowledgeOriginals";
import { normalizeLibraryName } from "../../../domain/project/libraryMetadata";
import type { ProjectActor } from "../../../domain/project/access";
import type { AppTransaction } from "../../queries/connection";
import { projectFileRoot } from "../../core/project/projectFileRoot";
import { cleanLibraryOriginal, isLibraryOriginalKey } from "../../core/project/cleanLibraryOriginal";
import { verifiedLibraryMime } from "../../core/project/libraryFormat";
import { readLibraryOriginal } from "../../core/project/readLibraryOriginal";
import { storeLibraryOriginal } from "../../core/project/storeLibraryOriginal";
import { assertProjectMemoryWriteEnabled, assertProjectSpaceEnabled } from "../../services/featureFlags";

type Ref = ProjectKnowledgeInput["sourceRefs"][number];
type Staged = Ref & { kind: "staged"; archiveOriginal: true };

// Narrow structural view of #381's server-side materialStore. The caller supplies
// an actor/draft-bound store, never bytes, paths or filenames from adoption JSON.
type MaterialStore = {
  list(): ReadonlyArray<{ name: string; status: string; ref?: Ref }>;
  original(ref: Staged): Promise<Buffer>;
  resolveIn(tx: AppTransaction, ref: Staged, purpose: "archive"): Ref & { canArchive: boolean; status: string };
};
export type OriginalPreparation = OriginalTarget & {
  selected: OriginalSelection[];
  materials: MaterialStore;
  authorizeIn(tx: AppTransaction): boolean;
};
type Entry = { item: OriginalSelection; file: PreparedFile; authorize(tx: AppTransaction): boolean };
type State = { context: OriginalTarget; entries: Entry[] };
const active = new WeakMap<PreparedOriginals, State>();
// An opaque, single-use capability, valid only inside the synchronous commit callback.
const seal = Symbol("verified project originals");
export type PreparedOriginals = { readonly [seal]: true };

function conflict(): never {
  throw new TRPCError({ code: "CONFLICT", message: "原件、归属或选择已变化，请重新核对" });
}
function same(a: Ref, b: Ref) {
  return a.sourceId === b.sourceId && a.version === b.version && a.digest === b.digest;
}

export async function withProjectOriginals<T>(
  options: OriginalPreparation, commit: (prepared: PreparedOriginals) => T
): Promise<T> {
  assertProjectSpaceEnabled();
  assertProjectMemoryWriteEnabled();
  const { materials, authorizeIn, projectId } = options;
  const context: OriginalTarget = {
    projectId, target: { ...options.target }, key: { ...options.key }, customerGroupId: options.customerGroupId,
  };
  const selected = z.array(originalSelection).min(1).max(30).parse(options.selected);
  if (!Number.isSafeInteger(projectId) || projectId <= 0 ||
      new Set(selected.map(item => item.sourceRefs[0].sourceId)).size !== selected.length) conflict();
  const entries: Entry[] = [];
  const files = new Map<string, PreparedFile>();
  const root = projectFileRoot();
  try {
    for (const item of selected) {
      const source = item.sourceRefs[0];
      const ref: Staged = { ...source, kind: "staged", archiveOriginal: true };
      const authorize = (tx: AppTransaction) => {
        if (authorizeIn(tx) !== true) return false;
        const resolved = materials.resolveIn(tx, ref, "archive");
        return resolved.status === "ready" && resolved.canArchive === true && same(source, resolved);
      };
      const existing = inspectOriginalTarget(context, ref.digest, authorize);
      const info = materials.list().find(row => row.status === "ready" && row.ref && same(row.ref, ref));
      if (!info || !info.name || info.name.length > 200 || /[\\/]/.test(info.name)) conflict();
      const bytes = await materials.original(ref);
      if (!bytes.length || bytes.length > libraryFileLimit)
        throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: "入档原件须非空且不超过 50 MiB" });
      if (createHash("sha256").update(bytes).digest("hex") !== ref.digest) conflict();
      const extension = extname(info.name).slice(1).toLowerCase();
      const mimeType = verifiedLibraryMime(extension, bytes);
      if (!mimeType) throw new TRPCError({ code: "UNSUPPORTED_MEDIA_TYPE", message: "文件内容与格式不匹配" });
      const title = normalizeLibraryName(info.name, info.name);
      let file = files.get(source.digest);
      if (!file) {
        if (existing && (existing.archivedAt || existing.sourceType !== "file" || !existing.storageKey ||
            !isLibraryOriginalKey(existing.storageKey) || !existing.storageKey.startsWith(projectId + "/") ||
            existing.fileSize !== bytes.length)) conflict();
        const storageKey = existing?.storageKey ?? (await storeLibraryOriginal(
          root, projectId, extension, bytes, context.key.requestId,
          key => ({ duplicate: false, storageKey: key })
        )).storageKey;
        file = {
          storageKey, fileSize: bytes.length, fileSha256: source.digest,
          existing: existing && { id: existing.id, version: existing.version },
          row: { projectId, title, originalFileName: info.name, occurredAt: new Date(),
            fileSize: bytes.length, fileSha256: source.digest, mimeType, materialStage: null },
        };
        files.set(source.digest, file);
      }
      entries.push({ item, file, authorize });
    }
    // Verify even a reused original. Immediately enter the caller's write transaction
    // after the last read, without awaiting anything inside the SQLite transaction.
    for (const file of files.values()) await readLibraryOriginal(root, file.storageKey, file);
    const token: PreparedOriginals = { [seal]: true };
    active.set(token, { context, entries });
    try {
      const result = commit(token);
      if (result instanceof Promise) throw new Error("联合事务回调必须同步执行");
      return result;
    } finally {
      active.delete(token);
    }
  } finally {
    // Only compensate our unregistered, server-generated copies. A late receipt
    // error cannot unlink an already committed document or the #381 draft.
    for (const file of files.values()) {
      if (file.existing) continue;
      try {
        if (!originalStillOwned(file.storageKey)) await cleanLibraryOriginal(root, file);
      } catch {
        console.error("knowledge_original_cleanup_pending", { projectId, storageKey: file.storageKey });
      }
    }
  }
}

export function claimOriginals(
  tx: AppTransaction, actor: ProjectActor, input: ProjectKnowledgeInput, token?: PreparedOriginals
) {
  const selected = input.items.filter((item): item is OriginalSelection => item.kind === "source_document");
  if (!selected.length && token === undefined) return undefined;
  const state = token && active.get(token);
  if (!state || !token) conflict();
  active.delete(token);
  const { context, entries } = state;
  const { target, key, projectId } = context;
  if (actor.id !== key.actorId || key.reviewId !== input.reviewId || key.requestId !== input.requestId ||
      (context.customerGroupId !== undefined && context.customerGroupId !== input.customerGroupId) ||
      (target.kind === "new"
        ? input.target.kind !== "new" || target.name !== input.target.name
        : input.target.kind !== "existing" || target.id !== input.target.id || target.version !== input.target.version) ||
      selected.length !== entries.length) conflict();
  for (const [index, { item, authorize }] of entries.entries()) {
    const candidate = selected[index];
    if (candidate.candidateKey !== item.candidateKey || !same(candidate.sourceRefs[0], item.sourceRefs[0])) conflict();
    if (!authorize(tx)) throw new TRPCError({ code: "FORBIDDEN" });
  }
  return {
    reservation: target.kind === "new" ? { key, projectId } : undefined,
    register(id: number, version: number, refs: ProjectItemRef[]) {
      if (id !== projectId) conflict();
      for (const { item, file, authorize } of entries) {
        const result = attachOriginalIn(tx, actor, version, item.sourceRefs[0], file, key.requestId, authorize);
        version = result.projectVersion;
        refs.push({ candidateKey: item.candidateKey, kind: "source_document", id: result.id, version: result.version });
      }
      return version;
    },
  };
}
