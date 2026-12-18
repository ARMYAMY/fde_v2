import { describe, expect, it } from "vitest";
import { invalidReviewNumbers, replaceReviewField, reviewOptions, reviewSections, reviewSourcePath } from "../../src/components/knowledge-pack/reviewFields";

describe("knowledge pack edits preserve the complete source object", () => {
  it("copies only the edited path, preserving unknown fields, arrays and primitive types", () => {
    const source = { customer_profile: { name: "原名称", regions: ["甲", "乙"] }, extra: { count: 2, enabled: true, empty: null } };
    const edited = replaceReviewField(source, ["customer_profile", "regions", 1], "新区域");
    expect(edited.customer_profile.regions).toEqual(["甲", "新区域"]);
    expect(source.customer_profile.regions).toEqual(["甲", "乙"]);
    expect(edited.extra).toBe(source.extra);
    expect(replaceReviewField(edited, ["extra", "count"], 3.5).extra.count).toBe(3.5);
    expect(replaceReviewField(edited, ["extra", "enabled"], false).extra.enabled).toBe(false);
    expect(() => replaceReviewField(source, ["extra", "count"], "3")).toThrow();
    expect(() => replaceReviewField(source, ["extra", "count"], Infinity)).toThrow();
    expect(() => replaceReviewField(source, ["extra", "missing"], "x")).toThrow();
  });

  it("keeps literal prototype-named JSON fields as data and refuses inherited paths", () => {
    const source = JSON.parse('{"__proto__":{"name":"原值"},"constructor":"原构造字段"}');
    const edited = replaceReviewField(source, ["__proto__", "name"], "编辑值");
    expect(Object.getPrototypeOf(edited)).toBe(Object.prototype);
    expect(JSON.parse(JSON.stringify(edited)).__proto__.name).toBe("编辑值");
    expect(Object.hasOwn({}, "name")).toBe(false);
    expect(() => replaceReviewField({}, ["toString"], "覆盖")).toThrow();
  });

  it("retains every top-level key, enum values and read-only source evidence", () => {
    const data = { customer_summary: "摘要", faq: [], extra: 7, customer_profile: {}, risks: [] };
    expect(reviewSections(data).flatMap(section => section.keys).sort()).toEqual(Object.keys(data).sort());
    expect(reviewSections(data).at(-1)).toMatchObject({ id: "other", keys: ["extra"] });
    expect(reviewOptions(["risks", 0, "level"])).toEqual(["high", "medium", "low"]);
    expect(reviewOptions(["ai_opportunities", 0, "priority"])).toEqual(["P0", "P1", "P2", "P3"]);
    expect(reviewSourcePath(["stakeholders", 0, "evidence", "quote"])).toBe(true);
    expect(reviewSourcePath(["customer_profile", "name"])).toBe(false);
    expect(invalidReviewNumbers({ number: "" })).toBe(true);
    expect(invalidReviewNumbers({ number: "Infinity" })).toBe(true);
    expect(invalidReviewNumbers({ number: "0" })).toBe(false);
    expect(invalidReviewNumbers({ number: "2.5" })).toBe(false);
  });
});
