import type { QuoteBreakdown } from "@contracts/quote";

/**
 * 按角色裁剪修订里的内部测算字段（成本/毛利/红线）。
 * 口径：报价负责人、管理员、持 quote:approve / contract:finalize 授权者可见（与“可导出/可审批”同一组人）。
 * 其余可读用户（internal 项目成员、未挂项目报价的普通登录用户）拿到 projectSummary 置空的明细，
 * 客户侧金额（totals/lines）不受影响；前端已有 projectSummary 判空分支，会显示“无内部测算”。
 */
export function redactInternalMetricsFor<T extends { breakdownJson: QuoteBreakdown }>(
  revisions: T[],
  visible: boolean,
): T[] {
  if (visible) return revisions;
  return revisions.map(revision => ({
    ...revision,
    breakdownJson: {
      ...revision.breakdownJson,
      projectSummary: undefined,
    } as QuoteBreakdown,
  }));
}
