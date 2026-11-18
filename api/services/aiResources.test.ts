import { afterEach, expect, it, vi } from "vitest";
import { acquireAiSlot, aiHasCapacity, withAiActor, withAiLane } from "./aiResources";
afterEach(() => vi.unstubAllEnvs());
it("allows a short task beside a long task for the same account, with one slot per lane and a global bound", () => {
  vi.stubEnv("AI_GLOBAL_CONCURRENCY", "3");
  const slow = withAiActor(101, () => withAiLane("slow", () => acquireAiSlot()));
  let fast: (() => void) | undefined;
  let other: (() => void) | undefined;
  try {
    expect(() => withAiActor(101, () => withAiLane("slow", () => acquireAiSlot()))).toThrow(/繁忙/);
    fast = withAiActor(101, () => withAiLane("fast", () => acquireAiSlot()));
    expect(() => withAiActor(101, () => acquireAiSlot())).toThrow(/繁忙/);
    other = withAiActor(102, () => acquireAiSlot());
    expect(aiHasCapacity()).toBe(false);
    expect(() => withAiActor(103, () => acquireAiSlot())).toThrow(/繁忙/);
  } finally { slow(); fast?.(); other?.(); }
  expect(aiHasCapacity()).toBe(true);
});
