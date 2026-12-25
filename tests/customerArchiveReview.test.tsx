// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adaptArchiveComparison } from "../domain/customer/archiveComparisonPreview";
import type { ArchiveDecision, ArchiveDecisions, ArchiveReviewGroup } from "../domain/customer/archivePreview";
import CustomerArchiveReview from "../src/components/customer/CustomerArchiveReview";

const groups: readonly ArchiveReviewGroup[] = [{
  id: "visit-actions",
  label: "行动项",
  candidates: [
    { id: "date", fieldKey: "date", label: "演示日期", kind: "single", before: "2026-12-15", incoming: "2026-12-22" },
    { id: "attendees", fieldKey: "attendees", label: "演示范围", kind: "list", before: ["仓储组"], incoming: ["仓储组", "合规组"] },
    { id: "materials", fieldKey: "materials", label: "演示资料", kind: "list", before: ["旧演示指引"], incoming: ["新演示手册"] },
  ],
}, {
  id: "next-visit",
  label: "拜访安排",
  candidates: [
    { id: "location", fieldKey: "location", label: "会面地点", kind: "single", before: "研发楼", incoming: "访客中心" },
  ],
}];

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function renderReview(reviewKey = "visit-1:summary-1") {
  await act(async () => root.render(<CustomerArchiveReview reviewKey={reviewKey} groups={groups} />));
}

async function clickButton(label: string, scope: ParentNode = host) {
  const button = [...scope.querySelectorAll("button")].find((element) => element.textContent?.trim() === label);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

function decisionControl(label: string) {
  const control = [...host.querySelectorAll("select")].find((element) => {
    const labelIds = element.getAttribute("aria-labelledby")?.split(/\s+/) ?? [];
    return labelIds.some((id) => document.getElementById(id)?.textContent?.trim() === label);
  });
  expect(control).toBeDefined();
  return control!;
}

async function choose(label: string, decision: ArchiveDecision | "") {
  const control = decisionControl(label);
  await act(async () => {
    control.value = decision;
    control.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function preview() {
  return host.querySelector('section[aria-label="累计档案预览"]:not([hidden])');
}

function statusText() {
  return host.querySelector('[role="status"]')?.textContent;
}

describe("客户档案变更预览", () => {
  it("按组覆盖后逐项暂缓，仅组内其余候选进入拟变更", async () => {
    await renderReview();
    const group = [...host.querySelectorAll("fieldset")].find((element) => element.querySelector("legend")?.textContent?.trim() === "行动项");
    expect(group).toBeDefined();
    await clickButton("追加（2 项）", group!);
    expect(decisionControl("演示日期").value).toBe("");
    expect(decisionControl("演示范围").value).toBe("append");
    expect(decisionControl("演示资料").value).toBe("append");
    await clickButton("全部覆盖", group!);
    await choose("演示资料", "defer");

    expect(decisionControl("演示日期").value).toBe("replace");
    expect(decisionControl("演示范围").value).toBe("replace");
    expect(decisionControl("演示资料").value).toBe("defer");
    expect(decisionControl("会面地点").value).toBe("");
    expect([...decisionControl("演示日期").options].map((option) => option.value)).toEqual(["", "replace", "defer"]);

    await clickButton("预览档案变更");
    const text = preview()?.textContent;
    expect(statusText()).toContain("2 项拟变更 · 1 项暂缓");
    expect(text).toContain("档案原值");
    expect(text).toContain("2026-12-15");
    expect(text).toContain("拟更新为");
    expect(text).toContain("2026-12-22");
    expect(text).toContain("暂缓项");
    expect(text).toContain("演示资料");
    expect(text).not.toContain("访客中心");
  });

  it("追加保留重复值，合并去重，并从同一档案原值重算", async () => {
    const original = structuredClone(groups);
    await renderReview();
    await choose("演示范围", "append");
    await clickButton("预览档案变更");
    expect(preview()?.textContent?.match(/仓储组/g)).toHaveLength(3);
    expect(preview()?.textContent).toContain("合规组");

    await choose("演示范围", "merge");
    expect(preview()?.textContent?.match(/仓储组/g)).toHaveLength(2);
    expect(preview()?.textContent).toContain("合规组");

    await clickButton("退出预览");
    expect(preview()).toBeNull();
    expect(decisionControl("演示范围").value).toBe("merge");
    expect(statusText()).toContain("1 项拟变更 · 0 项暂缓");
    await clickButton("预览档案变更");
    expect(preview()?.textContent?.match(/仓储组/g)).toHaveLength(2);
    expect(groups).toEqual(original);
  });

  it("列表合并按首次出现顺序去除新旧重复，追加和覆盖保留各自内容并可反悔", async () => {
    const duplicateGroups: readonly ArchiveReviewGroup[] = [{
      id: "scope", label: "演示范围", candidates: [{
        id: "attendees", fieldKey: "attendees", label: "参会部门", kind: "list",
        before: ["仓储组", "仓储组", "财务组"], incoming: ["仓储组", "合规组", "合规组"],
      }],
    }];
    const original = structuredClone(duplicateGroups);
    const values = () => [...preview()!.querySelectorAll("dd")]
      .map(element => [...element.querySelectorAll("li")].map(item => item.textContent));
    await act(async () => root.render(<CustomerArchiveReview reviewKey="duplicate-list" groups={duplicateGroups} />));
    await choose("参会部门", "append");
    await clickButton("预览档案变更");
    expect(values()).toEqual([
      ["仓储组", "仓储组", "财务组"],
      ["仓储组", "仓储组", "财务组", "仓储组", "合规组", "合规组"],
    ]);

    await choose("参会部门", "merge");
    expect(values()).toEqual([["仓储组", "仓储组", "财务组"], ["仓储组", "财务组", "合规组"]]);
    await choose("参会部门", "replace");
    expect(values()).toEqual([["仓储组", "仓储组", "财务组"], ["仓储组", "合规组", "合规组"]]);
    await choose("参会部门", "merge");
    expect(values()).toEqual([["仓储组", "仓储组", "财务组"], ["仓储组", "财务组", "合规组"]]);
    await choose("参会部门", "");
    expect(statusText()).toContain("0 项拟变更 · 0 项暂缓");
    expect(preview()?.textContent).toContain("暂无拟变更");
    expect(values()).toEqual([]);
    await choose("参会部门", "append");
    expect(values()).toEqual([
      ["仓储组", "仓储组", "财务组"],
      ["仓储组", "仓储组", "财务组", "仓储组", "合规组", "合规组"],
    ]);
    await clickButton("退出预览");
    expect(preview()).toBeNull();
    expect(decisionControl("参会部门").value).toBe("append");
    expect(duplicateGroups).toEqual(original);
  });

  it("承诺方和日期可按组预览覆盖并独立反悔，退出或换轮不改输入", async () => {
    const comparison = {
      customerGroupId: 4, visitId: 9, summaryId: 35,
      items: [{
        candidateId: "commitment:customer:0", candidateVersion: 3,
        groupKey: "commitment" as const, status: "conflict", reason: "different_owners",
        targetKey: "action-item:41",
        oldValues: [{
          targetKey: "action-item:41", targetId: 41, version: 2, sourceVisitId: 7,
          value: { category: "commitment", content: "安排试点评审", owner: "customer", dueDate: "2026-12-15" },
        }],
        newValue: { category: "commitment", content: "安排试点评审", owner: "us", dueDate: "2026-12-22" },
      }],
    };
    const original = structuredClone(comparison);
    const review = adaptArchiveComparison(comparison, "snapshot-1", { commitmentMode: true, previewOwnerChanges: true });
    const originalGroups = structuredClone(review.groups);
    const ownerLabel = "安排试点评审 · 承诺方";
    const dateLabel = "安排试点评审 · 到期日";
    const card = (label: string) => [...preview()!.querySelectorAll("h5")]
      .find(element => element.textContent === label)?.closest("li");
    await act(async () => root.render(<CustomerArchiveReview reviewKey={review.reviewKey} groups={review.groups} />));
    expect([...decisionControl(ownerLabel).options].map(option => option.value)).toEqual(["", "replace", "defer"]);
    expect([...decisionControl(dateLabel).options].map(option => option.value)).toEqual(["", "replace", "defer"]);

    await clickButton("全部覆盖");
    expect(decisionControl(ownerLabel).value).toBe("replace");
    expect(decisionControl(dateLabel).value).toBe("replace");
    await clickButton("预览档案变更");
    expect(statusText()).toContain("2 项拟变更 · 0 项暂缓");
    expect([...card(ownerLabel)!.querySelectorAll("dd")].map(element => element.textContent)).toEqual(["客户方", "我方"]);
    expect([...card(dateLabel)!.querySelectorAll("dd")].map(element => element.textContent)).toEqual(["2026-12-15", "2026-12-22"]);
    for (const label of [ownerLabel, dateLabel]) {
      expect(card(label)?.textContent).toContain("仅供预览，当前不支持保存此变更。");
    }

    await choose(dateLabel, "defer");
    expect(decisionControl(ownerLabel).value).toBe("replace");
    expect(decisionControl(dateLabel).value).toBe("defer");
    expect(statusText()).toContain("1 项拟变更 · 1 项暂缓");
    expect(card(ownerLabel)).toBeDefined();
    expect(card(dateLabel)).toBeUndefined();
    expect(preview()?.textContent).toContain("暂缓项");
    await choose(dateLabel, "");
    expect(decisionControl(ownerLabel).value).toBe("replace");
    expect(decisionControl(dateLabel).value).toBe("");
    expect(statusText()).toContain("1 项拟变更 · 0 项暂缓");

    await choose(dateLabel, "replace");
    await choose(ownerLabel, "defer");
    expect(decisionControl(dateLabel).value).toBe("replace");
    expect(statusText()).toContain("1 项拟变更 · 1 项暂缓");
    expect(card(ownerLabel)).toBeUndefined();
    expect(card(dateLabel)).toBeDefined();
    await choose(ownerLabel, "");
    expect(decisionControl(ownerLabel).value).toBe("");
    expect(decisionControl(dateLabel).value).toBe("replace");
    expect(statusText()).toContain("1 项拟变更 · 0 项暂缓");
    expect(comparison).toEqual(original);
    expect(review.groups).toEqual(originalGroups);

    await clickButton("退出预览");
    expect(preview()).toBeNull();
    expect(decisionControl(dateLabel).value).toBe("replace");
    await choose(ownerLabel, "replace");
    await clickButton("预览档案变更");
    expect([...card(ownerLabel)!.querySelectorAll("dd")].map(element => element.textContent)).toEqual(["客户方", "我方"]);
    expect([...card(dateLabel)!.querySelectorAll("dd")].map(element => element.textContent)).toEqual(["2026-12-15", "2026-12-22"]);
    expect(comparison).toEqual(original);
    expect(review.groups).toEqual(originalGroups);

    const refreshed = adaptArchiveComparison(comparison, "snapshot-2", { commitmentMode: true, previewOwnerChanges: true });
    await act(async () => root.render(<CustomerArchiveReview reviewKey={refreshed.reviewKey} groups={refreshed.groups} />));
    expect(preview()).toBeNull();
    expect(decisionControl(ownerLabel).value).toBe("");
    expect(decisionControl(dateLabel).value).toBe("");
    expect(statusText()).toContain("0 项拟变更 · 0 项暂缓");
    await clickButton("预览档案变更");
    expect(preview()?.textContent).toContain("暂无拟变更");
    expect(preview()?.textContent).not.toContain("仅供预览，当前不支持保存此变更。");
    expect(comparison).toEqual(original);
  });

  it("切换核对轮次时清空上轮的选择和预览", async () => {
    await renderReview();
    await choose("演示范围", "append");
    await choose("会面地点", "defer");
    await clickButton("预览档案变更");
    expect(statusText()).toContain("1 项拟变更 · 1 项暂缓");

    await renderReview("visit-1:summary-2");
    expect(preview()).toBeNull();
    expect(decisionControl("演示范围").value).toBe("");
    expect(decisionControl("会面地点").value).toBe("");
    expect(statusText()).toContain("0 项拟变更 · 0 项暂缓");
    await clickButton("预览档案变更");
    expect(preview()?.textContent).toContain("暂无拟变更");
  });

  it("证据补充单独显示新增来源和分配建议，组选择后可逐项暂缓", async () => {
    const value = "安排试点评审\n承诺方：客户方\n到期日：2026-12-15";
    const evidenceGroups: readonly ArchiveReviewGroup[] = [{
      id: "commitment", label: "承诺", candidates: [{
        id: "first", fieldKey: "action-item:41:evidence:first", label: "评审承诺 · 补充证据",
        kind: "evidence", before: value, incoming: value,
        evidence: { source: "拜访8 · 材料版本2 · 新增评审依据", proposal: "建议技术负责人跟进" },
      }, {
        id: "second", fieldKey: "action-item:42:evidence:second", label: "材料承诺 · 补充证据",
        kind: "evidence", before: "提供演示材料", incoming: "提供演示材料",
        evidence: { source: "拜访8 · 材料版本2 · 新增材料依据" },
      }],
    }];
    const original = structuredClone(evidenceGroups);
    await act(async () => root.render(<CustomerArchiveReview reviewKey="evidence-round" groups={evidenceGroups} />));
    expect([...decisionControl("评审承诺 · 补充证据").options].map(option => option.value)).toEqual(["", "attach_evidence", "defer"]);
    await clickButton("全部补充证据");
    await choose("材料承诺 · 补充证据", "defer");
    await clickButton("预览档案变更");

    expect(statusText()).toContain("0 项拟变更 · 1 项证据补充 · 1 项暂缓");
    const text = preview()?.textContent;
    expect(text).toContain("正式承诺");
    expect(text).toContain("预览后承诺");
    expect(text?.match(/2026-12-15/g)).toHaveLength(2);
    expect(text).toContain("新增来源");
    expect(text).toContain("新增评审依据");
    expect(text).toContain("拟补充分配建议");
    expect(text).toContain("建议技术负责人跟进");
    expect(text).toContain("暂缓项");
    expect(text).not.toContain("新增材料依据");
    expect(evidenceGroups).toEqual(original);
  });

  it("决定变更回调传递最终Map，退出保留选择且新轮次及空轮次通知清空", async () => {
    const notifications: ArchiveDecisions[] = [];
    const onDecisionsChange = (decisions: ArchiveDecisions) => { notifications.push(decisions); };
    const render = async (reviewKey: string, reviewGroups = groups) => {
      await act(async () => root.render(<CustomerArchiveReview reviewKey={reviewKey} groups={reviewGroups} onDecisionsChange={onDecisionsChange} />));
    };
    await render("first");
    expect(notifications.at(-1)?.size).toBe(0);
    await choose("演示日期", "replace");
    expect(notifications.at(-1)?.get("date")).toBe("replace");
    await choose("演示日期", "defer");
    expect(notifications.at(-1)?.get("date")).toBe("defer");
    await choose("演示日期", "");
    expect(notifications.at(-1)?.has("date")).toBe(false);
    await choose("演示范围", "append");
    await clickButton("预览档案变更");
    const selected = notifications.at(-1);
    await clickButton("退出预览");
    expect(notifications.at(-1)).toBe(selected);
    expect(selected?.get("attendees")).toBe("append");

    await render("next-archive-snapshot");
    expect(notifications.at(-1)?.size).toBe(0);
    expect(decisionControl("演示范围").value).toBe("");
    await choose("演示范围", "append");
    await render("empty-round", []);
    expect(host.textContent).toBe("");
    expect(notifications.at(-1)?.size).toBe(0);
  });

  it("同轮编辑使操作不适用或候选消失时移除旧决定，并保留其余有效选择", async () => {
    const notifications: ArchiveDecisions[] = [];
    const render = async (reviewGroups: readonly ArchiveReviewGroup[]) => {
      await act(async () => root.render(<CustomerArchiveReview reviewKey="same-round" groups={reviewGroups}
        onDecisionsChange={decisions => { notifications.push(decisions); }} />));
    };
    await render(groups);
    await choose("演示日期", "replace");
    await choose("演示范围", "append");
    await clickButton("预览档案变更");
    const unresolved: readonly ArchiveReviewGroup[] = [{
      ...groups[0], candidates: [{
        id: "date", fieldKey: "date", label: "演示日期", kind: "unresolved", before: null, incoming: "下周三",
      }, ...groups[0].candidates.slice(1)],
    }, groups[1]];
    const beforeUpdate = notifications.length;
    await render(unresolved);
    expect(notifications).toHaveLength(beforeUpdate + 1);
    expect(notifications.at(-1)?.has("date")).toBe(false);
    expect(notifications.at(-1)?.get("attendees")).toBe("append");
    expect(decisionControl("演示日期").value).toBe("");
    expect(statusText()).toContain("1 项拟变更 · 0 项暂缓");
    expect(preview()).not.toBeNull();

    await render(groups);
    expect(decisionControl("演示日期").value).toBe("");
    expect(notifications.at(-1)?.has("date")).toBe(false);
    const unchangedCount = notifications.length;
    await render(structuredClone(groups));
    expect(notifications).toHaveLength(unchangedCount);

    await choose("演示日期", "defer");
    const removed = [{ ...groups[0], candidates: groups[0].candidates.slice(1) }, groups[1]];
    await render(removed);
    expect(notifications.at(-1)?.has("date")).toBe(false);
    expect(notifications.at(-1)?.get("attendees")).toBe("append");
    const afterRemoval = notifications.length;
    await render(groups);
    expect(decisionControl("演示日期").value).toBe("");
    expect(notifications.at(-1)?.has("date")).toBe(false);
    expect(notifications.at(-1)?.get("attendees")).toBe("append");
    expect(notifications).toHaveLength(afterRemoval);
    expect(preview()).not.toBeNull();
    await render([]);
    expect(notifications.at(-1)?.size).toBe(0);
    expect(host.textContent).toBe("");
  });
});
