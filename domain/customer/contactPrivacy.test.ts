import { describe, expect, it } from "vitest";
import { createContactNameProjection, maskContactName } from "./contactPrivacy";

describe("contact name privacy", () => {
  it("keeps empty names and masks surname, compound surname and existing masked names", () => {
    expect(maskContactName("")).toBe("");
    expect(maskContactName("  ")).toBe("");
    expect(maskContactName("张")).toBe("张**");
    expect(maskContactName("陈明")).toBe("陈**");
    expect(maskContactName("欧阳明月（小欧）")).toBe("欧阳**");
    expect(maskContactName("刘**（丽霞）")).toBe("刘**");
    expect(maskContactName("张** (艳阳)")).toBe("张**");
    expect(maskContactName("Alex Smith (Alex)")).toBe("A**");
  });

  it("removes the whole old masked identity and its detached aliases without reconstructing it", () => {
    const projection = createContactNameProjection(["刘**（丽霞）", "张**（艳阳）"]);
    expect(projection.text("刘**（丽霞）与张**（艳阳）参加；丽霞负责规则，艳阳开发。"))
      .toBe("刘**与张**参加；刘**负责规则，张**开发。");
    expect(projection.text("刘** (丽霞)、张**(艳阳)"))
      .toBe("刘**、张**");
    expect(projection.text("刘**、张**"))
      .toBe("刘**、张**");
  });

  it("matches bracket styles, punctuation and multiple aliases", () => {
    const projection = createContactNameProjection(["张明（小张、张工，Alex）", "李新【李工;小李】"]);
    expect(projection.text("张明 (小张, 张工、Alex)和李新[李工；小李]；小张、张工、Alex、李工、小李。"))
      .toBe("张**和李**；张**、张**、张**、李**、李**。");
  });

  it("keeps aliases separated outside brackets when they are referenced independently", () => {
    const projection = createContactNameProjection(["陈明远/小陈", "李新、李工|小李"]);
    expect(projection.text("陈明远/小陈、李新，另请小陈、李工与小李参加。"))
      .toBe("陈**、李**，另请陈**、李**与李**参加。");
    expect(maskContactName("陈明远/小陈")).toBe("陈**");
  });

  it("replaces longer full names first and leaves unknown people and single-character aliases alone", () => {
    const projection = createContactNameProjection(["陈明", "陈明远（明、小陈）"]);
    expect(projection.text("陈明远、陈明、小陈、明、赵刚。"))
      .toBe("陈**、陈**、陈**、明、赵刚。");
    expect(createContactNameProjection([]).text("陈明"))
      .toBe("陈明");
  });

  it("does not assign a shared alias to either of two different surnames", () => {
    const projection = createContactNameProjection(["张明（同事）", "李新（同事）"]);
    expect(projection.text("张明（同事）、李新（同事）、同事。"))
      .toBe("张**、李**、匿名联系人。");
  });

  it.each([
    ["李明（Li Ming、LiMing）"],
    ["李明（LiMing、Li Ming）"],
    ["李明（Li Ming）", "李明（LiMing）"],
    ["李明（LiMing）", "李明（Li Ming）"],
  ])("keeps every registered spelling of whitespace-equivalent aliases: %j", (...names) => {
    const projection = createContactNameProjection(names);
    const source = { summary: "Li Ming与LiMing确认范围", painPoint: "Li   Ming负责核对" };
    const expected = { summary: "李**与李**确认范围", painPoint: "李**负责核对" };
    expect(projection.project(source)).toEqual(expected);
    expect(projection.projectContent(source)).toEqual(expected);
    expect(projection.text(names.join("、"))).toBe(names.map(() => "李**").join("、"));
    expect(source).toEqual({ summary: "Li Ming与LiMing确认范围", painPoint: "Li   Ming负责核对" });
  });

  it.each([
    ["李明（Li Ming）", "张华（LiMing）"],
    ["张华（LiMing）", "李明（Li Ming）"],
  ])("keeps whitespace-equivalent alias collisions anonymous in either order: %j", (...names) => {
    const text = "Li Ming、LiMing、Li   Ming；李明（Li Ming）、张华（LiMing）";
    const expected = "匿名联系人、匿名联系人、匿名联系人；李**、张**";
    expect(createContactNameProjection(names).text(text)).toBe(expected);
    expect(createContactNameProjection([...names, "王强（Li Ming）", "李明（LiMing）"]).text(text)).toBe(expected);
  });

  it("handles nested aliases and regular-expression characters as literal name text", () => {
    const projection = createContactNameProjection(["张明（Alex（小张））", "A+B (A.B)"]);
    expect(projection.text("张明（Alex（小张））、Alex、小张、A+B (A.B)、A.B、AxB。"))
      .toBe("张**、张**、张**、A**、A**、AxB。");
  });

  it("copies nested JSON and dates while retaining object keys, values and stable protocol identifiers", () => {
    const projection = createContactNameProjection(["陈明（陈工）"]);
    const date = new Date("2026-12-24T01:00:00Z");
    const source = {
      id: "陈明", customerId: 12, sourceIds: ["陈明"], sourceKey: "陈工", operationId: "陈明",
      slug: "陈明", href: "/source/陈明", url: "https://example.test/陈明", reviewToken: "陈工",
      hash: "陈明", contentHash: "陈工", fingerprint: "陈明", analysisVersion: "陈工",
      createdAt: date, missing: null, active: false, count: 3,
      陈明: { speaker: "陈明（陈工）", concerns: ["请陈明确认", { quote: "陈工说可以" }] },
    };
    const result = projection.project(source);
    expect(result).toEqual({ ...source, 陈明: { speaker: "陈**", concerns: ["请陈**确认", { quote: "陈**说可以" }] } });
    expect(result).not.toBe(source);
    expect(result.陈明).not.toBe(source.陈明);
    expect(result.陈明.concerns).not.toBe(source.陈明.concerns);
    expect(result.createdAt).toBeInstanceOf(Date);
    expect(result.createdAt.getTime()).toBe(date.getTime());
    expect(result.createdAt).toBe(date);
    expect(source.陈明.speaker).toBe("陈明（陈工）");
    expect(source.陈明.concerns[0]).toBe("请陈明确认");
    expect(source.createdAt).toBe(date);
    expect(projection.project(12)).toBe(12);
    expect(projection.project(null)).toBeNull();
  });

  it("redacts untrusted content even when its field names resemble protocol identifiers", () => {
    const projection = createContactNameProjection(["陈明（陈工）"]);
    const source = { id: "陈明", data: { id: "陈明", sourceIds: ["陈工"], token: "请陈明确认" }, count: 12 };
    expect(projection.projectContent(source)).toEqual({
      id: "陈**", data: { id: "陈**", sourceIds: ["陈**"], token: "请陈**确认" }, count: 12,
    });
    expect(projection.project(source).id).toBe("陈明");
    expect(source.data.id).toBe("陈明");
    expect(source.data.sourceIds).toEqual(["陈工"]);
  });

  it("preserves customer identity used by routes while masking contact prose", () => {
    const projection = createContactNameProjection(["陈明"]);
    const customer = { id: 1, name: "陈明工作室", industry: "设计", summary: "陈明负责核对" };
    expect(projection.project(customer)).toEqual({ ...customer, summary: "陈**负责核对" });
    expect(projection.project({ customerName: customer.name, customerGroupName: customer.name, content: customer.summary }))
      .toEqual({ customerName: customer.name, customerGroupName: customer.name, content: "陈**负责核对" });
    expect(projection.projectContent(customer).name).toBe("陈**工作室");
  });
});
