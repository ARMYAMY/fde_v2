import { expect, it } from "vitest";
import { historyReview } from "../../domain/project/exportAiHistory";

const source = { id: 10, title: "合成资料", archivedAt: null };
const row = {
  id: 123, operation: "update", status: "rejected", mode: null, displayName: null,
  username: null, reviewedAt: null, reason: null, entityType: null, entityId: null,
  targetType: "requirement", targetId: 9,
};

it.each([
  ["project_profile", "background"], ["requirement", "businessValue"], ["decision", "finalChoice"],
  ["action_item", "dependencyNote"], ["plan_phase", "expectedOutcome"], ["progress_update", "blockers"],
  ["risk", "mitigation"], ["stakeholder", "concerns"], ["delivery_draft", "knownIssues"],
])("shows saved %s fields without injecting headings, HTML or leaking arbitrary keys", (type, key) => {
  const body = historyReview({ ...row, type, payload: {
    [key]: "合成内容\r\n# 伪标题\r<script>text</script>", storageKey: "PRIVATE", evidenceQuote: "PRIVATE",
  } }, source);
  expect(body).toContain("合成内容\n    # 伪标题\n    <script>");
  expect(body).not.toContain("PRIVATE");
  expect(body).toContain("建议目标：需求 #9");
  expect(body).toContain("确认时间：未保存");
  expect(body).toContain("确认人员：未保存");
});

it("allowlists nested options and artifacts without restoring URLs or hidden JSON", () => {
  const item = { title: "候选方案", name: "交付清单", description: "合成说明", externalUrl: "PRIVATE" };
  const result = (type: string) => historyReview({ ...row, type,
    payload: { options: [item], artifacts: [item], requirementIds: [5, "PRIVATE", 7] } }, source);
  expect(result("decision")).toContain("候选方案");
  expect(result("decision")).not.toContain("交付清单");
  expect(result("delivery_draft")).toContain("交付清单");
  expect(result("delivery_draft")).toContain("关联需求编号：5、7");
  expect(result("delivery_draft")).not.toContain("PRIVATE");
  expect(result("unknown")).not.toContain("候选方案");
  expect(result("unknown")).toContain("未知类型");
});

it("distinguishes evidence-only adoption and does not invent an original suggestion", () => {
  const result = historyReview({ ...row, type: "decision", status: "accepted", mode: "attach_evidence",
    payload: { title: "审核快照" }, entityType: "decision", entityId: 45, username: "fixture" }, source);
  expect(result).toContain("仅关联证据");
  expect(result).toContain("决策 #45");
  expect(result).toContain("确认人员：fixture");
  expect(result).toContain("未单独保存");
  expect(result.match(/审核快照/g)).toHaveLength(1);
});
