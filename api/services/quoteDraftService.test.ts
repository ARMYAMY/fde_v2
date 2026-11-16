import { describe, expect, it } from "vitest";
import { defaultPriceBookRules } from "@contracts/quote";
import { productProposalSchemaForCatalog, projectProposalSchemaForCatalog, QuoteDraftInputSchema } from "./quoteDraftService";

const requirement = "需要 30 个席位，订阅 12 个月";
const valid = { editionKey: "standard", seats: 30, storageGb: null, projects: null, termMonths: 12, addons: [], missingInfo: ["存储容量"], evidence: [{ field: "seats", quote: "30 个席位" }] };

describe("AI quote draft validation", () => {
  const schema = productProposalSchemaForCatalog(defaultPriceBookRules(), requirement);
  it("accepts a bounded proposal with verbatim evidence", () => expect(schema.safeParse(valid).success).toBe(true));
  it("rejects invented catalog entries, terms, duplicate addons and evidence", () => {
    for (const patch of [
      { editionKey: "unknown" }, { termMonths: 18 },
      { addons: [{ key: "training", quantity: 1 }, { key: "training", quantity: 2 }] },
      { addons: [{ key: "unknown", quantity: 1 }] },
      { evidence: [{ field: "seats", quote: "300 个席位" }] },
      { seats: 0 },
    ]) expect(schema.safeParse({ ...valid, ...patch }).success).toBe(false);
  });
  it("validates project phases, labor roles and expenses", () => {
    const projectRequirement = "项目分调研和交付两个阶段，FDE 工程师 5 人天，架构师 3 人天，开发 10 人天，差旅 5 天";
    const project = {
      phases: [
        { name: "调研", description: null, lines: [
          { roleKey: "fde_engineer", days: 5, note: null },
          { roleKey: "solution_architect", days: 3, note: null },
        ] },
        { name: "交付", description: null, lines: [
          { roleKey: "developer", days: 10, note: null },
        ] },
      ],
      expenses: [{ key: "travel", quantity: 5 }],
      missingInfo: ["交付时间"],
      evidence: [{ field: "days", quote: "FDE 工程师 5 人天" }],
    };
    const projectSchema = projectProposalSchemaForCatalog(defaultPriceBookRules(), projectRequirement);
    expect(projectSchema.safeParse(project).success).toBe(true);
    for (const patch of [
      { phases: [{ name: "调研", description: null, lines: [{ roleKey: "unknown", days: 1, note: null }] }] },
      { expenses: [{ key: "unknown", quantity: 1 }] },
      { expenses: [{ key: "travel", quantity: 1 }, { key: "travel", quantity: 2 }] },
      { evidence: [{ field: "days", quote: "FDE 工程师 10 人天" }] },
      { phases: [{ name: "调研", description: null, lines: [{ roleKey: "fde_engineer", days: 0, note: null }] }] },
    ]) expect(projectSchema.safeParse({ ...project, ...patch }).success).toBe(false);
  });

  it("accepts optional grounded titles in both modes and rejects invalid titles", () => {
    const project = { phases: [{ name: "交付", lines: [{ roleKey: "fde_engineer", days: 1 }] }], expenses: [] };
    for (const [proposalSchema, base] of [
      [schema, valid],
      [projectProposalSchemaForCatalog(defaultPriceBookRules(), requirement), project],
    ] as const) {
      expect(proposalSchema.safeParse(base).success).toBe(true);
      expect(proposalSchema.safeParse({ ...base, title: null }).success).toBe(true);
      expect(proposalSchema.safeParse({ ...base, title: "  30 个席位  " }).data?.title).toBe("30 个席位");
      for (const title of ["", "  ", "虚构项目", "a".repeat(201), 42]) {
        expect(proposalSchema.safeParse({ ...base, title }).success).toBe(false);
      }
    }
  });

  it("rejects empty and oversized requirements", () => {
    expect(QuoteDraftInputSchema.safeParse({ requirement: "  " }).success).toBe(false);
    expect(QuoteDraftInputSchema.safeParse({ requirement: "a".repeat(8001) }).success).toBe(false);
  });
});
