import { describe, expect, it } from "vitest";
import { compareProfileCandidates } from "./compareProfileCandidates";

const scope = { customerGroupId: 10, visitId: 82, summaryId: 56 };

function candidate(id: string, content: string, dueDate: string | null) {
  return {
    id,
    version: 2,
    customerGroupId: scope.customerGroupId,
    sourceVisitId: scope.visitId,
    sourceSummaryId: scope.summaryId,
    value: { category: "commitment", owner: "us", content, dueDate } as const,
  };
}

function old(id: number, content: string, dueDate: string | null) {
  return {
    id,
    version: 3,
    customerGroupId: scope.customerGroupId,
    sourceVisitId: 71,
    confirmed: true,
    value: Object.freeze({ category: "commitment", owner: "us", content, dueDate } as const),
  };
}

describe("compareProfileCandidates", () => {
  it("compares duplicate, supplement, conflict and no old value for the same customer", () => {
    const archive = Object.freeze([
      Object.freeze(old(1, "发送部署清单。", "2026-12-10")),
      Object.freeze(old(2, "确认培训人数", null)),
      Object.freeze(old(3, "交付测试报告", "2026-12-11")),
    ]);
    const candidates = [
      candidate("commitment:us:0", " 发送部署清单 ", "2026-12-10"),
      candidate("commitment:us:1", "确认培训人数", "2026-12-08"),
      candidate("commitment:us:2", "交付测试报告", "2026-12-14"),
      candidate("commitment:us:3", "预约验收演示", null),
    ];
    const before = structuredClone(archive);
    const first = compareProfileCandidates(scope, candidates, archive);

    expect(first).toMatchObject({
      ...scope,
      items: [
        {
          candidateId: "commitment:us:0",
          candidateVersion: 2,
          groupKey: "commitment",
          status: "duplicate",
          targetKey: "action_item:1",
          newValue: { content: " 发送部署清单 ", dueDate: "2026-12-10" },
          oldValues: [{ version: 3, sourceVisitId: 71, value: { content: "发送部署清单。" } }],
        },
        {
          status: "supplement",
          reason: "additional_due_date",
          newValue: { dueDate: "2026-12-08" },
          oldValues: [{ value: { dueDate: null } }],
        },
        {
          status: "conflict",
          reason: "different_due_dates",
          newValue: { dueDate: "2026-12-14" },
          oldValues: [{ value: { dueDate: "2026-12-11" } }],
        },
        {
          status: "supplement",
          reason: "no_old_value",
          targetKey: null,
          newValue: { content: "预约验收演示" },
          oldValues: [],
        },
      ],
    });
    expect(first.items[0]?.oldValues[0]?.value).not.toBe(archive[0]?.value);
    expect(compareProfileCandidates(scope, candidates, archive)).toEqual(first);
    expect(archive).toEqual(before);
  });

  it("ignores another customer's, visit's or summary's candidates and unconfirmed or foreign old values", () => {
    const current = candidate("commitment:us:0", "交付测试报告", "2026-12-14");
    const result = compareProfileCandidates(
      scope,
      [
        { ...current, existingItemId: 7 },
        { ...current, id: "other-customer", customerGroupId: 11 },
        { ...current, id: "other-visit", sourceVisitId: 80 },
        { ...current, id: "other-summary", sourceSummaryId: 55 },
      ],
      [
        { ...old(7, "另一客户的日期", "2026-12-12"), customerGroupId: 11 },
        { ...old(8, "交付测试报告", "2026-12-12"), confirmed: false },
      ],
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ reason: "no_old_value", oldValues: [] });
  });

  it("shows all exact matches without picking a target and leaves an uncertain wording change for review", () => {
    const original = old(1, "发送部署清单", "2026-12-10");
    const duplicate = old(2, "发送部署清单。", null);
    const result = compareProfileCandidates(
      scope,
      [
        candidate("commitment:us:0", "发送部署清单", "2026-12-10"),
        { ...candidate("commitment:us:1", "发新版部署清单给测试团队", null), existingItemId: 1 },
        { ...candidate("commitment:us:2", "发送部署清单", null), existingItemId: 6 },
      ],
      [original, duplicate, old(6, "交付部署文档", null)],
    );
    expect(result.items).toMatchObject([
      {
        status: "needs_review",
        reason: "multiple_old_values",
        targetKey: null,
        oldValues: [{ targetKey: "action_item:1" }, { targetKey: "action_item:2" }],
      },
      {
        status: "needs_review",
        reason: "different_content",
        targetKey: null,
        oldValues: [{ targetKey: "action_item:1" }],
      },
      {
        status: "needs_review",
        reason: "multiple_old_values",
        targetKey: null,
        oldValues: [{ targetKey: "action_item:1" }, { targetKey: "action_item:2" }, { targetKey: "action_item:6" }],
      },
    ]);
  });

  it.each([
    { content: " 发送部署清单。 ", existingItemId: null },
    { content: "发送新版清单", existingItemId: 8 },
  ])("leaves an unverified related old value for review for $content", ({ content, existingItemId }) => {
    const input = { ...candidate("commitment:us:0", content, null), existingItemId };
    const unverified = { ...old(8, "发送部署清单", null), confirmed: false };
    const result = compareProfileCandidates(scope, [input], [], [unverified]);

    expect(result.items[0]).toMatchObject({
      status: "needs_review",
      reason: "unverified_old_value",
      targetKey: null,
      oldValues: [],
    });
  });

  it("keeps only proven old values when an unverified match makes the target uncertain", () => {
    const input = candidate("commitment:us:0", "发送部署清单", null);
    const verified = old(1, input.value.content, "2026-12-10");
    const unverified = { ...old(8, input.value.content, "2026-12-11"), confirmed: false };
    const result = compareProfileCandidates(scope, [input], [verified], [unverified]);

    expect(result.items[0]).toMatchObject({
      status: "needs_review",
      reason: "unverified_old_value",
      targetKey: null,
      oldValues: [{ targetKey: "action_item:1", targetId: 1, value: { dueDate: "2026-12-10" } }],
    });
    expect(result.items[0]?.oldValues).toHaveLength(1);
  });

  it("continues comparing an explicit proven target alongside an unverified content match", () => {
    const input = { ...candidate("commitment:us:0", "发送部署清单", "2026-12-14"), existingItemId: 1 };
    const verified = old(1, input.value.content, "2026-12-10");
    const unverified = { ...old(8, input.value.content, null), confirmed: false };
    const result = compareProfileCandidates(scope, [input], [verified], [unverified]);

    expect(result.items[0]).toMatchObject({
      status: "conflict",
      reason: "different_due_dates",
      targetKey: "action_item:1",
      oldValues: [{ targetId: 1 }],
    });
  });

  it("allows a new commitment when unverified rows are unrelated or belong to another customer", () => {
    const input = candidate("commitment:us:0", "发送部署清单", null);
    const unverified = [
      { ...old(8, "预约验收演示", null), confirmed: false },
      { ...old(9, input.value.content, null), customerGroupId: 11, confirmed: false },
    ];
    const result = compareProfileCandidates(scope, [input], [], unverified);

    expect(result.items[0]).toMatchObject({ status: "supplement", reason: "no_old_value", oldValues: [] });
    expect(compareProfileCandidates(scope, [input], null, unverified).items[0]?.reason).toBe("archive_unavailable");
  });

  it("recognizes a change to the commitment owner only with a related old record", () => {
    const row = candidate("commitment:customer:0", "发送部署清单", null);
    const input = {
      ...row,
      value: { ...row.value, owner: "customer" as const },
      existingItemId: 1,
    };
    const archive = [old(1, row.value.content, null)];
    expect(compareProfileCandidates(scope, [input], archive).items[0])
      .toMatchObject({ status: "conflict", reason: "different_owners", targetKey: "action_item:1" });
    expect(compareProfileCandidates(scope, [{ ...input, existingItemId: null }], archive).items[0])
      .toMatchObject({
        status: "needs_review",
        reason: "owner_match_uncertain",
        targetKey: null,
        oldValues: [{ targetKey: "action_item:1" }],
      });
  });

  it("keeps the confirmed date when the candidate omits it and leaves invalid dates for review", () => {
    const archive = [old(1, "发送部署清单", "2026-12-10")];
    const rows = [
      candidate("commitment:us:0", "发送部署清单", null),
      candidate("commitment:us:1", "发送部署清单", "2026-02-30"),
    ];
    expect(compareProfileCandidates(scope, rows, archive).items).toMatchObject([
      { status: "duplicate", oldValues: [{ value: { dueDate: "2026-12-10" } }] },
      { status: "needs_review", reason: "unclear_due_date" },
    ]);
  });

  it("does not infer a duplicate from matching invalid dates or an addition from empty wording", () => {
    const result = compareProfileCandidates(scope, [
      candidate("commitment:us:0", "发送部署清单", "2026-02-30"),
      candidate("commitment:us:1", "   ", null),
    ], [old(1, "发送部署清单", "2026-02-30")]);
    expect(result.items.map(({ status, reason }) => [status, reason])).toEqual([
      ["needs_review", "unclear_due_date"],
      ["needs_review", "empty_content"],
    ]);
  });

  it("distinguishes missing archive access from a confirmed absence of an old value", () => {
    const row = candidate("commitment:us:0", "发送部署清单", null);
    const result = compareProfileCandidates(scope, [
      row,
      { ...row, id: "need:0", value: { category: "need", content: "单点登录" } },
      { ...row, id: "risk:0", value: { category: "risk", content: "数据权限待核对" } },
      { ...row, id: "attitude:0", value: { category: "attitude", person: "演示甲", content: "支持试点" } },
    ], []);
    expect(result.items.map(({ reason }) => reason)).toEqual([
      "no_old_value", "category_unmapped", "category_unmapped", "category_unmapped",
    ]);
    expect(compareProfileCandidates(scope, [row], null).items[0]?.reason).toBe("archive_unavailable");
  });

  it.each(["2026-02-30", "2026-12-10 ", " 2026-12-10", "", "   "])("keeps raw invalid date %j for review even without an old value", dueDate => {
    const input = candidate("commitment:us:0", "发送部署清单", dueDate);
    for (const archive of [[], [old(1, input.value.content, "2026-12-10")]]) {
      const before = structuredClone({ input, archive });
      const result = compareProfileCandidates(scope, [input], archive);
      expect(result.items[0]).toMatchObject({
        status: "needs_review", reason: "unclear_due_date", targetKey: null,
        newValue: { dueDate }, oldValues: archive.map(item => ({ targetId: item.id })),
      });
      expect({ input, archive }).toEqual(before);
    }
  });

  it.each(["2026-02-30", "2026-12-10 ", ""])("does not hide an invalid confirmed date %j", dueDate => {
    const input = candidate("commitment:us:0", "发送部署清单", null);
    expect(compareProfileCandidates(scope, [input], [old(1, input.value.content, dueDate)]).items[0])
      .toMatchObject({ status: "needs_review", reason: "unclear_due_date", targetKey: null, oldValues: [{ value: { dueDate } }] });
  });

  it.each([null, 8])("retains a related confirmed record with an unknown owner and hint %s", existingItemId => {
    const input = { ...candidate("commitment:us:0", "发送部署清单", null), existingItemId };
    const unknown = { ...old(8, input.value.content, null), value: { ...input.value, owner: "legacy-team" } };
    const before = structuredClone(unknown);
    expect(compareProfileCandidates(scope, [input], [unknown]).items[0]).toMatchObject({
      status: "needs_review", reason: "unclear_owner", targetKey: null,
      oldValues: [{ targetId: 8, value: { owner: "legacy-team", content: input.value.content } }],
    });
    expect(unknown).toEqual(before);
    expect(compareProfileCandidates(scope, [input], [old(1, input.value.content, null), unknown]).items[0])
      .toMatchObject({ status: "needs_review", reason: "multiple_old_values", targetKey: null, oldValues: [{ targetId: 1 }, { targetId: 8 }] });
    const independent = { ...input, existingItemId: null, value: { ...input.value, content: "独立新承诺" } };
    expect(compareProfileCandidates(scope, [independent], [unknown]).items[0])
      .toMatchObject({ status: "supplement", reason: "no_old_value", oldValues: [] });
  });
});
