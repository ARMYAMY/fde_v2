import { and, eq, sql } from "drizzle-orm";
import { getDb, type AppTransaction } from "../../../api/queries/connection";
import { sourceDocuments, projectEvents } from "../../schema";
import type {
  CleanupRetry,
  PurgeResult,
} from "../../../contracts/projectLibraryPurge";
import { readLibraryEntries } from "./libraryRepositories";
import { recycleOperations } from "./libraryRecycle";
import {
  bindingHistory,
  hasLibraryFileEvidence,
  libraryFileOwners,
} from "./libraryPurgeReferences";

export type PurgeOriginal = {
  storageKey: string;
  fileSize: number | null;
  fileSha256: string | null;
};
export type PurgeReceipt = PurgeResult & {
  confirmationToken: string;
  expectedVersion: number;
  original: PurgeOriginal | null;
  lease: { token: string; until: number } | null;
  cleanupAttempts: number;
  lastFailedAt: string | null;
};
const receiptKey = (scope: Pick<CleanupRetry, "projectId" | "operationId">) =>
  `library-purge:${scope.projectId}:${scope.operationId}`;

function operations(tx: AppTransaction, projectId: number) {
  const recycle = recycleOperations(tx, projectId);
  return {
    ...recycle,
    receiptKey,
    file(id: number) {
      return tx
        .select()
        .from(sourceDocuments)
        .where(
          and(
            eq(sourceDocuments.id, id),
            eq(sourceDocuments.projectId, projectId)
          )
        )
        .get();
    },
    referenced: (id: number) => hasLibraryFileEvidence(tx, id),
    owners: (key: string, exceptId: number) =>
      libraryFileOwners(tx, key, exceptId),
    repository: (id: string) => readLibraryEntries(tx, projectId, true, id)[0],
    history: (id: number) => bindingHistory(tx, id),
    removeFile(id: number) {
      tx.delete(sourceDocuments)
        .where(
          and(
            eq(sourceDocuments.id, id),
            eq(sourceDocuments.projectId, projectId)
          )
        )
        .run();
    },
    removeRepository(id: string) {
      if (id.startsWith("link:")) {
        tx.run(
          sql`DELETE FROM library_repositories WHERE project_id=${projectId} AND id=${id}`
        );
        return;
      }
      const bindingId = Number(id.slice(7));
      tx.run(
        sql`DELETE FROM library_repositories WHERE project_id=${projectId} AND binding_id=${bindingId}`
      );
      tx.run(
        sql`DELETE FROM integration_sync_state WHERE repository_id=${bindingId}`
      );
      if (bindingHistory(tx, bindingId).events > 0) {
        // Keep the local FK anchor for historical external event links.
        tx.run(
          sql`UPDATE project_repositories SET status='archived', version=version+1 WHERE project_id=${projectId} AND id=${bindingId}`
        );
      } else {
        tx.run(
          sql`DELETE FROM project_repositories WHERE project_id=${projectId} AND id=${bindingId}`
        );
      }
    },
    lookup(input: CleanupRetry) {
      const event = recycle.receipt(receiptKey(input));
      return event?.actionType === "library.purged"
        ? { actorId: event.createdBy, data: event.metadataJson as PurgeReceipt }
        : null;
    },
    saveReceipt(key: string, data: PurgeReceipt) {
      tx.update(projectEvents)
        .set({ metadataJson: data })
        .where(
          and(
            eq(projectEvents.uniqueKey, key),
            eq(projectEvents.projectId, projectId)
          )
        )
        .run();
    },
    pending() {
      return tx
        .select({ data: projectEvents.metadataJson })
        .from(projectEvents)
        .where(
          and(
            eq(projectEvents.projectId, projectId),
            eq(projectEvents.actionType, "library.purged"),
            sql`json_extract(${projectEvents.metadataJson},'$.cleanup')='pending'`
          )
        )
        .orderBy(projectEvents.id)
        .all()
        .map(row => row.data as PurgeReceipt);
    },
  };
}

export type PurgeStore = ReturnType<typeof operations>;
export function libraryPurgeTransaction<T>(
  projectId: number,
  write: boolean,
  work: (store: PurgeStore) => T
) {
  return getDb().transaction(tx => work(operations(tx, projectId)), {
    behavior: write ? "immediate" : "deferred",
  });
}
