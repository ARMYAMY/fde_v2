// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Flags = { projectSpace: boolean; projectPlan: boolean };
const api = vi.hoisted(() => ({
  flags: vi.fn<() => Promise<Flags>>(),
  stats: vi.fn<() => Promise<{ totalOpen: number }>>(),
  tasks: vi.fn<() => Promise<Array<{ id: number }>>>(),
}));

vi.mock("../src/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 2 } }) }));
vi.mock("../src/components/project/fusion/catalog", () => ({
  useProjectCatalog: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
  statusNames: {},
}));
// Keep real React Query scheduling, disabled-query state, cache and refetch behavior.
// Only replace the network boundary with controlled synthetic responses.
vi.mock("../src/providers/trpc", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  type Options = { enabled?: boolean; retry?: boolean };
  return { trpc: {
    project: { featureFlags: { useQuery: (_input: undefined, options: Options) =>
      useQuery({ queryKey: ["flags"], queryFn: () => api.flags(), ...options }) } },
    actionItem: { myStats: { useQuery: (_input: undefined, options: Options) =>
      useQuery({ queryKey: ["stats"], queryFn: () => api.stats(), ...options }) } },
    projectPlan: { myTasks: { useQuery: (_input: unknown, options: Options) =>
      useQuery({ queryKey: ["tasks"], queryFn: () => api.tasks(), ...options }) } },
  } };
});

import { WorkbenchOverview } from "../src/components/workbench/WorkbenchOverview";

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
async function render() {
  await act(async () => {
    root.render(<QueryClientProvider client={client}><MemoryRouter><WorkbenchOverview mine /></MemoryRouter></QueryClientProvider>);
  });
}
async function settle(check: () => void) {
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(done => setTimeout(done, 0)); });
    check();
  }, { timeout: 3000, interval: 10 });
}
function card() {
  const link = host.querySelector('a[aria-label="我的待办"]');
  expect(link).not.toBeNull();
  return link!;
}
function total() { return card().querySelector("p.text-3xl")?.textContent; }
async function retry() {
  const button = [...host.querySelectorAll("button")].find(node => node.textContent === "重试待办");
  expect(button).toBeDefined();
  await act(async () => { button!.click(); });
}

beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  api.flags.mockResolvedValue({ projectSpace: true, projectPlan: true });
  api.stats.mockResolvedValue({ totalOpen: 0 });
  api.tasks.mockResolvedValue([{ id: 11 }, { id: 12 }]);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, refetchOnWindowFocus: false } } });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  client.clear();
  host.remove();
});

describe("#250 workbench task totals across feature-flag failures", () => {
  it("keeps a delayed feature response pending instead of displaying a partial zero", async () => {
    const flags = deferred<Flags>();
    api.flags.mockReturnValue(flags.promise);
    await render();
    await settle(() => expect(client.getQueryData(["stats"])).toEqual({ totalOpen: 0 }));
    expect(total()).toBe("—");
    expect(card().textContent).toContain("正在汇总待办");
    expect(api.tasks).not.toHaveBeenCalled();
    await act(async () => { flags.resolve({ projectSpace: true, projectPlan: true }); });
    await settle(() => expect(total()).toBe("2"));
  });

  it("shows a failed flag request and recovers the complete total from the retry button", async () => {
    api.flags.mockRejectedValueOnce(new Error("synthetic flags unavailable"));
    await render();
    await settle(() => expect(card().textContent).toContain("待办加载失败"));
    expect(total()).toBe("—");
    expect(api.tasks).not.toHaveBeenCalled();
    await retry();
    await settle(() => expect(total()).toBe("2"));
    expect(card().textContent).toContain("查看任务与到期情况");
    expect(api.tasks).toHaveBeenCalled();
  });

  it("waits for project tasks after flags succeed, then adds both task sources", async () => {
    const tasks = deferred<Array<{ id: number }>>();
    api.stats.mockResolvedValue({ totalOpen: 3 });
    api.tasks.mockReturnValue(tasks.promise);
    await render();
    await settle(() => expect(api.tasks).toHaveBeenCalled());
    expect(total()).toBe("—");
    expect(card().textContent).toContain("正在汇总待办");
    await act(async () => { tasks.resolve([{ id: 11 }, { id: 12 }]); });
    await settle(() => expect(total()).toBe("5"));
  });

  it("excludes even cached project tasks only when the feature is explicitly off", async () => {
    api.flags.mockResolvedValue({ projectSpace: true, projectPlan: false });
    api.stats.mockResolvedValue({ totalOpen: 3 });
    client.setQueryData(["tasks"], [{ id: 99 }]);
    await render();
    await settle(() => expect(total()).toBe("3"));
    expect(api.tasks).not.toHaveBeenCalled();
    expect(card().textContent).toContain("查看任务与到期情况");
  });

  it("reports project-task failure and retries without losing old action items", async () => {
    api.stats.mockResolvedValue({ totalOpen: 3 });
    api.tasks.mockRejectedValueOnce(new Error("synthetic tasks unavailable"));
    await render();
    await settle(() => expect(card().textContent).toContain("待办加载失败"));
    expect(total()).toBe("—");
    await retry();
    await settle(() => expect(total()).toBe("5"));
  });

  it("does not present stale cached totals as complete when flags refetch fails", async () => {
    client.setQueryData(["flags"], { projectSpace: true, projectPlan: true });
    client.setQueryData(["stats"], { totalOpen: 3 });
    client.setQueryData(["tasks"], [{ id: 11 }]);
    api.flags.mockRejectedValue(new Error("synthetic refetch failure"));
    await render();
    await settle(() => expect(card().textContent).toContain("待办加载失败"));
    expect(total()).toBe("—");
  });
});
