import { withProjectWriteTransaction, writeAudit } from "../../../api/repositories/projectWriteRepository";

export function recordZipAudit(actorId: number, projectId: number, requestId: string,
  outcome: "started" | "prepared" | "sent" | "cancelled" | "failed",
  totals?: { files: number; bytes: number }
) {
  withProjectWriteTransaction(tx => {
    writeAudit(tx, actorId, "project", projectId, "project.export_zip." + outcome,
      null, { requestId, ...totals });
  });
}
