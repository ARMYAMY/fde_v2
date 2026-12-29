import { auditLogs } from "../../schema";
import { withProjectWriteTransaction } from "../../../api/repositories/projectWriteRepository";

export type TransferEnd = "server_finished" | "stream_closed" | "cancelled" | "failed";
type TransferPhase = "issued" | "prepared" | "denied" | TransferEnd;

export type TransferAudit = Readonly<{
  userId: number;
  projectId: number;
  sourceDocumentId: number;
  version: number;
  requestOperationId: number;
  operationId: number;
}>;

// writeAudit labels its source "human". Keep the agent identity without changing
// the shared writer, incrementing project versions or persisting any file metadata.
export function recordTransferAudit(ref: TransferAudit, phase: TransferPhase, reason?: string) {
  withProjectWriteTransaction(tx => {
    tx.insert(auditLogs).values({
      actorUserId: ref.userId,
      entityType: "project",
      entityId: ref.projectId,
      action: "project.mcp_download." + phase,
      source: "agent",
      afterJson: {
        operationId: ref.operationId,
        requestOperationId: ref.requestOperationId,
        sourceDocumentId: ref.sourceDocumentId,
        version: ref.version,
        reason,
      },
    }).run();
  });
}
