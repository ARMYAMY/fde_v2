// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { legacyQuoteEstimateJobKey, quoteEstimateJobKey, readEstimateJobRef, waitForQuoteEstimate, writeEstimateJobRef, type EstimateJobClient } from "../src/lib/quoteEstimateJob";
import type { BuilderEstimateResult } from "../contracts/quoteBuilderEstimate";
const job = { requestId: "same-request", content: "券商知识库需求", priceBookId: 7 };
const result = { estimateId: "estimate-completed" } as BuilderEstimateResult;
const state = (status: string) => ({ status, attempt: 1, error: null, result: status === "succeeded" ? result : null });
afterEach(() => { vi.useRealTimers(); sessionStorage.clear(); });
describe("estimate polling and synchronous recovery pointer", () => {
  it("writes a user/page scoped pointer synchronously before submission", () => {
    writeEstimateJobRef("user-1:new", job);
    expect(readEstimateJobRef("user-1:new")).toEqual(job);
    expect(readEstimateJobRef("user-2:new")).toBeUndefined();
    writeEstimateJobRef("user-1:new");
    expect(readEstimateJobRef("user-1:new")).toBeUndefined();
  });
  it("scopes estimate pointers by draft while keeping the old route key for migration", () => {
    const key = quoteEstimateJobKey(1, "draft-a");
    expect(key).toContain(":draft-a");
    expect(quoteEstimateJobKey(1, "draft-b")).not.toBe(key);
    expect(legacyQuoteEstimateJobKey(1)).toBe("fde:quote-estimate:1:#/quotes/builder");
    writeEstimateJobRef(key, job);
    expect(readEstimateJobRef(key)).toEqual(job);
    expect(readEstimateJobRef(quoteEstimateJobKey(1, "draft-b"))).toBeUndefined();
    writeEstimateJobRef(key, undefined);
    expect(readEstimateJobRef(key)).toBeUndefined();
  });
  it("lost submit response retries with the SAME request id instead of issuing another estimate", async () => {
    vi.useFakeTimers();
    const client = { start: { mutate: vi.fn().mockRejectedValueOnce(new Error("fetch failed")).mockResolvedValue(state("succeeded")) }, get: { query: vi.fn() } };
    const waiting = waitForQuoteEstimate(client, job, new AbortController().signal, vi.fn());
    await vi.advanceTimersByTimeAsync(1001);
    await expect(waiting).resolves.toBe(result);
    expect(client.start.mutate.mock.calls.map(([input]) => input.requestId)).toEqual([job.requestId, job.requestId]);
  });
  it("navigation aborts only polling; remount observes the accepted job without resubmitting the requirement", async () => {
    vi.useFakeTimers();
    const client: EstimateJobClient = { start: { mutate: vi.fn().mockResolvedValue(state("running")) }, get: { query: vi.fn().mockResolvedValue(state("succeeded")) } };
    const controller = new AbortController();
    const pending = waitForQuoteEstimate(client, job, controller.signal, vi.fn()).catch(error => error);
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    expect((await pending).name).toBe("AbortError");
    await expect(waitForQuoteEstimate(client, job, new AbortController().signal, vi.fn(), true)).resolves.toBe(result);
    expect(client.start.mutate).toHaveBeenCalledTimes(1);
  });
  it("does not send the requirement again when the saved job is missing or expired", async () => {
    const client: EstimateJobClient = { start: { mutate: vi.fn().mockResolvedValue(state("succeeded")) }, get: { query: vi.fn().mockRejectedValue({ data: { code: "NOT_FOUND" } }) } };
    await expect(waitForQuoteEstimate(client, job, new AbortController().signal, vi.fn(), true)).rejects.toMatchObject({ terminalJob: true });
    expect(client.start.mutate).not.toHaveBeenCalled();
  });
  it("stops polling when a terminal response is missing its result", async () => {
    const client: EstimateJobClient = { start: { mutate: vi.fn().mockResolvedValue({ ...state("succeeded"), result: null }) }, get: { query: vi.fn() } };
    await expect(waitForQuoteEstimate(client, job, new AbortController().signal, vi.fn())).rejects.toMatchObject({ terminalJob: true });
    expect(client.get.query).not.toHaveBeenCalled();
  });
  it("short network loss during polling recovers without restarting model work", async () => {
    vi.useFakeTimers();
    const client = { start: { mutate: vi.fn().mockResolvedValue(state("running")) }, get: { query: vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(state("succeeded")) } };
    const notices = vi.fn();
    const pending = waitForQuoteEstimate(client, job, new AbortController().signal, notices);
    await vi.advanceTimersByTimeAsync(3001);
    await expect(pending).resolves.toBe(result);
    expect(client.start.mutate).toHaveBeenCalledTimes(1);
    expect(notices).toHaveBeenCalledWith(expect.stringContaining("恢复任务状态"));
  });
});
