import { describe, expect, it } from "vitest";
import { assertConfirmationExportable } from "./quoteConfirmationGate";

type Gate = { canExport: boolean; reasons: string[] };
type Case = { ownerUserId: number; presentation: Record<string, never>; breakdown: null; approvalGate: Gate | null };

const base: Case = { ownerUserId: 1, presentation: {} as Record<string, never>, breakdown: null, approvalGate: null };

describe("确认单对客外发闸门（下载/邮件/飞书同口径）", () => {
  it("已批准且未删除：放行", () => {
    const doc: Case = { ...base, approvalGate: { canExport: true, reasons: [] } };
    expect(() => assertConfirmationExportable({ ...doc, deletedAt: null })).not.toThrow();
  });

  it("无闸门信息（旧数据/缺版本）：放行，不误伤历史单据", () => {
    expect(() => assertConfirmationExportable({ ...base, deletedAt: null })).not.toThrow();
  });

  it("待审批（pending_approval）：三通道一律拦截，管理员也不能跳过", () => {
    const doc: Case = { ...base, approvalGate: { canExport: false, reasons: ["amount"] } };
    expect(() => assertConfirmationExportable({ ...doc, deletedAt: null })).toThrowError(/尚未审批通过/);
  });

  it("成本未知（cost_unknown）：拦截", () => {
    const doc: Case = { ...base, approvalGate: { canExport: false, reasons: ["cost_unknown"] } };
    expect(() => assertConfirmationExportable({ ...doc, deletedAt: null })).toThrowError(/尚未审批通过/);
  });

  it("已删除（回收站）报价：拦截并提示恢复路径", () => {
    const doc: Case = { ...base, approvalGate: { canExport: true, reasons: [] } };
    expect(() => assertConfirmationExportable({ ...doc, deletedAt: new Date() })).toThrowError(/已删除/);
  });
});
