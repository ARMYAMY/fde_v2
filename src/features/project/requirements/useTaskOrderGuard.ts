import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";

type Guard = {
  session: symbol;
  pending: number;
  read: number;
  versionMissing: boolean;
};

function initialGuard(): Guard {
  return { session: Symbol(), pending: 0, read: 0, versionMissing: false };
}

// Requirements and plan tabs remount independently. Keep only the edit guard
// in session memory so the original request can release it after a tab switch.
export function useTaskOrderGuard(projectId: number) {
  const { user } = useAuth();
  const cache = useQueryClient();
  const queryKey = ["task-order-guard", user?.id, projectId] as const;
  const { data } = useQuery<Guard>({
    queryKey, queryFn: skipToken, initialData: initialGuard, gcTime: Infinity,
  });

  // Login/logout clears the QueryClient. Old callbacks must not recreate or
  // release a newer session's guard, even when the same account signs in again.
  function update(change: (current: Guard) => Guard) {
    return cache.setQueryData<Guard>(queryKey, current =>
      current && current.session === data?.session ? change(current) : undefined
    );
  }
  function blocksEdit() {
    const current = cache.getQueryData<Guard>(queryKey);
    return !current || current.session !== data?.session || current.pending > 0 || current.versionMissing;
  }
  function beginOrder() {
    if (!update(current => ({ ...current, pending: current.pending + 1 }))) return;
    return () => {
      update(current => ({ ...current, pending: current.pending - 1 }));
    };
  }
  async function confirmVersion(read: () => Promise<boolean>) {
    const attempt = update(current => ({ ...current, read: current.read + 1 }));
    if (!attempt) return;
    const confirmed = await read().catch(() => false);
    update(current => current.read === attempt.read
      ? { ...current, versionMissing: !confirmed }
      : current);
  }
  return {
    sorting: (data?.pending ?? 0) > 0,
    versionMissing: data?.versionMissing ?? true,
    blocksEdit,
    beginOrder,
    confirmVersion,
  };
}
