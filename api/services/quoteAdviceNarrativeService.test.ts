import { beforeEach, describe, expect, it, vi } from "vitest";

const chatText = vi.hoisted(() => vi.fn());
vi.mock("../lib/llm", () => ({
  chatText,
  LlmError: class LlmError extends Error {
    kind: string; resourceCode?: string;
    constructor(message: string, kind: string, resourceCode?: string) { super(message); this.kind = kind; this.resourceCode = resourceCode; }
  },
}));

import { adviceNarrative, AdviceNarrativeInputSchema } from "./quoteAdviceNarrativeService";

const base = {
  revenueCents: 5_600_000, costCents: 1_580_000, surchargeCents: 44_800, rebateCents: 0, marginPct: 70.99,
  software: { revenueCents: 5_600_000, costCents: 1_580_000, floorPct: 35 },
  hardware: null, floorCents: 2_461_060, roomCents: 3_138_940,
};

beforeEach(() => { chatText.mockReset(); });

describe("adviceNarrative", () => {
  it("真实模型返回句子时标注 ai，并只用模型句子", async () => {
    chatText.mockResolvedValue("毛利率 71%，红线之上，这个价能报。\n议价空间 31.4 万，让到 24.6 万就要审批。");
    const result = await adviceNarrative(base as never);
    expect(result.source).toBe("ai");
    expect(result.sentences).toHaveLength(2);
    expect(result.sentences[0]).toContain("71%");
  });

  it("模型超时/失败/未配置时降级为规则模板，句子取自真实数字", async () => {
    chatText.mockRejectedValue(new Error("AI服务尚未配置"));
    const result = await adviceNarrative({ ...base, revenueCents: base.revenueCents + 100 } as never);
    expect(result.source).toBe("rule");
    expect(result.sentences.join(" ")).toContain("35.0%");
    expect(result.sentences.join(" ")).toContain("万");
  });

  it("同一数字包在缓存期内不重复调用模型", async () => {
    chatText.mockResolvedValue("结论先行。下一步核对差旅费用。");
    const first = await adviceNarrative({ ...base, revenueCents: base.revenueCents + 200 } as never);
    const second = await adviceNarrative({ ...base, revenueCents: base.revenueCents + 200 } as never);
    expect(chatText).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  it("低于底价时规则模板给出缺口方向，不编造达标结论", async () => {
    chatText.mockRejectedValue(new Error("timeout"));
    const result = await adviceNarrative({ ...base, roomCents: -120_000 } as never);
    expect(result.source).toBe("rule");
    expect(result.sentences[0]).toContain("还差");
  });

  it("输入缺字段时 Zod 直接拒绝，不进入模型调用", async () => {
    expect(() => AdviceNarrativeInputSchema.parse({ revenueCents: 1 })).toThrow();
    await expect(adviceNarrative({ revenueCents: 1 } as never)).rejects.toThrow();
    expect(chatText).not.toHaveBeenCalled();
  });
});
