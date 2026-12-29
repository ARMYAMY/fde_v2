import { describe, expect, it } from "vitest";
import { previewCustomerArchive, setArchiveDecision } from "../../domain/customer/archivePreview";
import type { ArchiveReviewCandidate, ArchiveReviewGroup } from "../../domain/customer/archivePreview";

const contacts = {
  id: "visit-contacts",
  fieldKey: "contacts",
  label: "联系人",
  kind: "list",
  before: Object.freeze(["项目联系人", "采购联系人"]),
  incoming: Object.freeze(["采购联系人", "验收联系人", "验收联系人"]),
} satisfies ArchiveReviewCandidate;

const schedule = {
  id: "visit-schedule",
  fieldKey: "schedule",
  label: "计划日期",
  kind: "single",
  before: "第一季度",
  incoming: "第二季度",
} satisfies ArchiveReviewCandidate;

const newField = {
  id: "visit-scope",
  fieldKey: "scope",
  label: "覆盖范围",
  kind: "single",
  before: null,
  incoming: "试点部门",
} satisfies ArchiveReviewCandidate;

const reviewGroup = {
  id: "account",
  label: "客户资料",
  candidates: [contacts, schedule],
} satisfies ArchiveReviewGroup;

const otherGroup = {
  id: "pilot",
  label: "试点",
  candidates: [newField],
} satisfies ArchiveReviewGroup;

describe("客户档案累计预览", () => {
  it("按组选择以后可改单项，并保留另一组的决定", () => {
    const initial = setArchiveDecision(new Map(), otherGroup.candidates, "replace");
    const batched = setArchiveDecision(initial, reviewGroup.candidates, "replace");
    const revised = setArchiveDecision(batched, [schedule], "defer");

    expect(batched.get(schedule.id)).toBe("replace");
    expect(previewCustomerArchive([reviewGroup, otherGroup], revised)).toMatchObject({
      changes: [
        { fieldKey: contacts.fieldKey, before: contacts.before, after: contacts.incoming },
        { fieldKey: newField.fieldKey, before: null, after: newField.incoming },
      ],
      deferred: [schedule],
    });
  });

  it.each([
    { decision: "replace", after: ["采购联系人", "验收联系人", "验收联系人"] },
    { decision: "append", after: ["项目联系人", "采购联系人", "采购联系人", "验收联系人", "验收联系人"] },
    { decision: "merge", after: ["项目联系人", "采购联系人", "验收联系人"] },
  ] as const)("列表用 $decision 预览该操作的结果", ({ decision, after }) => {
    const decisions = setArchiveDecision(new Map(), [contacts], decision);

    expect(previewCustomerArchive([reviewGroup], decisions)).toMatchObject({
      changes: [{ fieldKey: contacts.fieldKey, label: contacts.label, before: contacts.before, after }],
      deferred: [],
    });
  });

  it("按组追加只变更适用项，保留日期的覆盖选择", () => {
    const initial = setArchiveDecision(new Map(), [schedule], "replace");
    const decisions = setArchiveDecision(initial, reviewGroup.candidates, "append");

    expect(decisions.get(contacts.id)).toBe("append");
    expect(decisions.get(schedule.id)).toBe("replace");
    expect(previewCustomerArchive([reviewGroup], decisions).changes).toContainEqual(
      expect.objectContaining({ fieldKey: schedule.fieldKey, before: schedule.before, after: schedule.incoming }),
    );
  });

  it("同字段跨组按比对顺序累计，清除覆盖后重算，正式值保持原样", () => {
    const first = { ...contacts, id: "first", incoming: Object.freeze(["运维联系人"]) };
    const replacement = { ...contacts, id: "replacement", incoming: Object.freeze(["交接联系人"]) };
    const last = { ...contacts, id: "last", incoming: Object.freeze(["交接联系人", "维保联系人"]) };
    const groups = [
      { ...reviewGroup, candidates: [first, replacement] },
      { ...otherGroup, candidates: [last] },
    ];
    const withMerge = setArchiveDecision(new Map(), [last], "merge");
    const withReplacement = setArchiveDecision(withMerge, [replacement], "replace");
    const decisions = setArchiveDecision(withReplacement, [first], "append");

    expect(previewCustomerArchive(groups, decisions).changes).toMatchObject([
      { before: contacts.before, after: ["交接联系人", "维保联系人"] },
    ]);

    const revised = setArchiveDecision(decisions, [replacement], undefined);
    expect(revised.has(replacement.id)).toBe(false);
    expect(previewCustomerArchive(groups, revised).changes).toMatchObject([
      { before: contacts.before, after: ["项目联系人", "采购联系人", "运维联系人", "交接联系人", "维保联系人"] },
    ]);
    expect(previewCustomerArchive(groups, new Map())).toEqual({ changes: [], deferred: [] });
    expect(contacts.before).toEqual(["项目联系人", "采购联系人"]);
  });

  it("累计结果回到正式值时不列为拟变更", () => {
    const restore = { ...schedule, id: "restore-date", incoming: schedule.before };
    const candidates = [schedule, restore];
    const decisions = setArchiveDecision(new Map(), candidates, "replace");

    expect(previewCustomerArchive([{ ...reviewGroup, candidates }], decisions)).toEqual({
      changes: [],
      deferred: [],
    });
  });

  it("两次同字段合并保留首次出现顺序，仅去除完全相同的文本", () => {
    const before = Object.freeze(["项目联系人", "采购联系人", "项目联系人"]);
    const first = { ...contacts, id: "merge-first", before };
    const second = {
      ...contacts, id: "merge-second", before,
      incoming: Object.freeze(["验收联系人", "运维联系人", "采购联系人", "验收联系人 "]),
    };
    const groups = [
      { ...reviewGroup, candidates: [first] },
      { ...otherGroup, candidates: [second] },
    ];
    const original = structuredClone(groups);
    const secondSelected = setArchiveDecision(new Map(), [second], "merge");
    const bothSelected = setArchiveDecision(secondSelected, [first], "merge");
    const { changes, deferred } = previewCustomerArchive(groups, bothSelected);

    expect(changes).toEqual([{
      fieldKey: contacts.fieldKey, label: contacts.label, before,
      after: ["项目联系人", "采购联系人", "验收联系人", "运维联系人", "验收联系人 "],
    }]);
    expect(deferred).toEqual([]);
    expect(groups).toEqual(original);
    expect(before).toEqual(["项目联系人", "采购联系人", "项目联系人"]);
  });

  it("纯预览标记只出现在对应拟变更中，普通变更继续省略该属性", () => {
    const previewOnlyDate = { ...schedule, previewOnly: true };
    const group = { ...reviewGroup, candidates: [contacts, previewOnlyDate] };
    const selected = setArchiveDecision(new Map(), group.candidates, "replace");
    const { changes } = previewCustomerArchive([group], selected);

    expect(changes).toEqual([
      { fieldKey: contacts.fieldKey, label: contacts.label, before: contacts.before, after: contacts.incoming },
      { fieldKey: schedule.fieldKey, label: schedule.label, before: schedule.before, after: schedule.incoming, previewOnly: true },
    ]);
    expect(Object.hasOwn(changes[0], "previewOnly")).toBe(false);
    const cancelled = setArchiveDecision(selected, [previewOnlyDate], undefined);
    expect(previewCustomerArchive([group], cancelled).changes).toEqual([changes[0]]);
    expect(schedule.before).toBe("第一季度");
  });

  it("补充证据保留正式值，并将同一目标的每条新来源独立列入预览", () => {
    const candidate = {
      id: "source-1", fieldKey: "action-item:41:evidence:source-1", label: "补充承诺证据",
      kind: "evidence", before: "安排试点评审 · 2026-12-15", incoming: "安排试点评审 · 2026-12-15",
      evidence: { source: "拜访8 · 材料版本2 · 新的承诺引文", proposal: "建议技术负责人跟进" },
    } satisfies ArchiveReviewCandidate;
    const next = { ...candidate, id: "source-2", fieldKey: "action-item:41:evidence:source-2", evidence: { source: "拜访9 · 另一条承诺引文" } };
    const candidates = [candidate, next];
    const group = { id: "commitment", label: "承诺", candidates };
    const original = structuredClone(group);
    const decisions = setArchiveDecision(new Map(), candidates, "attach_evidence");

    expect(previewCustomerArchive([group], decisions)).toEqual({
      changes: candidates.map(({ fieldKey, label, before, incoming, evidence }) => ({ fieldKey, label, before, after: incoming, evidence })),
      deferred: [],
    });
    const revised = setArchiveDecision(decisions, [next], "defer");
    expect(previewCustomerArchive([group], revised)).toMatchObject({
      changes: [{ fieldKey: candidate.fieldKey, before: candidate.before, after: candidate.before }],
      deferred: [next],
    });
    expect(setArchiveDecision(new Map(), candidates, "replace").size).toBe(0);
    expect(setArchiveDecision(new Map(), [schedule], "attach_evidence").size).toBe(0);
    expect(group).toEqual(original);
  });
});
