import { AsyncLocalStorage } from "node:async_hooks";

export class AiServiceError extends Error {
  readonly code:
    "config" | "disabled" | "conflict" | "busy" | "provider" | "network";
  readonly status: number;
  constructor(code: AiServiceError["code"], message: string, status = 503) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
const actor = new AsyncLocalStorage<number>();
const executionLane = new AsyncLocalStorage<"fast" | "slow">();
export const withAiLane = <T>(lane: "fast" | "slow", callback: () => T): T => executionLane.run(lane, callback);
export const withAiActor = <T>(id: number, callback: () => T): T =>
  actor.run(id, callback);
export const aiActor = () => actor.getStore();
let active = 0;
const users = new Map<
  number,
  { start: number; count: number; active: number; lanes: Map<string, number> }
>();
const limit = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};
export function aiHasCapacity() {
  return active < limit("AI_GLOBAL_CONCURRENCY", 2);
}
export function acquireAiSlot(userId = aiActor(), now = Date.now()) {
  const lane = executionLane.getStore() ?? "default";
  for (const [id, entry] of users)
    if (!entry.active && now - entry.start >= 60_000) users.delete(id);
  let entry = userId === undefined ? undefined : users.get(userId);
  if (userId !== undefined && !entry) {
    entry = { start: now, count: 0, active: 0, lanes: new Map() };
    users.set(userId, entry);
  }
  if (entry && now - entry.start >= 60_000) {
    entry.start = now;
    entry.count = 0;
  }
  if (
    (entry &&
      ((lane === "default" ? entry.active >= 1 : entry.active >= 2 || (entry.lanes.get(lane) ?? 0) >= 1) ||
        entry.count >= limit("AI_USER_REQUESTS_PER_MINUTE", 10))) ||
    !aiHasCapacity()
  )
    throw new AiServiceError("busy", "AI服务繁忙，请稍后重试", 429);
  active++;
  if (entry) {
    entry.active++;
    entry.lanes.set(lane, (entry.lanes.get(lane) ?? 0) + 1);
    entry.count++;
  }
  let done = false;
  return () => {
    if (!done) {
      done = true;
      active--;
      if (entry) { entry.active--; entry.lanes.set(lane, Math.max(0, (entry.lanes.get(lane) ?? 1) - 1)); }
    }
  };
}
