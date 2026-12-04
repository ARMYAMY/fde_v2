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
});
