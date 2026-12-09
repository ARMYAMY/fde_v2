export const RISK_STATUSES = ["open", "mitigating", "closed"] as const;
export const OPEN_RISK_STATUSES = ["open", "mitigating"] as const;
export type RiskStatus = typeof RISK_STATUSES[number];
export function isRiskStatus(value: string): value is RiskStatus {
  return RISK_STATUSES.some(status => status === value);
}
// Historical unknown values must not silently disappear from pending-risk counts.
// This read compatibility does not permit new status values on writes.
export function isUnclosedRiskStatus(status: string) {
  return status !== "closed";
}

export function riskClosureError(status: string, mitigation: string | null | undefined) {
  return status === "closed" && !mitigation?.trim() ? "关闭风险前请填写有效应对措施" : null;
}

// Callers pass the effective record set; deletion filtering belongs to the reader.
export function riskCounts(rows: readonly { status: string }[]) {
  const counts = { total: rows.length, open: 0, mitigating: 0, closed: 0, unclosed: 0 };
  for (const row of rows) {
    if (row.status === "open") counts.open++;
    if (row.status === "mitigating") counts.mitigating++;
    if (row.status === "closed") counts.closed++;
    if (isUnclosedRiskStatus(row.status)) counts.unclosed++;
  }
  return counts;
}
