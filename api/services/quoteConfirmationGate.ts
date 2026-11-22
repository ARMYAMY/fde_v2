import { TRPCError } from "@trpc/server";

/** 确认单对客外发的统一闸门（下载 / 邮件 / 飞书同口径）。 */
export function assertConfirmationExportable(loaded: { approvalGate: { canExport: boolean } | null; deletedAt: Date | null }) {
  if (loaded.deletedAt) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "该报价已删除（可在回收站恢复），不能发送或导出客户确认单" });
  }
  if (loaded.approvalGate && !loaded.approvalGate.canExport) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "报价尚未审批通过，暂不能发送或导出客户确认单；请等待管理员或指定审批人批准" });
  }
}
