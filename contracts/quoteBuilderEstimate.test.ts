import { describe, expect, it } from "vitest";
import { BuilderItemSchema, type BuilderItem } from "./builder";
import {
  BUILDER_ESTIMATE_MAX_REQUIREMENT_LENGTH,
  BuilderEstimateInputSchema,
  BuilderEstimateResultSchema,
} from "./quoteBuilderEstimate";

const item = (patch: Partial<BuilderItem> = {}) => BuilderItemSchema.parse({
  id: "estimate-fixture", kind: "custom", name: "开发知识库检索", note: "交付可验收的检索 API", roleId: "developer", days: 5, ...patch,
});
const result = () => ({
  estimateId: "estimate-fixture-run-1",
  memoryReferences: [],
  calibration: {
    status: "not_calibrated", reason: "样本不足，未应用校准", profileKey: null, version: null,
    sampleCount: 0, independentQuotes: 0, boost: 1, uncalibratedDays: 5, adjustedDays: 5, adjustments: [],
  },
  priceBookId: 41, priceBookVersion: 3, priceBookHash: "a".repeat(64),
  title: "知识库项目", summary: "按功能拆分后的初步工作量估算",
  items: [item()], assumptions: ["工作量为初步估算，待复核"], questions: [],
  evidence: [{ itemId: "estimate-fixture", quote: "构建知识库检索" }],
});

describe("builder estimate input contract", () => {
  it("requires a positive integer price book and trims the bounded requirement", () => {
    expect(BuilderEstimateInputSchema.parse({ requirement: " \n构建知识库检索\t ", priceBookId: 41 })).toEqual({ requirement: "构建知识库检索", priceBookId: 41 });
    expect(BuilderEstimateInputSchema.safeParse({ requirement: "功".repeat(BUILDER_ESTIMATE_MAX_REQUIREMENT_LENGTH), priceBookId: 1 }).success).toBe(true);
    for (const input of [
      {}, { requirement: "需求" }, { requirement: "需求", priceBookId: null },
      ...[0, -1, 1.5, "41", Number.NaN, Number.POSITIVE_INFINITY].map(priceBookId => ({ requirement: "需求", priceBookId })),
      ...["", " \n\t ", "功".repeat(BUILDER_ESTIMATE_MAX_REQUIREMENT_LENGTH + 1), 42].map(requirement => ({ requirement, priceBookId: 41 })),
      { requirement: "需求", priceBookId: 41, dailyRate: 1 },
    ]) expect(BuilderEstimateInputSchema.safeParse(input).success).toBe(false);
  });
});

describe("builder estimate result contract", () => {
  it("accepts all four Builder kinds with their separate effort semantics", () => {
    const items = [
      item(), item({ id: "training-1", kind: "training", days: 2 }),
      item({ id: "outsourcing-1", kind: "outsourcing", days: 0, headcount: 2, months: 0.5 }),
      item({ id: "hardware-1", kind: "hardware", roleId: "", taxCategory: "hardware_13", days: 0, extraCost: 50_000 }),
    ];
    expect(BuilderEstimateResultSchema.safeParse({
      ...result(), items, calibration: { ...result().calibration, uncalibratedDays: 7, adjustedDays: 7 }, evidence: items.map(entry => ({ itemId: entry.id, quote: "构建知识库检索" })),
    }).success).toBe(true);
  });

  it("rejects malformed envelopes, unknown financial fields and missing metadata", () => {
    for (const patch of [
      { priceBookId: 0 }, { priceBookVersion: 0 }, { priceBookHash: "" }, { title: " " },
      { summary: "" }, { items: [] }, { assumptions: [] }, { totalPrice: 1 },
      { items: [{ ...item(), pricePerDay: 1 }] }, { items: [{ ...item(), costPerDay: 1 }] },
    ]) expect(BuilderEstimateResultSchema.safeParse({ ...result(), ...patch }).success).toBe(false);
    for (const key of Object.keys(result())) {
      const missing: Record<string, unknown> = { ...result() };
      delete missing[key];
      expect(BuilderEstimateResultSchema.safeParse(missing).success).toBe(false);
    }
  });

  it("rejects unsafe or repeated ids and dangling or absent evidence", () => {
    for (const patch of [
      { items: [{ ...item(), id: "../danger" }] },
      { items: [{ ...item(), id: "<script>" }] },
      { items: [item(), item()] },
      { evidence: [{ itemId: "another-item", quote: "需求" }] },
      { evidence: [] }, { evidence: [{ itemId: "estimate-fixture", quote: " " }] },
    ]) expect(BuilderEstimateResultSchema.safeParse({ ...result(), ...patch }).success).toBe(false);
  });

  it("enforces server-controlled factor, tax, discount and effort fields", () => {
    for (const patch of [
      { factor: 1.5 }, { discountPct: 90 }, { taxCategory: "hardware_13" }, { extraCost: 100 },
      { roleId: "" }, { days: 0 }, { headcount: 1 }, { months: 1 },
      { kind: "outsourcing", days: 2, headcount: 1, months: 1 },
      { kind: "outsourcing", days: 0, headcount: 0, months: 1 },
      { kind: "hardware", days: 0, taxCategory: "hardware_13", roleId: "developer" },
      { kind: "hardware", days: 1, taxCategory: "hardware_13", roleId: "" },
    ]) expect(BuilderEstimateResultSchema.safeParse({ ...result(), items: [{ ...item(), ...patch }] }).success).toBe(false);
  });

  it("requires attributable memory references and conserves the explained calibration", () => {
    const calibrated = {
      ...result(), items: [item({ days: 7.5 })],
      memoryReferences: [{ id: 2, quoteId: 9, revisionNo: 0, kind: "feedback", quoteNo: "Q-9", customerName: "历史客户", content: "注意权限联调" }],
      calibration: { status: "applied", reason: "已确认三个独立项目", profileKey: "builder-ai-v2:custom", version: "calibration-v2",
        sampleCount: 3, independentQuotes: 3, boost: 1.5, uncalibratedDays: 5, adjustedDays: 7.5,
        adjustments: [{ itemId: "estimate-fixture", beforeDays: 5, afterDays: 7.5 }] },
    };
    expect(BuilderEstimateResultSchema.safeParse(calibrated).success).toBe(true);
    for (const patch of [
      { independentQuotes: 2 }, { version: null }, { profileKey: "another-estimator" },
      { adjustedDays: 8 }, { uncalibratedDays: 7.5 }, { boost: 1.2 },
      { adjustments: [] }, { adjustments: [{ itemId: "hardware", beforeDays: 5, afterDays: 7.5 }] },
    ]) expect(BuilderEstimateResultSchema.safeParse({ ...calibrated, calibration: { ...calibrated.calibration, ...patch } }).success).toBe(false);
    expect(BuilderEstimateResultSchema.safeParse({ ...result(), calibration: { ...result().calibration, boost: 1.5 } }).success).toBe(false);
    expect(BuilderEstimateResultSchema.safeParse({ ...calibrated, memoryReferences: [{ ...calibrated.memoryReferences[0], quoteId: 0 }] }).success).toBe(false);
  });
});
