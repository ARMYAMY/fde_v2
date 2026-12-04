import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SaveTechStackSchema, TechStackRowsSchema } from "./projectTechStack";

const row = (item = "") => ({ id: randomUUID(), item, selection: "", version: "", purpose: "" });

describe("技术栈整表校验", () => {
  it("counts Unicode code points before trimming, with the same limit on all four fields", () => {
    for (const key of ["item", "selection", "version", "purpose"] as const) {
      const exact = { ...row("数据库"), [key]: "🧱".repeat(200) };
      expect(TechStackRowsSchema.parse([exact])).toEqual([exact]);
      const over = TechStackRowsSchema.safeParse([{ ...exact, [key]: exact[key] + " " }]);
      expect(over.success).toBe(false);
      if (!over.success) expect(over.error.issues[0]?.path).toEqual([0, key]);
    }
  });

  it("keeps order, trims fields, ignores empty placeholders and rejects a partially filled row", () => {
    const first = row(" 后端 "), second = row("前端"), blank = row("  ");
    expect(TechStackRowsSchema.parse([first, blank, second])).toEqual([{ ...first, item: "后端" }, second]);
    expect(TechStackRowsSchema.safeParse([{ ...blank, purpose: "接口" }]).success).toBe(false);
    const input = { projectId: 1, expectedVersion: 0, operationId: randomUUID(), rows: [blank] };
    expect(SaveTechStackSchema.parse(input).rows).toEqual([{ ...blank, item: "" }]);
  });

  it("rejects duplicated IDs and more than 100 effective rows", () => {
    const rows = Array.from({ length: 100 }, () => row("数据库"));
    expect(TechStackRowsSchema.parse([...rows, row()])).toEqual(rows);
    expect(TechStackRowsSchema.safeParse([...rows, row("缓存")]).success).toBe(false);
    expect(TechStackRowsSchema.safeParse([rows[0], rows[0]]).success).toBe(false);
  });
});
