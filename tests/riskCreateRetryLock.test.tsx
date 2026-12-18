// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ create: vi.fn(), defaults: vi.fn(), invalidate: vi.fn(), pending: false }));
vi.mock("../src/providers/trpc", async () => {
  const { useMutation } = await import("@tanstack/react-query");
  const invalidation = { invalidate: api.invalidate };
  return { trpc: {
    useUtils: () => ({
      projectRisk: { createDefaults: { fetch: api.defaults }, list: invalidation, people: invalidation },
      project: { get: invalidation, getOverview: invalidation, list: invalidation },
    }),
    project: {
      featureFlags: { useQuery: () => ({ data: { projectMemoryWrite: true } }) },
      get: { useQuery: () => ({ data: { abilities: { canEdit: true, canManage: true } } }) },
    },
    projectRisk: {
      list: { useQuery: () => ({ data: [], isLoading: false }) },
      people: { useQuery: () => ({ data: { risks: [], eligible: [] } }) },
      create: { useMutation: function useCreate() {
        const value = useMutation({ mutationFn: api.create, retry: false });
        api.pending = value.isPending;
        return value;
      } },
      update: { useMutation: () => ({ isPending: false }) },
    },
  } };
});
vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1 } }) }));
vi.mock("../src/components/common/AppConfirm", () => ({ useConfirm: () => vi.fn() }));
vi.mock("../src/components/common/AppNotifications", () => ({ useNotify: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../src/components/project/fusion/localState", () => ({ useProjectLocal: () => [{}, vi.fn()] }));
vi.mock("../src/components/project/fusion/demo/enabled", () => ({ isBrowserProject: () => false }));
vi.mock("../src/features/project/risk/RiskDeletionCleanup", () => ({ RiskDeletionCleanup: () => null }));
import { FusionRisks } from "../src/components/project/fusion/Risks";

beforeEach(() => {
  vi.resetAllMocks();
  api.pending = false;
});

it("does not expose an actionable retry while failed-create refresh still holds the operation lock", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let releaseRefresh!: () => void;
  const refreshing = new Promise<void>(resolve => { releaseRefresh = resolve; });
  api.defaults.mockResolvedValue({ ownerUserId: 2 });
  api.create.mockRejectedValueOnce(new Error("synthetic lost response")).mockResolvedValue({ id: 11 });
  api.invalidate.mockImplementation(() => refreshing);
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
  const container = document.createElement("div");
  const root = createRoot(container);
  const button = (text: string) => Array.from(container.querySelectorAll("button")).find(value => value.textContent?.trim() === text)!;
  const settle = async (ready: () => boolean) => {
    for (let count = 0; count < 100 && !ready(); count++)
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    expect(ready()).toBe(true);
  };
  try {
    await act(async () => { root.render(<QueryClientProvider client={client}><FusionRisks projectId={1} canEdit /></QueryClientProvider>); });
    await act(async () => { button("新增风险").click(); });
    await settle(() => !api.pending && api.invalidate.mock.calls.length === 5 && !!container.querySelector('[role="alert"]'));
    const retry = button("重试新增风险");
    expect(retry).toBeDefined();
    const actionableDuringRefresh = !retry.disabled;
    // Native click obeys disabled. If it looks actionable, the component must
    // not silently discard it. Hold all five real refresh awaits unresolved.
    await act(async () => { retry.click(); });
    const callsBeforeRelease = api.create.mock.calls.length;
    expect(callsBeforeRelease).toBe(1);
    await act(async () => { releaseRefresh(); });
    await act(async () => { button("重试新增风险").click(); });
    await settle(() => api.create.mock.calls.length === 2 && !!button("新增风险"));
    expect(api.defaults).toHaveBeenCalledTimes(1);
    expect(api.create.mock.calls[0][0]).toEqual(api.create.mock.calls[1][0]);
    console.info("RISK_RETRY_DIAGNOSTIC " + JSON.stringify({
      mutationPending: false, refreshPendingAtFirstRetry: true,
      actionableDuringRefresh, callsBeforeRelease,
      callsAfterReleaseAndRetry: api.create.mock.calls.length,
      operationIdPreserved: api.create.mock.calls[0][0].operationId === api.create.mock.calls[1][0].operationId,
    }));
    // Same assertion that reproduced the bug on the unchanged component.
    expect(actionableDuringRefresh, "Retry is enabled while run() still drops clicks under its lock").toBe(false);
  } finally {
    releaseRefresh();
    await act(async () => { root.unmount(); });
    client.clear();
  }
});

it("keeps create disabled through defaults lookup and successful refresh, then releases it", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let releaseDefaults!: (value: { ownerUserId: number }) => void;
  let releaseRefresh!: () => void;
  const defaults = new Promise<{ ownerUserId: number }>(resolve => { releaseDefaults = resolve; });
  const refreshing = new Promise<void>(resolve => { releaseRefresh = resolve; });
  api.defaults.mockReturnValue(defaults);
  api.create.mockResolvedValue({ id: 12 });
  api.invalidate.mockReturnValue(refreshing);
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
  const container = document.createElement("div");
  const root = createRoot(container);
  const button = () => Array.from(container.querySelectorAll("button")).find(value => value.textContent?.trim() === "新增风险")!;
  try {
    await act(async () => { root.render(<QueryClientProvider client={client}><FusionRisks projectId={1} canEdit /></QueryClientProvider>); });
    await act(async () => { button().click(); });
    expect(button().disabled).toBe(true);
    await act(async () => { button().click(); });
    expect(api.defaults).toHaveBeenCalledTimes(1);
    expect(api.create).not.toHaveBeenCalled();
    await act(async () => { releaseDefaults({ ownerUserId: 2 }); });
    for (let count = 0; count < 100 && (api.pending || api.invalidate.mock.calls.length !== 5); count++)
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    expect(api.pending).toBe(false);
    expect(api.invalidate).toHaveBeenCalledTimes(5);
    expect(button().disabled).toBe(true);
    await act(async () => { button().click(); });
    expect(api.create).toHaveBeenCalledTimes(1);
    await act(async () => { releaseRefresh(); });
    expect(button().disabled).toBe(false);
  } finally {
    releaseDefaults({ ownerUserId: 2 });
    releaseRefresh();
    await act(async () => { root.unmount(); });
    client.clear();
  }
});
