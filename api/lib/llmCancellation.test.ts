import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("../services/aiServiceConfig", () => {
  const config = () => ({
    apiKey: "fixture-only-secret",
    baseUrl: "https://fixture.invalid",
    model: "fixture",
    audioModel: "fixture",
    thinkingEnabled: true,
  });
  return {
    resolveAiConfig: vi.fn(config),
    // 兜底链路复用同一条 fixture 连接：单测只验证一次尝试，不引入隐藏重试。
    resolveAiChain: vi.fn(() => [config()]),
  };
});

import { chatJson, chatText } from "./llm";
import { resolveAiConfig } from "../services/aiServiceConfig";
import { aiHasCapacity, withAiActor } from "../services/aiResources";
import { providerCall } from "../services/aiProvider";

const messages = [{ role: "user" as const, content: "Synthetic fixture" }];
const schema = z.object({ value: z.string() });
const completion = (content = JSON.stringify({ value: "fixture" })) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }));

beforeEach(() => {
  vi.stubEnv("LLM_MOCK", "0");
  vi.stubEnv("AI_GLOBAL_CONCURRENCY", "1");
  vi.mocked(resolveAiConfig).mockClear();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  // Every transport is replaced locally; these tests cannot contact a provider.
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected fixture transport"); }));
});

afterEach(() => {
  expect(aiHasCapacity()).toBe(true);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("LLM operation cancellation", () => {
  it.each(["0", "1"])("rejects pre-cancelled JSON and text calls before config, capacity or mock work (mock=%s)", async mock => {
    vi.stubEnv("LLM_MOCK", mock);
    const controller = new AbortController();
    controller.abort(new Error("private cancellation reason"));
    for (const pending of [
      chatJson(messages, schema, { signal: controller.signal }),
      chatText(messages, { signal: controller.signal }),
    ]) {
      const error = await pending.catch(error => error);
      expect(error).toMatchObject({ name: "AbortError", kind: "network", resourceCode: "cancelled" });
      expect(String(error)).not.toContain("private cancellation reason");
    }
    expect(resolveAiConfig).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects a pre-cancelled provider lease without consuming capacity", () => {
    const controller = new AbortController();
    controller.abort();
    expect(() => providerCall(resolveAiConfig(), "fixture", controller.signal)).toThrow(/取消/);
    expect(aiHasCapacity()).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("cancels a stalled request without retries and immediately frees global and actor capacity", async () => {
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    let transportSignal: AbortSignal | undefined;
    const transport = vi.fn((_url: unknown, init: RequestInit) => {
      transportSignal = init.signal ?? undefined;
      started();
      // Deliberately ignore abort, as a broken transport might.
      return new Promise<Response>(() => undefined);
    });
    vi.stubGlobal("fetch", transport);
    const controller = new AbortController();
    const pending = withAiActor(92341, () => chatJson(messages, schema, {
      signal: controller.signal,
      maxAttempts: 4,
    })).catch(error => error);
    await ready;
    expect(aiHasCapacity()).toBe(false);
    controller.abort(new Error("private reason"));
    expect(transportSignal?.aborted).toBe(true);
    expect(aiHasCapacity()).toBe(true);
    const error = await pending;
    expect(error).toMatchObject({ kind: "network", resourceCode: "cancelled" });
    expect(String(error)).not.toContain("private reason");
    expect(transport).toHaveBeenCalledTimes(1);
    transport.mockImplementation(async () => completion());
    await expect(withAiActor(92341, () => chatJson(messages, schema))).resolves.toEqual({ value: "fixture" });
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("cancels a stalled response reader even when stream cancellation never settles", async () => {
    const cancel = vi.fn(() => new Promise<void>(() => undefined));
    const response = new Response(new ReadableStream<Uint8Array>({ cancel }));
    const transport = vi.fn(async () => response);
    vi.stubGlobal("fetch", transport);
    const controller = new AbortController();
    const pending = chatJson(messages, schema, { signal: controller.signal, maxAttempts: 4 }).catch(error => error);
    await vi.waitFor(() => expect(response.bodyUsed).toBe(true));
    expect(aiHasCapacity()).toBe(false);
    controller.abort();
    expect(await pending).toMatchObject({ resourceCode: "cancelled" });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(aiHasCapacity()).toBe(true);
  });

  it("shares one time budget across repair attempts instead of resetting the clock", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const transport = vi.fn((_url: unknown, init: RequestInit) => {
      signals.push(init.signal as AbortSignal);
      if (signals.length === 1) return new Promise<Response>(resolve => setTimeout(() => resolve(completion("invalid JSON")), 60));
      return new Promise<Response>(() => undefined);
    });
    vi.stubGlobal("fetch", transport);
    const pending = chatJson(messages, schema, { operationTimeoutMs: 100, maxAttempts: 4 }).catch(error => error);
    await vi.advanceTimersByTimeAsync(60);
    expect(transport).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(39);
    expect(signals[1].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ kind: "network", resourceCode: "timeout" });
    expect(signals[1].aborted).toBe(true);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not retry or accept a result if cancellation happens during validation", async () => {
    const controller = new AbortController();
    const cancelledSchema = schema.superRefine(() => { controller.abort(); });
    const transport = vi.fn(async () => completion());
    vi.stubGlobal("fetch", transport);
    await expect(chatJson(messages, cancelledSchema, { signal: controller.signal, maxAttempts: 4 }))
      .rejects.toMatchObject({ resourceCode: "cancelled" });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("applies the operation budget to plain text and cleans timers after success", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => completion("plain fixture")));
    await expect(chatText(messages, { operationTimeoutMs: 100 })).resolves.toBe("plain fixture");
    expect(vi.getTimerCount()).toBe(0);
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    const pending = chatText(messages, { operationTimeoutMs: 100 }).catch(error => error);
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toMatchObject({ kind: "network", resourceCode: "timeout" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects an exhausted operation before starting a provider request", async () => {
    await expect(chatJson(messages, schema, { operationTimeoutMs: 0 })).rejects.toMatchObject({ resourceCode: "timeout" });
    expect(fetch).not.toHaveBeenCalled();
    expect(resolveAiConfig).not.toHaveBeenCalled();
  });
});
