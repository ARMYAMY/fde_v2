import { AsyncLocalStorage } from "node:async_hooks";
import { TRPCError } from "@trpc/server";

const modelOnly = new AsyncLocalStorage<boolean>();
export const withAgentFallbackMode = <T>(fallback: boolean, action: () => T): T => modelOnly.run(fallback, action);
export const useDefaultModelOnly = () => modelOnly.getStore() === true;

export class AgentFallbackChoiceRequired extends TRPCError {
  readonly agentRequestId: string | undefined;
  constructor(agentRequestId?: string) {
    super({ code: "TIMEOUT", message: "智能体响应超时。可在 AI 任务中选择是否切换默认模型。" });
    this.agentRequestId = agentRequestId;
  }
}

export function requireAgentFallbackChoice(error: unknown) {
  if (!(error instanceof Error) || error.name !== "OpenJiuwenError") return;
  const failure = error as Error & { timedOut?: boolean; status?: number; requestId?: string };
  if (failure.timedOut || failure.status === 408 || failure.status === 504) throw new AgentFallbackChoiceRequired(failure.requestId);
}
