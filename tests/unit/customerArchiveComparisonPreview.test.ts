import { describe, expect, it } from "vitest";
import { adaptArchiveComparison } from "../../domain/customer/archiveComparisonPreview";
import { archiveDecisionOptions, previewCustomerArchive, setArchiveDecision } from "../../domain/customer/archivePreview";

type ComparisonResult = Parameters<typeof adaptArchiveComparison>[0];
type ComparisonItem = ComparisonResult["items"][number];

const commitment = { category: "commitment", content: "安排试点评审", owner: "customer", dueDate: "2026-12-15" } as const;
const targetKey = "action_item:41" as const;
const oldValue = { targetKey, version: 3, sourceVisitId: 7, value: commitment } as const;

function compareItem(candidateId: string, overrides: Partial<ComparisonItem> = {}): ComparisonItem {
  return {
    candidateId,
    candidateVersion: 2,
    groupKey: "commitment",
    status: "conflict",
    reason: "different_due_dates",
    targetKey,
    oldValues: [oldValue],
    newValue: { ...commitment, dueDate: "2026-12-22" },
    ...overrides,
  };
}

function comparison(items: ComparisonResult["items"]): ComparisonResult {
  return { customerGroupId: 5, visitId: 8, summaryId: 12, items };
}

const decisionId = (candidateId: string, version = 2) => JSON.stringify([candidateId, version]);

describe("将客户档案比对结果转换为累计预览", () => {
  it("保留分组与组内顺序，排除重复项并按档案字段提供可用操作", () => {
    const { groups } = adaptArchiveComparison(comparison([
      compareItem("风险", {
        groupKey: "risk",
        status: "unavailable",
        reason: "archive_unavailable",
        targetKey: null,
        oldValues: [],
        newValue: { category: "risk", content: "审批周期待明确" },
      }),
      compareItem("补日期", {
        status: "supplement",
        reason: "additional_due_date",
        oldValues: [{ ...oldValue, value: { ...commitment, dueDate: null } }],
      }),
      compareItem("重复", { status: "duplicate", reason: "same_values", newValue: commitment }),
      compareItem("改承诺方", {
        reason: "different_owners",
        newValue: { ...commitment, owner: "us", dueDate: null },
      }),
      compareItem("新承诺", {
        status: "supplement",
        reason: "no_old_value",
        targetKey: null,
        oldValues: [],
        newValue: { ...commitment, content: "提供试点材料" },
      }),
    ]), "archive-3");

    expect(groups.map(({ candidates }) => candidates.map(({ id }) => id))).toEqual([
      [decisionId("风险")],
      [decisionId("补日期"), decisionId("改承诺方"), decisionId("新承诺")],
    ]);
    const [date, owner, addition] = groups[1].candidates;
    expect(date).toMatchObject({
      kind: "single",
      fieldKey: `${targetKey}:dueDate`,
      before: null,
      incoming: "2026-12-22",
      source: {
        candidateId: "补日期",
        candidateVersion: 2,
        targetKey,
        oldValues: [{ ...oldValue, value: { ...commitment, dueDate: null } }],
        newValue: { ...commitment, dueDate: "2026-12-22" },
      },
    });
    expect(owner).toMatchObject({ kind: "single", fieldKey: `${targetKey}:owner` });
    expect(addition.kind).toBe("new");
    expect(archiveDecisionOptions(date)).toEqual(["replace", "defer"]);
    expect(archiveDecisionOptions(owner)).toEqual(["replace", "defer"]);
    expect(archiveDecisionOptions(addition)).toEqual(["append", "defer"]);
    expect(archiveDecisionOptions(groups[0].candidates[0])).toEqual(["defer"]);
  });

  it("多目标、目标失配和承诺方与日期同时变化时只允许暂缓", () => {
    const { groups } = adaptArchiveComparison(comparison([
      compareItem("多目标", {
        status: "needs_review",
        reason: "multiple_old_values",
        targetKey: null,
        oldValues: [oldValue, { ...oldValue, targetKey: "action_item:42" }],
      }),
      compareItem("目标失配", { targetKey: "action_item:42" }),
      compareItem("双字段", {
        reason: "different_owners",
        newValue: { ...commitment, owner: "us", dueDate: "2026-12-22" },
      }),
    ]), "archive-3");

    const { candidates } = groups[0];
    expect(candidates.map(({ kind }) => kind)).toEqual(["unresolved", "unresolved", "unresolved"]);
    expect(candidates[0]).toMatchObject({
      source: { targetKey: null, oldValues: [oldValue, { ...oldValue, targetKey: "action_item:42" }] },
    });
    const invalid = setArchiveDecision(new Map(), candidates, "replace");
    expect(invalid.size).toBe(0);
    const deferred = setArchiveDecision(invalid, candidates, "defer");
    expect(previewCustomerArchive(groups, deferred)).toEqual({ changes: [], deferred: candidates });
  });

  it("缺少旧值时，不把尚未核实的日期列为可追加承诺", () => {
    const dates = ["下周三", "2026-02-29", "2028-02-29", null];
    const { groups } = adaptArchiveComparison(comparison(dates.map((dueDate, index) => compareItem(`new-${index}`, {
      status: "supplement",
      reason: "no_old_value",
      targetKey: null,
      oldValues: [],
      newValue: { ...commitment, dueDate },
    }))), "archive-3");
    const { candidates } = groups[0];

    expect(candidates.map(({ kind }) => kind)).toEqual(["unresolved", "unresolved", "new", "new"]);
    expect(candidates[0].source.newValue.dueDate).toBe("下周三");
    const appended = setArchiveDecision(new Map(), candidates, "append");
    const { changes } = previewCustomerArchive(groups, appended);
    expect(changes.map(({ fieldKey }) => fieldKey)).toEqual(candidates.slice(2).map(({ fieldKey }) => fieldKey));
  });

  it("同一日期按比对顺序预览，批量覆盖后可改单项，新增承诺按独立记录追加", () => {
    const input = comparison([
      compareItem("第一次改日期"),
      compareItem("第二次改日期", { newValue: { ...commitment, dueDate: "2026-12-29" } }),
      compareItem("新承诺", {
        status: "supplement",
        reason: "no_old_value",
        targetKey: null,
        oldValues: [],
        newValue: { ...commitment, content: "提供试点材料" },
      }),
    ]);
    const original = structuredClone(input);
    const { groups } = adaptArchiveComparison(input, "archive-3");
    const { candidates } = groups[0];
    const replaced = setArchiveDecision(new Map(), candidates, "replace");
    expect(previewCustomerArchive(groups, replaced).changes).toMatchObject([
      { fieldKey: `${targetKey}:dueDate`, before: "2026-12-15", after: "2026-12-29" },
    ]);

    const revised = setArchiveDecision(replaced, [candidates[1]], "defer");
    const appended = setArchiveDecision(revised, candidates, "append");
    expect(previewCustomerArchive(groups, appended)).toMatchObject({
      changes: [
        { fieldKey: `${targetKey}:dueDate`, before: "2026-12-15", after: "2026-12-22" },
        { before: null },
      ],
      deferred: [{ id: decisionId("第二次改日期") }],
    });
    expect(input).toEqual(original);
  });

  it("隔离客户、拜访、分析和档案快照，候选版本进入决策标识", () => {
    const scope = comparison([compareItem("日期")]);
    const baseline = adaptArchiveComparison(scope, "archive-3");
    expect(adaptArchiveComparison(scope, "archive-3").reviewKey).toBe(baseline.reviewKey);
    expect(adaptArchiveComparison(scope, "archive-4").reviewKey).not.toBe(baseline.reviewKey);
    expect(adaptArchiveComparison({ ...scope, customerGroupId: 6 }, "archive-3").reviewKey).not.toBe(baseline.reviewKey);
    expect(adaptArchiveComparison({ ...scope, visitId: 9 }, "archive-3").reviewKey).not.toBe(baseline.reviewKey);
    expect(adaptArchiveComparison({ ...scope, summaryId: 13 }, "archive-3").reviewKey).not.toBe(baseline.reviewKey);

    const next = adaptArchiveComparison(comparison([compareItem("日期", { candidateVersion: 3 })]), "archive-3");
    expect(baseline.groups[0].candidates[0].id).toBe(decisionId("日期"));
    expect(next.groups[0].candidates[0].id).toBe(decisionId("日期", 3));
  });
});
