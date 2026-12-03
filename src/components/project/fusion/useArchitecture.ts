import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/hooks/useAuth";
import { isBrowserProject } from "./demo/enabled";
import {
  readArchitectureImage,
  writeArchitectureImages,
} from "./OverviewMedia";
import type { Architecture, Diagram } from "./OverviewData";
import type { ArchitectureCommit } from "@contracts/projectArchitecture";

type Pending = {
  request: ArchitectureCommit;
  system: Diagram[];
  business: Diagram[];
  uploads: string[];
};
export function architectureImageUrl(projectId: number, key: string) {
  return `/api/project-architecture/${projectId}/images/${encodeURIComponent(key)}`;
}
// Transient upload state must not advance the project's displayed last-updated time.
function usePendingArchitecture(userId: number, projectId: number) {
  const key = `fde:architecture-draft:${userId}:${projectId}`;
  const event = "fde:architecture-draft-change";
  const subscribe = useCallback((listener: () => void) => {
    window.addEventListener("storage", listener);
    window.addEventListener(event, listener);
    return () => {
      window.removeEventListener("storage", listener);
      window.removeEventListener(event, listener);
    };
  }, []);
  const raw = useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(key),
    () => null
  );
  const pending = useMemo(() => {
    try {
      return raw ? (JSON.parse(raw) as Pending) : null;
    } catch {
      return null;
    }
  }, [raw]);
  const setPending = useCallback(
    (value: Pending | null) => {
      if (value) localStorage.setItem(key, JSON.stringify(value));
      else localStorage.removeItem(key);
      window.dispatchEvent(new Event(event));
    },
    [key]
  );
  return [pending, setPending] as const;
}
export function useArchitecture(projectId: number) {
  const { user } = useAuth();
  const userId = user?.id ?? 0;
  const server = !isBrowserProject(projectId);
  const utils = trpc.useUtils();
  const query = trpc.project.getArchitecture.useQuery(
    { projectId },
    { enabled: server, retry: false }
  );
  const commit = trpc.project.saveArchitecture.useMutation();
  const discard = trpc.project.discardArchitectureDraft.useMutation();
  const [pending, setPending] = usePendingArchitecture(userId, projectId);
  const draft = useRef({ id: "", version: 0 });
  const [unconfirmed, setUnconfirmed] = useState(false);
  async function refresh() {
    await Promise.all([
      utils.project.getArchitecture.invalidate({ projectId }),
      utils.project.getOverview.invalidate({ projectId }),
      utils.project.get.invalidate({ projectId }),
      utils.project.list.invalidate(),
    ]);
  }
  async function operation(request: ArchitectureCommit) {
    return utils.project.getArchitectureOperation.fetch(
      { projectId, operationId: request.operationId },
      { staleTime: 0 }
    );
  }
  async function begin() {
    if (pending) {
      const applied = await operation(pending.request);
      if (applied) {
        setPending(null);
        setUnconfirmed(false);
        await refresh();
      } else {
        draft.current = {
          id: pending.request.draftId,
          version: pending.request.expectedVersion,
        };
        const files = new Map<string, File>();
        for (const id of pending.uploads) {
          const blob = await readArchitectureImage(userId, projectId, id);
          const picture = [...pending.system, ...pending.business].find(
            item => item.id === id
          );
          if (blob && picture)
            files.set(id, new File([blob], picture.name, { type: blob.type }));
        }
        return {
          architecture: {
            system: pending.system,
            business: pending.business,
          } as Architecture,
          files,
        };
      }
    }
    const data = await utils.project.getArchitecture.fetch(
      { projectId },
      { staleTime: 0 }
    );
    draft.current = { id: crypto.randomUUID(), version: data.version };
    return {
      architecture: {
        system: data.system,
        business: data.business,
      } as Architecture,
      files: new Map<string, File>(),
    };
  }
  async function save(architecture: Architecture, files: Map<string, File>) {
    if (!userId || !draft.current.id) throw Error("请重新打开架构图片编辑");
    if (pending) {
      const applied = await operation(pending.request);
      if (applied) {
        setPending(null);
        setUnconfirmed(false);
        await refresh();
        throw Error("上次保存已成功，请重新打开后核对最新图片");
      }
    }
    const body = {
      projectId,
      expectedVersion: draft.current.version,
      draftId: draft.current.id,
      system: architecture.system.map(i => i.id),
      business: architecture.business.map(i => i.id),
    };
    const same =
      pending &&
      JSON.stringify({ ...pending.request, operationId: undefined }) ===
        JSON.stringify({ ...body, operationId: undefined });
    const request = {
      ...body,
      operationId: same ? pending.request.operationId : crypto.randomUUID(),
    };
    await writeArchitectureImages(userId, projectId, files, []);
    const uploads = [
      ...new Set([...(pending?.uploads ?? []), ...files.keys()]),
    ].filter(id => [...body.system, ...body.business].includes(id));
    setPending({
      request,
      system: architecture.system,
      business: architecture.business,
      uploads,
    });
    for (const key of uploads) {
      const picture = [...architecture.system, ...architecture.business].find(
        i => i.id === key
      )!;
      const file =
        files.get(key) ?? (await readArchitectureImage(userId, projectId, key));
      if (!file) throw Error("找不到待上传原图，请取消本次编辑后重新选择图片");
      const data = new FormData();
      data.set("key", key);
      data.set("draftId", request.draftId);
      data.set("file", file, picture.name);
      const response = await fetch(
        `/api/project-architecture/${projectId}/uploads`,
        { method: "POST", credentials: "include", body: data }
      );
      if (!response.ok) {
        const problem = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw Error(problem?.error || "图片上传失败，请重试");
      }
    }
    try {
      await commit.mutateAsync(request);
    } catch (error) {
      const result = await operation(request).catch(() => undefined);
      if (!result) {
        setUnconfirmed(result === undefined);
        if (result === undefined)
          throw Error("保存结果未确认，请恢复连接后重试核对；本次编辑已保留");
        throw error;
      }
    }
    setUnconfirmed(false);
    setPending(null);
    // Local temporary cleanup must not turn a confirmed server publication into a reported failure.
    await writeArchitectureImages(userId, projectId, new Map(), uploads).catch(
      () => undefined
    );
    await refresh();
  }
  async function cancel() {
    if (pending) {
      // Confirm a possibly applied publication before abandoning its staging session.
      const before = await operation(pending.request);
      await discard.mutateAsync({
        projectId,
        draftId: pending.request.draftId,
      });
      const applied = before ?? (await operation(pending.request));
      setPending(null);
      setUnconfirmed(false);
      await refresh();
      await writeArchitectureImages(
        userId,
        projectId,
        new Map(),
        pending.uploads
      ).catch(() => undefined);
      return !!applied;
    }
  }
  return { query, begin, save, cancel, pending, unconfirmed, server };
}
