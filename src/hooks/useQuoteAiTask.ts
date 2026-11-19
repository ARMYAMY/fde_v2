import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../api/router";
import type { QuoteAiTaskKind } from "@contracts/quoteAiTask";
import type { ContractReviewFocus } from "@contracts/quoteContractReview";
import { stableStringify } from "@contracts/quote";
import { createBusinessId } from "@/lib/businessId";
import { trpc } from "@/providers/trpc";
import { useAuth } from "./useAuth";
import { useAgentFallbackChoice } from "./useAgentFallbackChoice";

type Inputs = inferRouterInputs<AppRouter>;
type Outputs = inferRouterOutputs<AppRouter>;
type InputMap = { optimize: Inputs["quote"]["optimizeWithAi"]; copilot: Inputs["quote"]["copilotParse"]; advice: Inputs["quote"]["adviceNarrative"]; rewrite: Inputs["quote"]["rewriteText"]; contractReview: { contractId: number; editToken: string; revisionNo: number; focus?: ContractReviewFocus }; recognize: Inputs["quote"]["recognizeRequirement"]; parseRequirement: Inputs["quote"]["parseRequirement"]; draft: Inputs["quote"]["draftWithAi"] };
type ResultMap = { optimize: Outputs["quote"]["optimizeWithAi"]; copilot: Outputs["quote"]["copilotParse"]; advice: Outputs["quote"]["adviceNarrative"]; rewrite: Outputs["quote"]["rewriteText"]; contractReview: Outputs["quoteContract"]["aiReview"]; recognize: Outputs["quote"]["recognizeRequirement"]; parseRequirement: Outputs["quote"]["parseRequirement"]; draft: Outputs["quote"]["draftWithAi"] };
type Task = NonNullable<Outputs["quote"]["aiTasks"]["latest"]>;
type Options<K extends QuoteAiTaskKind> = {
  scope?: string; enabled?: boolean; reuseComplete?: boolean;
  accept?: (input: InputMap[K]) => boolean;
  onSuccess?: (result: ResultMap[K], input: InputMap[K], restored: boolean) => void;
  /** 任务成功后先同步 requestId：供调用方标记“已应用”，避免关闭重开时重复恢复。 */
  onTaskId?: (requestId: string) => void;
  onPartial?: (result: ResultMap[K], input: InputMap[K]) => void;
  /** 第二个参数是失败任务（含 createdAt）；调用方可据此区分“本会话的新失败”和“很久前的残留任务”。 */
  onError?: (error: Error, task: Task | null) => void;
};
function wait(signal: AbortSignal, ms: number) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => { clearTimeout(timer); signal.removeEventListener("abort", stop); reject(new DOMException("Stopped viewing", "AbortError")); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
    signal.addEventListener("abort", stop, { once: true }); if (signal.aborted) stop();
  });
}
/** Browser lifecycle stops observing only. All AI work and results belong to authenticated durable tasks. */
export function useQuoteAiTask<K extends QuoteAiTaskKind>(kind: K, options: Options<K> = {}) {
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const chooseFallback = useAgentFallbackChoice();
  const scope = `${window.location.hash.split("?")[0]}:${kind}:${options.scope ?? "main"}`.slice(0, 240);
  const latest = useRef({ options, client: utils.client.quote.aiTasks, chooseFallback });
  useLayoutEffect(() => { latest.current = { options, client: utils.client.quote.aiTasks, chooseFallback }; });
  const observer = useRef<AbortController | null>(null);
  const taskRef = useRef<Task | null>(null);
  const generation = useRef(0);
  const [state, setState] = useState<{ data?: ResultMap[K]; partial?: ResultMap[K]; progressText?: string; timing?: Task["timing"]; input?: InputMap[K]; error: Error | null; isPending: boolean; isSubmitting: boolean; status: string; stale: boolean; startedAt?: number }>({ error: null, isPending: false, isSubmitting: false, status: "", stale: false });
  /** 提交空窗：请求已创建但服务端尚未确认任务，此时没有可取消的 requestId。 */
  function setSubmitting(on: boolean) {
    setState(current => ({ ...current, isSubmitting: on && !current.isPending, isPending: on || current.isPending }));
  }

  async function observe(task: Task, restored: boolean, signal: AbortSignal, version: number): Promise<ResultMap[K]> {
    let failures = 0;
    let previousPartial = "";
    let offeredUntil: number | null = null;
    let delay = 300;
    while (!signal.aborted) {
      taskRef.current = task;
      if (version !== generation.current) throw new DOMException("Stale observer", "AbortError");
      const input = task.input as InputMap[K];
      const accepted = latest.current.options.accept?.(input) !== false;
      if (task.status === "succeeded") {
        const result = task.result as ResultMap[K];
        setState({ data: result, input, timing: task.timing, error: null, isPending: false, isSubmitting: false, status: accepted ? "结果已保留" : "输入已变化，旧 AI 结果已保留，需重新生成", stale: !accepted });
        if (!accepted) throw new Error("输入或版本已变化，旧 AI 结果已保留，请基于当前内容重新生成");
        if (accepted) latest.current.options.onTaskId?.(task.requestId);
        if (accepted) latest.current.options.onSuccess?.(result, input, restored);
        return result;
      }
      const partialKey = accepted && task.partial ? stableStringify(task.partial) : "";
      if (partialKey && partialKey !== previousPartial) latest.current.options.onPartial?.(task.partial as ResultMap[K], input);
      previousPartial = partialKey;
      setState(current => ({ ...current, input, timing: task.timing, partial: accepted && task.partial ? task.partial as ResultMap[K] : undefined, progressText: accepted ? task.progressText : "", stale: !accepted }));
      if (["failed", "cancelled"].includes(task.status)) {
        // 标记“这条失败属于另一份输入”：恢复旧任务时界面可据此静默丢弃，避免无上下文的失败提示。
        const failure = new Error(task.error || "AI 任务未完成，输入已保留，可重试");
        if (!accepted) Object.assign(failure, { taskMismatch: true });
        throw failure;
      }
      setState(current => ({ ...current, isPending: true, isSubmitting: false, error: null, startedAt: current.startedAt ?? task.createdAt, status: !accepted ? "输入已变化，后台任务仍保留，请基于当前内容重新生成" : task.status === "queued" ? "已排队，可以离开或刷新，回来继续查看" : task.stage || "后台生成中，可以离开或刷新，回来继续查看" }));
      if (accepted && task.status === "awaiting_fallback" && task.fallbackUntil != null && task.fallbackUntil !== offeredUntil) {
        offeredUntil = task.fallbackUntil;
        await latest.current.chooseFallback(task.requestId, offeredUntil, signal);
      }
      // 自适应轮询：无进度时退避 300→600→1200，快任务少空等、长任务少打库；有进度文本维持 400ms 紧跟正文。
      delay = Math.min(delay * 2, 1200);
      await wait(signal, task.status === "queued" ? 1500 : task.progressText ? 400 : delay);
      try { task = await latest.current.client.get.query({ requestId: task.requestId }, { signal }); failures = 0; }
      catch (error) {
        signal.throwIfAborted();
        const code = (error as { data?: { code?: string } }).data?.code;
        if (code && !["INTERNAL_SERVER_ERROR", "TIMEOUT", "SERVICE_UNAVAILABLE"].includes(code)) throw error;
        if (++failures > 8) throw new Error("暂时无法连接后台，任务已保留，返回页面可继续查看");
        setState(current => ({ ...current, status: "正在恢复连接，后台任务仍在保留" }));
      }
    }
    throw new DOMException("Stopped viewing", "AbortError");
  }
  function fail(error: unknown, version: number) {
    if (version !== generation.current || (error as Error).name === "AbortError") return;
    const message = error instanceof Error ? error.message : "AI 任务失败，输入已保留";
    const failure = /unexpected|json|fetch failed|failed to fetch|network/i.test(message) ? new Error("AI 连接中断，输入已保留，可继续查看任务或重试") : new Error(message);
    if ((error as { taskMismatch?: boolean }).taskMismatch) Object.assign(failure, { taskMismatch: true });
    setState(current => ({ ...current, error: failure, isPending: false, status: failure.message }));
    latest.current.options.onError?.(failure, taskRef.current);
  }
  async function mutateAsync(input: InputMap[K], requestOptions?: { signal?: AbortSignal }): Promise<ResultMap[K]> {
    observer.current?.abort();
    const controller = new AbortController(); observer.current = controller;
    const version = ++generation.current;
    setState({ input, error: null, isPending: true, isSubmitting: true, status: "正在保存 AI 任务", stale: false, startedAt: Date.now() });
    // Retries of this submission share an ID; refresh observes server-accepted tasks by scope.
    const requestId = createBusinessId();
    taskRef.current = null;
    try {
      let task: Task | null = null;
      const previous = await latest.current.client.latest.query({ scope }, { signal: controller.signal });
      if (kind !== "recognize" && previous && previous.kind === kind && stableStringify(previous.input) === stableStringify(input)
        && (["queued", "running", "awaiting_fallback"].includes(previous.status) || (latest.current.options.reuseComplete && previous.status === "succeeded"))) task = previous;
      for (let attempt = 0; !task; attempt++) {
        try { task = await latest.current.client.start.mutate({ requestId, kind, scope, input }, { signal: controller.signal }); }
        catch (error) {
          controller.signal.throwIfAborted();
          const code = (error as { data?: { code?: string } }).data?.code;
          if (attempt >= 4 || (code && !["INTERNAL_SERVER_ERROR", "TIMEOUT", "SERVICE_UNAVAILABLE"].includes(code))) throw error;
          await wait(controller.signal, 1000 * (attempt + 1));
        }
      }
      // External UI AbortSignals detach a call, never cancel the durable server task.
      taskRef.current = task;
      setSubmitting(false);
      requestOptions?.signal?.throwIfAborted();
      return await observe(task, false, controller.signal, version);
    } catch (error) {
      setSubmitting(false);
      fail(error, version); throw error;
    }
  }
  function stopObserving() { observer.current?.abort(); generation.current++; }
  const operations = useRef({ observe, fail, mutateAsync, stopObserving });
  useLayoutEffect(() => { operations.current = { observe, fail, mutateAsync, stopObserving }; });
  useEffect(() => {
    if (!user?.id) return;
    // Older builds put the full prompt or attachment in this key. Never replay it on page load.
    try { sessionStorage.removeItem(`fde:ai-task:${user.id}:${scope}`); } catch { /* Storage can be unavailable. */ }
    if (options.enabled === false) return;
    const controller = new AbortController(); observer.current = controller;
    const version = ++generation.current;
    void (async () => {
      const saved = await latest.current.client.latest.query({ scope }, { signal: controller.signal });
      if (!saved || saved.kind !== kind || controller.signal.aborted || version !== generation.current) return;
      await operations.current.observe(saved, true, controller.signal, version);
    })().catch(error => operations.current.fail(error, version));
    return () => { controller.abort(); operations.current.stopObserving(); };
  }, [scope, user?.id, kind, options.enabled]);
  return { ...state,
    reset: () => setState({ error: null, isPending: false, isSubmitting: false, status: "", stale: false }),
    mutateAsync,
    mutate: (input: InputMap[K]) => { void operations.current.mutateAsync(input).catch(() => {}); },
    cancel: async () => {
      const task = taskRef.current; if (!task) throw new Error("任务仍在提交，请稍后再取消");
      await latest.current.client.cancel.mutate({ requestId: task.requestId });
      observer.current?.abort(); generation.current++;
      setState(current => ({ ...current, isPending: false, isSubmitting: false, status: "已主动取消，输入和已有内容已保留" }));
    },
  };
}
