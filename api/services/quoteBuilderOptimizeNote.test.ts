import { beforeEach, describe, expect, it, vi } from "vitest";

const callOpenJiuwenAgent = vi.hoisted(() => vi.fn());
const auditOpenJiuwenFallback = vi.hoisted(() => vi.fn());
const auditOpenJiuwenValidatedResult = vi.hoisted(() => vi.fn());
const chatJson = vi.hoisted(() => vi.fn());

vi.mock("../integrations/openjiuwen", async importOriginal => {
  const actual = await importOriginal<typeof import("../integrations/openjiuwen")>();
  return { ...actual, callOpenJiuwenAgent, auditOpenJiuwenFallback, auditOpenJiuwenValidatedResult };
});
vi.mock("./openjiuwenRoutes", () => ({
  resolveContractQuoteInvocation: () => ({
    config: { shortCode: "TEST-OPTIMIZE" },
    target: { kind: "workflow", id: "wf-1", name: "双分支试点", shortCode: "TEST-OPTIMIZE" },
  }),
}));
vi.mock("../lib/llm", () => ({ chatJson }));

import { BuilderOptimizeInputSchema, optimizeQuoteWithAi } from "./quoteBuilderAiService";
import { env } from "../lib/env";

const input = BuilderOptimizeInputSchema.parse({
  items: [
    { id: "line-1", kind: "custom", name: "方案设计", note: "", roleId: "architect", days: 30, factor: 1, taxCategory: "service_6", headcount: 0, months: 0, extraCost: 0, discountPct: null, priceOverride: null },
    { id: "line-2", kind: "custom", name: "FDE 交付", note: "", roleId: "fde_engineer", days: 50, factor: 1, taxCategory: "service_6", headcount: 0, months: 0, extraCost: 0, discountPct: null, priceOverride: null },
  ],
  roles: [
    { id: "architect", name: "解决方案架构师", pricePerDay: 6500, costPerDay: 3000 },
    { id: "fde_engineer", name: "FDE 工程师", pricePerDay: 5000, costPerDay: 2500 },
  ],
  discountPct: 100,
  budgetTotal: 200_000,
});

beforeEach(() => {
  callOpenJiuwenAgent.mockReset();
  auditOpenJiuwenFallback.mockReset();
  auditOpenJiuwenValidatedResult.mockReset();
  chatJson.mockReset();
});

function withAgentChannel<T>(fn: () => Promise<T>) {
  const original = env.featureOpenjiuwenAgent;
  (env as { featureOpenjiuwenAgent: boolean }).featureOpenjiuwenAgent = true;
  return fn().finally(() => { (env as { featureOpenjiuwenAgent: boolean }).featureOpenjiuwenAgent = original; });
}

describe("保毛利建议不接受工作流错误包", () => {
  it("错误包按协议失败记审计，并回落默认模型，不把 JSON 当建议展示", async () => {
    callOpenJiuwenAgent.mockResolvedValue({ text: '{"error": "INVALID_WORKFLOW_OUTPUT"}', toolCalls: [], latencyMs: 3530, requestId: "req-envelope" });
    chatJson.mockResolvedValue({ note: "优先采用人员梯队下沉，守住红线后再考虑折扣。" });
    const result = await withAgentChannel(() => optimizeQuoteWithAi(input));
    expect(result.note).toBe("优先采用人员梯队下沉，守住红线后再考虑折扣。");
    expect(result.note).not.toContain("INVALID_WORKFLOW_OUTPUT");
    expect(auditOpenJiuwenFallback).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "protocol", message: expect.stringContaining("INVALID_WORKFLOW_OUTPUT") }),
      "optimize_note",
      expect.objectContaining({ requestId: "req-envelope" }),
    );
    expect(auditOpenJiuwenValidatedResult).not.toHaveBeenCalled();
    expect(chatJson).toHaveBeenCalledTimes(1);
  });

  it("合法纯文本建议仍优先采用，不触发直连模型", async () => {
    const advice = "三方案数字已核算：推荐人员梯队下沉，毛利率 45.4%，高于软件红线 35%；红线极限折扣空间更小，仅作备选。";
    callOpenJiuwenAgent.mockResolvedValue({ text: advice, toolCalls: [], latencyMs: 3500, requestId: "req-prose" });
    const result = await withAgentChannel(() => optimizeQuoteWithAi(input));
    expect(result.note).toBe(advice);
    expect(chatJson).not.toHaveBeenCalled();
    expect(auditOpenJiuwenValidatedResult).toHaveBeenCalledTimes(1);
    expect(auditOpenJiuwenFallback).not.toHaveBeenCalled();
  });
});
