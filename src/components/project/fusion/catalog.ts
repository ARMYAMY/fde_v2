import { TRPCClientError } from "@trpc/client";
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  browserProjectId,
  browserSampleEnabled,
  isBrowserProject,
} from "./demo/enabled";
import { fusionStages } from "./stages";
import { trpc, type RouterOutputs } from "@/providers/trpc";

export type ProjectDetail = RouterOutputs["project"]["get"];
export const statusNames: Record<string, string> = {
  active: "进行中",
  on_hold: "暂停",
  completed: "已结项",
  archived: "已归档",
};
export type Presentation = {
  stage?: { name: string; baseStageId: number | null };
  blocked?: boolean;
  removedAt?: string;
  owner?: { id: number; name: string; baseOwnerId: number };
};
export function presentationValues(detail: ProjectDetail, extra: Presentation) {
  const project = detail.project;
  const sample = isBrowserProject(project.id);
  const owner =
    sample && extra.owner?.baseOwnerId === project.ownerUserId
      ? extra.owner
      : null;
  return {
    ownerId: owner?.id ?? project.ownerUserId,
    ownerName: owner?.name ?? detail.ownerName,
    stage:
      sample && extra.stage && extra.stage.baseStageId === project.stageId
        ? extra.stage.name
        : detail.stageName || (sample ? fusionStages[0] : "未设置"),
    status:
      (sample ? extra.blocked : project.isBlocked === 1) &&
      project.status === "active"
        ? "受阻"
        : (statusNames[project.status] ?? project.status),
  };
}

// A login in another tab changes the shared session cookie as well as the account snapshot.
export function useProjectSessionSync() {
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === "ai_fde_user" || event.key === null)
        window.location.reload();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
}

// The existing list API returns a cursor, but neither a total nor active memberships.
// Read only accessible rows, in bounded batches, so ordinary members are included in “我的项目”.
export function useProjectCatalog(
  userId: number | undefined,
  enabled: boolean
) {
  const utils = trpc.useUtils();
  return useQuery({
    queryKey: ["fusion-project-catalog", userId],
    enabled: Boolean(userId) && enabled,
    staleTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const result: ProjectDetail[] = [];
      let cursor: number | undefined;
      do {
        signal.throwIfAborted();
        const page = await utils.client.project.list.query(
          { cursor, limit: 100 },
          { signal }
        );
        for (let start = 0; start < page.items.length; start += 12) {
          signal.throwIfAborted();
          const details = await Promise.allSettled(
            page.items
              .slice(start, start + 12)
              .map(row =>
                utils.project.get.fetch({ projectId: row.id }, { staleTime: 0 })
              )
          );
          for (const detail of details) {
            if (detail.status === "fulfilled") {
              result.push(detail.value);
            } else {
              // Membership may change between listing a project and reading its team.
              const error = detail.reason;
              if (
                error instanceof TRPCClientError &&
                ["NOT_FOUND", "FORBIDDEN"].includes(error.data?.code)
              )
                continue;
              throw error;
            }
          }
        }
        cursor = page.nextCursor;
      } while (cursor !== undefined);
      if (
        browserSampleEnabled &&
        !result.some(d => d.project.id === browserProjectId)
      ) {
        result.unshift(
          await utils.project.get.fetch(
            { projectId: browserProjectId },
            { staleTime: 0 }
          )
        );
      }
      return result.sort(
        (a, b) =>
          Number(b.project.id === browserProjectId) -
            Number(a.project.id === browserProjectId) ||
          new Date(b.project.updatedAt ?? 0).getTime() -
            new Date(a.project.updatedAt ?? 0).getTime()
      );
    },
  });
}
