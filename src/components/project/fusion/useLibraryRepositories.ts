import { useRef } from "react";
import { trpc } from "@/providers/trpc";
import type { RepositoryRecord } from "./LibraryData";

export function useLibraryRepositories(projectId: number, enabled: boolean) {
  const repositories = trpc.libraryRepositories.list.useQuery({projectId}, {enabled});
  const save = trpc.libraryRepositories.save.useMutation();
  const utils = trpc.useUtils();
  const pendingSave = useRef<{payload: string; operationId: string; projectId: number; draftId: string} | null>(null);

  async function saveRecord(record: RepositoryRecord, existing: boolean) {
    const fields = { projectId, id: existing ? record.id : null, expectedVersion: record.version ?? 0,
      name: record.name, branch: record.branch, url: record.url, maintainerId: record.maintainerId ?? null,
      description: record.description };
    const payload = JSON.stringify([record.id, fields]);
    const previous = pendingSave.current;
    if (previous?.projectId === projectId && previous.draftId === record.id && previous.payload !== payload) {
      const prior = await utils.client.libraryRepositories.verify.query({projectId, operationId: previous.operationId});
      if (prior) {
        await repositories.refetch();
        throw new Error("原操作已保存。请返回仓库列表，打开已保存记录继续编辑。");
      }
    }
    if (pendingSave.current?.payload !== payload) {
      pendingSave.current = {payload, projectId, draftId: record.id, operationId: crypto.randomUUID()};
    }
    const input = {...fields, operationId: pendingSave.current.operationId};
    let saved;
    try {
      saved = await save.mutateAsync(input);
    } catch (error) {
      const code = (error as { data?: { code?: string } } | null)?.data?.code;
      if (code && ["BAD_REQUEST", "FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND", "CONFLICT"].includes(code)) {
        pendingSave.current = null;
        await repositories.refetch();
        throw error;
      }
      saved = await utils.client.libraryRepositories.verify.query({projectId, operationId: input.operationId}).catch(() => null);
      if (!saved) {
        await repositories.refetch();
        throw error;
      }
    }
    if (!saved) throw new Error("未能确认保存结果，请重试");
    const confirmed = saved;
    utils.libraryRepositories.list.setData({projectId}, current => [confirmed, ...(current ?? []).filter(r => r.id !== confirmed.id)]);
    void utils.project.get.invalidate({projectId});
    pendingSave.current = null;
  }
  return { repositories, saveRecord };
}
