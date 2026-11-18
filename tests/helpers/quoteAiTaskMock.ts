import { vi } from "vitest";
type State = { requestId: string; kind: string; scope: string; input: unknown; status: string; attempt: number; createdAt: number; result: unknown; error: string | null; partial?: unknown; progressText?: string; stage?: string };
/** Simulates the HTTP task boundary, while UI tests keep their existing model fixtures. */
export function quoteAiTaskMock(handlers: Record<string, (input: unknown, options: { signal: AbortSignal }) => unknown>, restore = false) {
  const tasks = new Map<string, State>();
  const controllers = new Map<string, AbortController>();
  return {
    start: { mutate: vi.fn(async (input: { requestId: string; kind: string; scope: string; input: unknown }) => {
      const old = tasks.get(input.requestId); if (old) return { ...old };
      const state: State = { ...input, status: "running", attempt: 1, createdAt: Date.now(), result: null, error: null };
      tasks.set(input.requestId, state);
      const controller = new AbortController(); controllers.set(input.requestId, controller);
      void Promise.resolve(handlers[input.kind]?.(input.input, { signal: controller.signal })).then(result => { if (state.status !== "cancelled") { state.result = result; state.status = "succeeded"; } }, error => { if (state.status !== "cancelled") { state.status = "failed"; state.error = (error as Error).message; } });
      for (let step = 0; step < 4; step++) await Promise.resolve();
      return { ...state };
    }) },
    latest: { query: vi.fn(async ({ scope }: { scope: string }) => restore ? [...tasks.values()].filter(task => task.scope === scope).at(-1) ?? null : null) },
    get: { query: vi.fn(async ({ requestId }: { requestId: string }) => ({ ...tasks.get(requestId)! })) },
    cancel: { mutate: vi.fn(async ({ requestId }: { requestId: string }) => {
      const state = tasks.get(requestId)!;
      if (["queued", "running"].includes(state.status)) { state.status = "cancelled"; state.error = "已取消"; controllers.get(requestId)?.abort(); }
      return { ...state };
    }) },
    clear: () => { tasks.clear(); controllers.clear(); },
    updateLast: (patch: Partial<State>) => Object.assign([...tasks.values()].at(-1)!, patch),
  };
}
