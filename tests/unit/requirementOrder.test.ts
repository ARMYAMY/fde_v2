import { describe, it, expect } from "vitest";
import {
  orderRequirementCards,
  requirementOrder,
} from "../../domain/project/requirementOrder";

describe("requirement card order", () => {
  it("sorts the eight issue examples and repositions a saved stage", () => {
    const stages = [
      "程序开发",
      "产品定位",
      "软件测试",
      "需求分析",
      "程序开发",
      "原型设计",
      "持续迭代",
      "部署上线",
    ];
    const rows = stages.map((stage, i) => ({
      id: i + 1,
      code: "REQ-00" + (i + 1),
      stage,
    }));
    const ids = () => orderRequirementCards(rows, "stage").map(r => r.id);
    expect(ids()).toEqual([2, 4, 6, 1, 5, 3, 8, 7]);
    rows[4] = { ...rows[4], stage: "产品定位" };
    expect(ids()).toEqual([2, 5, 4, 6, 1, 3, 8, 7]);
    expect(rows.map(r => r.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
  it("orders by numeric code even when IDs disagree, putting missing and unknown stages last", () => {
    const rows = [
      { id: 1, code: "REQ-1000", stage: "程序开发" },
      { id: 2, code: "REQ-010", stage: null },
      { id: 3, code: "REQ-099", stage: "程序开发" },
      { id: 4, code: "REQ-2", stage: "程序开发" },
      { id: 5, code: "REQ-004", stage: "历史阶段" },
      { id: 6, code: "REQ-003" },
      { id: 7, code: "REQ-001", stage: "" },
      { id: 8, code: "REQ-002", stage: "程序开发" },
    ];
    expect(orderRequirementCards(rows, "stage").map(r => r.id)).toEqual([
      4, 8, 3, 1, 7, 6, 5, 2,
    ]);
    expect(orderRequirementCards([], "stage")).toEqual([]);
    expect(orderRequirementCards([rows[1]], "stage")).toEqual([rows[1]]);
  });
  it("respects sample groups and leaves shared planning input and task arrays untouched", () => {
    const tasks = Object.freeze([3, 1, 2]);
    const rows = Object.freeze([
      { id: 1, stage: "软件测试", code: "REQ-009", tasks },
      { id: 2, stage: "产品定位", code: "REQ-003", tasks },
    ]);
    const local = new Map([
      [1, "需求分析"],
      [2, "原型设计"],
    ]);
    expect(orderRequirementCards(rows, "stage", local)).toEqual(rows);
    expect(orderRequirementCards(rows, "stage")).toEqual([rows[1], rows[0]]);
    expect(orderRequirementCards(rows, "desc")).toEqual([rows[1], rows[0]]);
    expect(orderRequirementCards(rows, "asc")).toEqual([rows[0], rows[1]]);
    expect(rows[0].tasks).toEqual([3, 1, 2]);
  });
  it("uses stage for implicit legacy desc while retaining explicit choices", () => {
    expect(requirementOrder({})).toBe("stage");
    expect(requirementOrder({ order: "obsolete" })).toBe("stage");
    expect(requirementOrder({ order: "desc" })).toBe("stage");
    expect(requirementOrder({ order: "asc" })).toBe("asc");
    for (const order of ["asc", "desc", "stage"])
      expect(requirementOrder({ order, orderExplicit: true })).toBe(order);
  });
});
