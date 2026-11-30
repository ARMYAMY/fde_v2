import {
  useCallback,
  useMemo,
  useSyncExternalStore,
  type SetStateAction,
} from "react";
import { useAuth } from "@/hooks/useAuth";
import { useNotify } from "@/components/common/AppNotifications";

const changeEvent = "fde:project-local-change";
function projectKey(userId: number, projectId: number) {
  return "fde:project-ui:v1:" + userId + ":" + projectId;
}
function readValues(
  userId: number,
  projectId: number
): Record<string, unknown> {
  const raw = localStorage.getItem(projectKey(userId, projectId));
  return raw === null ? {} : JSON.parse(raw);
}

export function readProjectLocal<T>(
  userId: number,
  projectId: number,
  section: string,
  initial: T
): T {
  const values = readValues(userId, projectId);
  if (Object.hasOwn(values, section)) return values[section] as T;
  const previous = localStorage.getItem(
    projectKey(userId, projectId) + ":" + section
  );
  return previous === null ? initial : (JSON.parse(previous) as T);
}

/** A single localStorage commit keeps review decisions, history and affected project fields together. */
export function mutateProjectLocalBatch(
  userId: number,
  projectId: number,
  sections: Record<string, unknown>
) {
  if (!userId || !projectId) throw Error("请先打开有权访问的项目");
  const key = projectKey(userId, projectId);
  localStorage.setItem(
    key,
    JSON.stringify({
      ...readValues(userId, projectId),
      ...sections,
      ...(Object.keys(sections).some(section => section !== "organizer")
        ? { localUpdatedAt: new Date().toISOString() }
        : {}),
    })
  );
  window.dispatchEvent(new CustomEvent(changeEvent, { detail: key }));
}

export function writeProjectLocal<T>(
  userId: number,
  projectId: number,
  section: string,
  value: T
) {
  mutateProjectLocalBatch(userId, projectId, { [section]: value });
}

export function useProjectLocal<T>(
  projectId: number,
  section: string,
  initial: T
): [T, (next: SetStateAction<T>) => void] {
  const { user } = useAuth();
  const notify = useNotify();
  const userId = user?.id ?? 0;
  const key = projectKey(userId, projectId);
  const legacyKey = key + ":" + section;
  const subscribe = useCallback(
    (refresh: () => void) => {
      const changed = (e: Event) => {
        const observed =
          e instanceof StorageEvent ? e.key : (e as CustomEvent<string>).detail;
        if (observed === null || observed === key || observed === legacyKey)
          refresh();
      };
      window.addEventListener("storage", changed);
      window.addEventListener(changeEvent, changed);
      return () => {
        window.removeEventListener("storage", changed);
        window.removeEventListener(changeEvent, changed);
      };
    },
    [key, legacyKey]
  );
  const raw = useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(key),
    () => null
  );
  const legacy = useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(legacyKey),
    () => null
  );
  const value = useMemo(() => {
    const current: Record<string, T> = raw === null ? {} : JSON.parse(raw);
    return Object.hasOwn(current, section)
      ? current[section]
      : legacy === null
        ? initial
        : (JSON.parse(legacy) as T);
  }, [raw, section, legacy, initial]);
  const save = useCallback(
    (next: SetStateAction<T>) => {
      try {
        const updated =
          typeof next === "function"
            ? (next as (v: T) => T)(
                readProjectLocal(userId, projectId, section, initial)
              )
            : next;
        writeProjectLocal(userId, projectId, section, updated);
      } catch (e) {
        notify.error(
          "保存失败",
          "浏览器未能保存这次修改，请检查可用空间后重试。"
        );
        throw e;
      }
    },
    [userId, projectId, section, initial, notify]
  );
  return [value, save];
}
