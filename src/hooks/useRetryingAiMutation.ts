import { useCallback, useEffect, useRef, useState } from "react";
import { withAiBusyRetry, type AiRetryInfo } from "@/lib/aiBusyRetry";

/** tRPC useMutation 返回值里本 hook 需要的最小形状（测试桩也能满足）。 */
type MutationLike<TInput, TOutput> = {
  mutateAsync?: (input: TInput) => Promise<TOutput>;
  isPending?: boolean;
  error?: unknown;
  data?: TOutput | null;
};

export type RetryingAiMutation<TInput, TOutput> = {
  mutate: ((input: TInput) => void) | undefined;
  /** 底层请求或本 hook 的重试循环正在跑。 */
  isPending: boolean;
  busy: boolean;
  /** 非空时 UI 显示「重试中…」。 */
  retry: AiRetryInfo | null;
  error: { message: string } | null;
  data: TOutput | null | undefined;
};

function messageOf(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : (error as { message?: unknown } | null)?.message;
  return typeof text === "string" && text ? text : "AI 动作暂时不可用，请稍后重试";
}

/**
 * KB 面板 AI 动作（审查/试算/起草/问一问）的统一重试包装：
 * - 只在 busy/服务繁忙/429/503 上做限次指数退避重试（见 @/lib/aiBusyRetry）；
 * - 重试期间对外暴露 retry 供 UI 提示，且不把中间失败的 error 闪给用户；
 * - 重试耗尽给出可读错误；非 busy 错误立即失败，语义与原来一致；
 * - 组件卸载或同一动作被重新触发时，作废未完成的重试。
 */
export function useRetryingAiMutation<TInput, TOutput>(
  mutation: MutationLike<TInput, TOutput>
): RetryingAiMutation<TInput, TOutput> {
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState<AiRetryInfo | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const runToken = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      runToken.current += 1;
    };
  }, []);
  const mutateAsync = mutation.mutateAsync;

  const mutate = useCallback(
    (input: TInput) => {
      if (!mutateAsync) return;
      const token = (runToken.current += 1);
      setBusy(true);
      setRetry(null);
      setFailure(null);
      void withAiBusyRetry(() => mutateAsync(input), {
        onRetry: info => {
          if (runToken.current === token) setRetry(info);
        },
        isCancelled: () => runToken.current !== token || !mounted.current,
      })
        .catch((error: unknown) => {
          if (runToken.current !== token) return;
          setFailure(messageOf(error));
        })
        .finally(() => {
          if (runToken.current !== token) return;
          setBusy(false);
          setRetry(null);
        });
    },
    [mutateAsync]
  );

  const rawError = mutation.error;
  return {
    mutate: mutateAsync ? mutate : undefined,
    isPending: Boolean(mutation.isPending) || busy,
    busy,
    retry,
    error: failure ? { message: failure } : busy ? null : rawError ? { message: messageOf(rawError) } : null,
    data: mutation.data,
  };
}
