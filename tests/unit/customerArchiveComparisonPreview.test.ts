import { describe, expect, it } from "vitest";
import { adaptArchiveComparison, commitmentReviewDrafts } from "../../domain/customer/archiveComparisonPreview";
import { archiveDecisionOptions, previewCustomerArchive, setArchiveDecision } from "../../domain/customer/archivePreview";
import type { ArchiveDecision } from "../../domain/customer/archivePreview";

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
  it("输出固定身份和明确操作字段，数据库候选版本由真实投影提供", () => {
    const withTarget = { ...oldValue, targetId: 41 };
    const { groups } = adaptArchiveComparison(comparison([
      compareItem("date", { oldValues: [withTarget] }),
      compareItem("new", { status: "supplement", reason: "no_old_value", targetKey: null, oldValues: [] }),
      compareItem("evidence", { status: "duplicate", reason: "same_values", newValue: commitment, oldValues: [withTarget] }),
      compareItem("owner", { reason: "different_owners", newValue: { ...commitment, owner: "us" }, oldValues: [withTarget] }),
    ]), "snapshot", { commitmentMode: true, newEvidenceByCandidateId: new Map([["evidence", { source: "登记版本2的新引文" }]]) });
    const decisions = new Map<string, ArchiveDecision>([
      [decisionId("date"), "replace" as const], [decisionId("new"), "append" as const],
      [decisionId("evidence"), "attach_evidence" as const], [decisionId("owner"), "defer" as const],
    ]);
    expect(commitmentReviewDrafts(groups, decisions)).toEqual([
      { candidateId: "date", candidateVersion: 2, operation: "update", targetId: 41, targetVersion: 3, fields: { dueDate: "2026-12-22" } },
      { candidateId: "new", candidateVersion: 2, operation: "create" },
      { candidateId: "evidence", candidateVersion: 2, operation: "attach_evidence", targetId: 41, targetVersion: 3 },
      { candidateId: "owner", candidateVersion: 2, operation: "defer" },
    ]);
    expect(commitmentReviewDrafts(groups, decisions).every(draft => !Object.hasOwn(draft, "expectedCandidateVersion"))).toBe(true);
  });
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

  it("正式承诺模式将承诺方差异留待核对，旧调用继续提供原操作", () => {
    const input = comparison([compareItem("改承诺方", {
      reason: "different_owners",
      oldValues: [{ ...oldValue, targetId: 41 }],
      newValue: { ...commitment, owner: "us", dueDate: null },
    })]);
    const formal = adaptArchiveComparison(input, "archive-3", { commitmentMode: true });
    const candidate = formal.groups[0].candidates[0];
    expect(candidate).toMatchObject({ kind: "unresolved", notice: "承诺方差异待确认，本轮可暂缓。" });
    expect(archiveDecisionOptions(candidate)).toEqual(["defer"]);
    expect(candidate.source.oldValues[0].targetId).toBe(41);
    expect(adaptArchiveComparison(input, "archive-3").groups[0].candidates[0].kind).toBe("single");
  });

  it("重复承诺的新来源可单独补证据，正式内容和日期保持原值", () => {
    const input = comparison([compareItem("重复", {
      status: "duplicate", reason: "same_values", newValue: commitment,
      oldValues: [{ ...oldValue, targetId: 41 }],
    })]);
    const evidence = { source: "拜访8 · 材料版本2 · 安排试点评审", proposal: "建议技术负责人跟进" };
    const reviewKey = JSON.stringify([5, 8, 9, 2, 6, 12, 2, "archive-3"]);
    const result = adaptArchiveComparison(input, "archive-3", {
      commitmentMode: true, reviewKey, newEvidenceByCandidateId: new Map([["重复", evidence]]),
    });
    const candidate = result.groups[0].candidates[0];
    expect(result.reviewKey).toBe(reviewKey);
    expect(candidate).toMatchObject({
      kind: "evidence", evidence,
      before: "安排试点评审\n承诺方：客户方\n到期日：2026-12-15",
      incoming: "安排试点评审\n承诺方：客户方\n到期日：2026-12-15",
      source: { candidateId: "重复", candidateVersion: 2, oldValues: [{ targetId: 41, version: 3 }] },
    });
    expect(archiveDecisionOptions(candidate)).toEqual(["attach_evidence", "defer"]);
    const selected = setArchiveDecision(new Map(), [candidate], "attach_evidence");
    expect(previewCustomerArchive(result.groups, selected).changes).toMatchObject([
      { before: candidate.before, after: candidate.before, evidence },
    ]);
    expect(adaptArchiveComparison(input, "archive-3").groups).toEqual([]);
  });

  it("重复承诺缺少新来源时给出适用原因，并支持暂缓", () => {
    const input = comparison([compareItem("重复", {
      status: "duplicate", reason: "same_values", newValue: commitment,
      oldValues: [{ ...oldValue, targetId: 41 }],
    })]);
    for (const newEvidenceByCandidateId of [undefined, new Map([["重复", { source: "  " }]])]) {
      const result = adaptArchiveComparison(input, "archive-3", { commitmentMode: true, newEvidenceByCandidateId });
      const candidate = result.groups[0].candidates[0];
      expect(candidate).toMatchObject({ kind: "unresolved", notice: "当前承诺的新增来源尚待核实，可暂缓后补充依据。" });
      expect(archiveDecisionOptions(candidate)).toEqual(["defer"]);
    }
  });

  it.each([
    { targetId: undefined, version: 3 },
    { targetId: 0, version: 3 },
    { targetId: 41, version: -1 },
    { targetId: 41, version: 1.5 },
  ])("正式承诺模式保留未核实的数字目标和行版本 $targetId/$version", (target) => {
    const input = comparison([compareItem("日期", { oldValues: [{ ...oldValue, ...target }] }),
      compareItem("重复", { status: "duplicate", reason: "same_values", newValue: commitment, oldValues: [{ ...oldValue, ...target }] })]);
    const result = adaptArchiveComparison(input, "archive-3", {
      commitmentMode: true, newEvidenceByCandidateId: new Map([["重复", { source: "拜访8 · 新来源" }]]),
    });
    expect(result.groups[0].candidates.map(candidate => archiveDecisionOptions(candidate))).toEqual([["defer"], ["defer"]]);
    expect(result.groups[0].candidates[0].source.oldValues[0].targetId).toBe(target.targetId);
  });

  it("正式模式保留明确数字目标的日期覆盖和新承诺追加", () => {
    const result = adaptArchiveComparison(comparison([
      compareItem("日期", { oldValues: [{ ...oldValue, targetId: 41 }] }),
      compareItem("新增", { status: "supplement", reason: "no_old_value", targetKey: null, oldValues: [] }),
    ]), "archive-3", { commitmentMode: true });
    expect(result.groups[0].candidates.map(candidate => archiveDecisionOptions(candidate))).toEqual([
      ["replace", "defer"], ["append", "defer"],
    ]);
  });
});
