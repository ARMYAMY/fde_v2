import { useConfirm } from "@/components/common/AppConfirm";
import { trpc } from "@/providers/trpc";

let pendingPrompt = Promise.resolve();

export function useAgentFallbackChoice() {
  const confirm = useConfirm();
  const { client } = trpc.useUtils();
  return (requestId: string, fallbackUntil: number, signal: AbortSignal) => {
    const prompt = pendingPrompt.then(async () => {
      if (signal.aborted || Date.now() >= fallbackUntil) return;
      const accept = await confirm({
        title: "智能体响应超时",
        description: "可以用默认大语言模型继续。选择结束或等待超时会保留输入和已有结果。",
        confirmLabel: "切换默认模型",
        cancelLabel: "结束本次生成",
        deadline: fallbackUntil,
        signal,
      });
      if (!signal.aborted && Date.now() < fallbackUntil) {
        await client.quote.decideAgentFallback.mutate({ requestId, accept }, { signal });
      }
    });
    pendingPrompt = prompt.catch(() => {});
    return prompt;
  };
}
