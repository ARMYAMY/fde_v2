import {
  auditOpenJiuwenFallback,
  auditOpenJiuwenValidatedResult,
  OpenJiuwenError,
  type AgentCallContext,
  type OpenJiuwenAgentReply,
} from "../integrations/openjiuwen";

export type ValidatedAuditContext = AgentCallContext & { shortCode: string };

/**
 * 业务校验通过后才记 success；业务校验失败时补记 fallback。
 * 用于 deferAudit 的入口，避免同一次调用出现「先 success、再静默降级」。
 */
export function auditAcceptedReply(reply: OpenJiuwenAgentReply, channel: string, context: ValidatedAuditContext): void {
  auditOpenJiuwenValidatedResult(reply, channel, context);
}

export function auditRejectedReply(
  reply: OpenJiuwenAgentReply,
  channel: string,
  context: ValidatedAuditContext,
  message: string,
): void {
  const error = new OpenJiuwenError(message, "protocol");
  error.requestId = reply.requestId;
  error.latencyMs = reply.latencyMs;
  auditOpenJiuwenFallback(error, channel, {
    ...context,
    requestId: reply.requestId,
    latencyMs: reply.latencyMs,
  });
}
