import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CustomerProfileComparisonItem } from "../contracts/customerProfileComparison";
import { CustomerProfileComparison } from "../src/components/customer/CustomerProfileComparison";

const newValue = { category: "commitment", content: "测试客户交付清单", owner: "us", dueDate: "2026-12-14" } as const;
const item = {
  candidateId: "commitment:us:0",
  candidateVersion: 2,
  groupKey: "commitment",
  targetKey: "action_item:8",
  oldValues: [{ targetKey: "action_item:8", version: 1, sourceVisitId: 70, value: { ...newValue, dueDate: "2026-12-11" } }],
  newValue,
} as const;

describe("CustomerProfileComparison", () => {
  it.each([
    ["duplicate", "same_values", "重复", "2026-12-14"],
    ["supplement", "additional_due_date", "补充", null],
    ["conflict", "different_due_dates", "冲突", "2026-12-11"],
  ] as const)("renders the %s label and side-by-side values", (status, reason, label, oldDate) => {
    const [old] = item.oldValues;
    const row = { ...item, status, reason, oldValues: [{ ...old, value: { ...old.value, dueDate: oldDate } }] };
    const html = renderToStaticMarkup(<CustomerProfileComparison item={row} />);

    expect(html).toContain(label);
    expect(html).toContain("AI 候选");
    expect(html).toContain("已确认档案");
    expect(html).toContain("2026-12-14");
    expect(html).toContain(oldDate ?? "未记录");
    expect(html).not.toMatch(/<(?:button|form|input)\b/u);
  });

  it.each([
    ["supplement", "no_old_value", "无旧值"],
    ["unavailable", "archive_unavailable", "无法取得已确认档案"],
    ["unavailable", "category_unmapped", "该类别尚未接入已确认档案"],
    ["needs_review", "empty_content", "候选内容为空，无法定位旧值"],
  ] as const)("shows why the archive is empty for %s", (status, reason, message) => {
    const row: CustomerProfileComparisonItem = { ...item, status, reason, targetKey: null, oldValues: [] };
    expect(renderToStaticMarkup(<CustomerProfileComparison item={row} />)).toContain(message);
  });
});
