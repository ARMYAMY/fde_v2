// @vitest-environment happy-dom
/**
 * KB 面板「AI 服务繁忙」自动重试的纯逻辑 + hook 行为单测。
 * 只验证前端重试策略（限次、指数退避、仅 busy 重试、耗尽可读错误、卸载/重触发作废），
 * 不验证 AI 质量、不连上游。
 */
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AI_BUSY_RETRY_BASE_MS,
  AiBusyRetryExhaustedError,
  isAiBusyError,
  withAiBusyRetry,
} from "../src/lib/aiBusyRetry";
import { useRetryingAiMutation, type RetryingAiMutation } from "../src/hooks/useRetryingAiMutation";

/** 模拟 tRPC 客户端错误：message + data.code + data.httpStatus。 */
function busyError(message = "AI服务繁忙，请稍后重试", data?: { code?: string; httpStatus?: number }) {
  return Object.assign(new Error(message), data ? { data } : {});
}

describe("isAiBusyError：只认 busy/繁忙/429/503", () => {
  it("识别服务端 busy 文案", () => {
    expect(isAiBusyError(busyError())).toBe(true);
    expect(isAiBusyError({ message: "AI服务繁忙，请稍后重试" })).toBe(true);
  });

  it("识别 429/503 状态码与错误码", () => {
    expect(isAiBusyError(busyError("请求太频繁", { code: "TOO_MANY_REQUESTS", httpStatus: 429 }))).toBe(true);
    expect(isAiBusyError({ httpStatus: 503 })).toBe(true);
    expect(isAiBusyError(busyError("AI服务返回 503，请联系管理员或稍后重试", { httpStatus: 500 }))).toBe(true);
  });

  it("配置缺失、鉴权失败、已取消等错误不重试", () => {
    expect(isAiBusyError(busyError("AI服务尚未配置"))).toBe(false);
    expect(isAiBusyError(busyError("AI服务返回 401，请联系管理员或稍后重试", { httpStatus: 502 }))).toBe(false);
    expect(isAiBusyError(busyError("AI请求已取消"))).toBe(false);
    expect(isAiBusyError(busyError("AI请求已中止或超时"))).toBe(false);
    expect(isAiBusyError(undefined)).toBe(false);
    expect(isAiBusyError("随便一个错误")).toBe(false);
  });
});

describe("withAiBusyRetry：限次指数退避", () => {
  it("busy 失败后按 1s→2s→4s 重试，第 3 次重试拿到结果", async () => {
    const calls: number[] = [];
    const delays: number[] = [];
    let attempt = 0;
    const result = await withAiBusyRetry(
      async () => {
        attempt += 1;
        calls.push(attempt);
        if (attempt <= 3) throw busyError();
        return "ok";
      },
      {
        onRetry: info => delays.push(info.delayMs),
        sleep: () => Promise.resolve(),
      }
    );
    expect(result).toBe("ok");
    expect(calls).toHaveLength(4);
    expect(delays).toEqual([AI_BUSY_RETRY_BASE_MS, AI_BUSY_RETRY_BASE_MS * 2, AI_BUSY_RETRY_BASE_MS * 4]);
  });

  it("重试耗尽抛可读错误（含重试次数）", async () => {
    await expect(
      withAiBusyRetry(
        async () => {
          throw busyError();
        },
        { retries: 2, sleep: () => Promise.resolve() }
      )
    ).rejects.toBeInstanceOf(AiBusyRetryExhaustedError);
    await expect(
      withAiBusyRetry(
        async () => {
          throw busyError();
        },
        { retries: 2, sleep: () => Promise.resolve() }
      )
    ).rejects.toThrow(/已自动重试 2 次仍失败/);
  });

  it("非 busy 错误立即抛出、不消耗重试", async () => {
    let attempt = 0;
    await expect(
      withAiBusyRetry(
        async () => {
          attempt += 1;
          throw busyError("AI服务尚未配置");
        },
        { retries: 3, sleep: () => Promise.resolve() }
      )
    ).rejects.toThrow("AI服务尚未配置");
    expect(attempt).toBe(1);
  });

  it("重试之间被取消就不再发起下一次请求", async () => {
    let attempt = 0;
    let cancelled = false;
    await expect(
      withAiBusyRetry(
        async () => {
          attempt += 1;
          throw busyError();
        },
        {
          retries: 3,
          sleep: () => {
            cancelled = true;
            return Promise.resolve();
          },
          isCancelled: () => cancelled,
        }
      )
    ).rejects.toThrow();
    expect(attempt).toBe(1);
  });

  it("重试次数为 0 时保持原样失败（不改变非 busy 语义）", async () => {
    await expect(
      withAiBusyRetry(async () => { throw busyError(); }, { retries: 0 })
    ).rejects.toThrow("AI服务繁忙，请稍后重试");
  });
});

type Harness = RetryingAiMutation<{ id: number }, { ok: boolean }>;

function Probe({ mutation }: { mutation: { mutateAsync?: (input: { id: number }) => Promise<{ ok: boolean }> } }) {
  const state = useRetryingAiMutation<{ id: number }, { ok: boolean }>(mutation);
  // 在 effect 里发布最新 state：渲染期改写模块级变量会被 react-hooks 纯度规则拦下，
  // 且 effect 在 act 内同步 flush，测试断言时机不变。
  useEffect(() => {
    harness.current = state;
  }, [state]);
  return null;
}

let harness: { current: Harness | undefined } = { current: undefined };

/** 触发动作（与面板里 `如果 mutate 存在就调用` 的防御写法一致）。 */
function trigger(input: { id: number }) {
  harness.current?.mutate?.(input);
}

describe("useRetryingAiMutation：UI 可见的重试态", () => {
  let root: Root | undefined;
  let host: HTMLDivElement | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    harness = { current: undefined };
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    host?.remove();
    root = undefined;
    host = undefined;
    vi.useRealTimers();
  });

  async function mount(mutation: { mutateAsync?: (input: { id: number }) => Promise<{ ok: boolean }> }) {
    root = createRoot(host!);
    await act(async () => {
      root!.render(createElement(Probe, { mutation }));
    });
  }

  it("busy 时给出重试提示（不闪中间错误），恢复后清空提示", async () => {
    const mutateAsync = vi
      .fn<(input: { id: number }) => Promise<{ ok: boolean }>>()
      .mockRejectedValueOnce(busyError())
      .mockRejectedValueOnce(busyError())
      .mockResolvedValueOnce({ ok: true });
    await mount({ mutateAsync });
    await act(async () => {
      trigger({ id: 1 });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(harness.current!.busy).toBe(true);
    expect(harness.current!.retry).toEqual({ retry: 1, maxRetries: 3, delayMs: 1_000 });
    expect(harness.current!.error).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(harness.current!.retry?.retry).toBe(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mutateAsync).toHaveBeenCalledTimes(3);
    expect(harness.current!.busy).toBe(false);
    expect(harness.current!.retry).toBeNull();
    expect(harness.current!.error).toBeNull();
  });

  it("重试耗尽后面板拿到可读错误，不静默失败", async () => {
    const mutateAsync = vi
      .fn<(input: { id: number }) => Promise<{ ok: boolean }>>()
      .mockRejectedValue(busyError());
    await mount({ mutateAsync });
    await act(async () => {
      trigger({ id: 1 });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000 + 1);
    });
    expect(mutateAsync).toHaveBeenCalledTimes(4);
    expect(harness.current!.busy).toBe(false);
    expect(harness.current!.error?.message).toMatch(/AI 服务繁忙，已自动重试 3 次仍失败/);
  });

  it("非 busy 错误只请求一次并原样透出", async () => {
    const mutateAsync = vi
      .fn<(input: { id: number }) => Promise<{ ok: boolean }>>()
      .mockRejectedValue(busyError("AI服务尚未配置"));
    await mount({ mutateAsync });
    await act(async () => {
      trigger({ id: 1 });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(harness.current!.error?.message).toBe("AI服务尚未配置");
    expect(harness.current!.busy).toBe(false);
  });

  it("同一动作被重新触发时作废上一轮未完成的重试", async () => {
    const mutateAsync = vi
      .fn<(input: { id: number }) => Promise<{ ok: boolean }>>()
      .mockRejectedValueOnce(busyError())
      .mockResolvedValueOnce({ ok: true });
    await mount({ mutateAsync });
    await act(async () => {
      trigger({ id: 1 });
    });
    await act(async () => {
      await Promise.resolve();
    });
    // 第一次重试还没发起，用户又点了一次：旧循环应作废。
    await act(async () => {
      trigger({ id: 2 });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000 + 1);
    });
    expect(mutateAsync).toHaveBeenCalledTimes(2);
    expect(harness.current!.busy).toBe(false);
    expect(harness.current!.retry).toBeNull();
  });
});

/** tRPC 桩：只暴露 KB 动作面板真正用到的命名空间。 */
const kbStub = vi.hoisted(() => ({
  reviewMutation: undefined as undefined | { mutateAsync?: (input: { quoteId: number }) => Promise<{ enabled: boolean; data: unknown }>; isPending?: boolean; error?: unknown; data?: { enabled: boolean; data: unknown } | null },
}));
vi.mock("../src/providers/trpc", () => ({
  trpc: {
    openjiuwenKb: {
      summarizeReview: { useMutation: () => kbStub.reviewMutation ?? { isPending: false, error: null, data: null } },
      estimate: { useMutation: () => ({ isPending: false, error: null, data: null }) },
    },
    quote: { get: { useQuery: () => ({ data: null }) } },
  },
}));

import { OpenjiuwenKbActionsPanel, QuoteReviewSummary } from "../src/components/quote/OpenjiuwenKbActionsPanel";

describe("KB 动作面板：重试提示与可读错误", () => {
  let panelHost: HTMLDivElement;
  let panelRoot: Root;

  /** 先给桩装好 mutation，再挂载面板（面板挂载时就读取 useMutation 返回值）。 */
  async function mountPanel(mutation: { mutateAsync?: (input: { quoteId: number }) => Promise<{ enabled: boolean; data: unknown }> }) {
    kbStub.reviewMutation = { ...mutation, isPending: false, error: null, data: null };
    panelHost = document.createElement("div");
    document.body.append(panelHost);
    panelRoot = createRoot(panelHost);
    await act(async () => {
      panelRoot.render(createElement(QuoteReviewSummary, { quoteId: 1 }));
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  });

  afterEach(async () => {
    await act(async () => panelRoot?.unmount());
    panelHost?.remove();
    document.body.innerHTML = "";
    kbStub.reviewMutation = undefined;
    vi.useRealTimers();
  });

  function reviewButton(): Element {
    const found = Array.from(panelHost.querySelectorAll("button")).find(candidate => (candidate.textContent ?? "").includes("生成 AI 归纳"));
    if (!found) throw new Error("缺少「生成 AI 归纳」按钮");
    return found;
  }

  it("规则结论直接显示，报价参谋打开后也只在点击时触发 AI", async () => {
    const mutateAsync = vi.fn().mockResolvedValue({ enabled: false, data: null });
    await mountPanel({ mutateAsync });
    expect(mutateAsync).not.toHaveBeenCalled();
    await act(async () => {
      panelRoot.render(createElement(OpenjiuwenKbActionsPanel, {
        quoteId: 1,
        findings: [{ severity: "warning", area: "completeness", message: "付款条件未填写" }],
      }));
    });
    expect(panelHost.textContent).toContain("付款条件未填写");
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("点归纳遇到 busy 时面板显示「正在自动重试」，耗尽后显示可读错误", async () => {
    const mutateAsync = vi.fn<(input: { quoteId: number }) => Promise<{ enabled: boolean; data: unknown }>>().mockRejectedValue(busyError());
    await mountPanel({ mutateAsync });
    await act(async () => {
      reviewButton().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(panelHost.textContent).toContain("正在自动重试");
    expect(panelHost.textContent).toContain("第 1/3 次");
    expect(panelHost.textContent).not.toContain("AI 归纳暂时不可用");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000 + 1);
    });
    expect(mutateAsync).toHaveBeenCalledTimes(4);
    expect(panelHost.textContent).toContain("AI 归纳暂时不可用");
    expect(panelHost.textContent).not.toContain("正在自动重试");
  });

  it("非 busy 失败不重试，直接给出原有提示", async () => {
    const mutateAsync = vi.fn<(input: { quoteId: number }) => Promise<{ enabled: boolean; data: unknown }>>().mockRejectedValue(busyError("AI服务尚未配置"));
    await mountPanel({ mutateAsync });
    await act(async () => {
      reviewButton().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(panelHost.textContent).toContain("AI 归纳暂时不可用");
    expect(panelHost.textContent).not.toContain("正在自动重试");
  });
});
