import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import type { AppTransaction } from "../../../api/queries/connection";
import { hasRepositoryConflict } from "../../../domain/project/libraryRepositories";
import { integrationSyncState, projectRepositories } from "../../schema";
import { readLibraryEntries } from "./libraryRepositories";

export function createRecycleRepositoryStore(
  tx: AppTransaction,
  projectId: number
) {
  return {
    readVersion(id: string) {
      return readLibraryEntries(tx, projectId, true, id)[0]?.version;
    },
    change(id: string, expectedVersion: number, action: "recycle" | "restore") {
      const [record] = readLibraryEntries(tx, projectId, true, id);
      if (!record) {
        if (action === "restore")
          throw new TRPCError({
            code: "CONFLICT",
            message: "原仓库记录或 GitHub 绑定已失效，无法恢复",
          });
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "仓库不存在或绑定已失效",
        });
      }
      if (record.version !== expectedVersion)
        throw new TRPCError({
          code: "CONFLICT",
          message: "仓库已发生变化，请重新核对",
        });
      if (
        action === "restore" &&
        hasRepositoryConflict(readLibraryEntries(tx, projectId, true), record)
      )
        throw new TRPCError({
          code: "CONFLICT",
          message: "项目内已有同名或相同地址的仓库，无法恢复",
        });

      // Metadata and binding revisions compose the version seen by the library.
      // Advancing the binding revision invalidates pre-recycle network responses
      // even if the same binding is subsequently restored and starts a new sync.
      if (id.startsWith("github:")) {
        const bindingId = Number(id.slice(7));
        tx.update(projectRepositories)
          .set({
            version: sql`${projectRepositories.version} + 1`,
          })
          .where(
            and(
              eq(projectRepositories.projectId, projectId),
              eq(projectRepositories.id, bindingId)
            )
          )
          .run();
        if (action === "recycle") {
          tx.update(integrationSyncState)
            .set({
              status: "idle",
              version: sql`${integrationSyncState.version} + 1`,
            })
            .where(
              and(
                eq(integrationSyncState.repositoryId, bindingId),
                eq(integrationSyncState.status, "running")
              )
            )
            .run();
        }
      } else {
        tx.run(
          sql`UPDATE library_repositories SET version=version+1 WHERE project_id=${projectId} AND id=${id}`
        );
      }
      return { name: record.name, version: record.version + 1 };
    },
  };
}
