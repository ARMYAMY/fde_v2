import { createHash } from "node:crypto";

export function riskOperationKey(
  projectId: number,
  actorId: number,
  action: string,
  input: { operationId?: string }
) {
  const { operationId, ...body } = input;
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ action, body }))
    .digest("hex");
  return {
    uniqueKey: `risk_operation:${projectId}:${actorId}:${operationId ?? fingerprint}`,
    fingerprint,
    metadata: { riskOperationHash: fingerprint },
  };
}
