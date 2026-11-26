import { beforeEach, describe, expect, it, vi } from "vitest";

const chatText = vi.hoisted(() => vi.fn());
const callOpenJiuwenAgent = vi.hoisted(() => vi.fn());
const resolveOpenJiuwenConfigFromEnv = vi.hoisted(() => vi.fn());
vi.mock("../lib/llm", () => ({
  chatText,
  LlmError: class LlmError extends Error {
    kind: string; resourceCode?: string;
    constructor(message: string, kind: string, resourceCode?: string) { super(message); this.kind = kind; this.resourceCode = resourceCode; }
  },
}));
vi.mock("../integrations/openjiuwen", () => ({
  callOpenJiuwenAgent,
  auditOpenJiuwenFallback: vi.fn(),
  auditOpenJiuwenValidatedResult: vi.fn(),
  OpenJiuwenError: class OpenJiuwenError extends Error {
    kind: string; status?: number;
    constructor(message: string, kind: string, status?: number) { super(message); this.kind = kind; this.status = status; }
  },
  resolveOpenJiuwenConfigFromEnv,
}));

vi.mock("./openjiuwenRoutes", () => ({
  resolveContractQuoteInvocation: () => {
    const config = resolveOpenJiuwenConfigFromEnv();
    return config ? { config, target: { kind: "agent" } } : null;
  },
}));

import { adviceNarrative } from "./quoteAdviceNarrativeService";
import { env } from "../lib/env";

const base = {
  revenueCents: 5_600_000, costCents: 1_580_000, surchargeCents: 44_800, rebateCents: 0, marginPct: 70.99,
  software: { revenueCents: 5_600_000, costCents: 1_580_000, floorPct: 35 },
  hardware: null, floorCents: 2_461_060, roomCents: 3_138_940,
};

beforeEach(() => {
  chatText.mockReset();
  callOpenJiuwenAgent.mockReset();
  resolveOpenJiuwenConfigFromEnv.mockReset();
});

function setAgentChannel(enabled: boolean, agentReply?: string, agentError?: Error) {
  const original = env.featureOpenjiuwenAgent;
  (env as { featureOpenjiuwenAgent: boolean }).featureOpenjiuwenAgent = enabled;
  resolveOpenJiuwenConfigFromEnv.mockReturnValue({ ok: true });
  if (agentError) callOpenJiuwenAgent.mockRejectedValue(agentError);
  else if (agentReply !== undefined) callOpenJiuwenAgent.mockResolvedValue({ text: agentReply, toolCalls: [], latencyMs: 800, requestId: "t" });
  return () => { (env as { featureOpenjiuwenAgent: boolean }).featureOpenjiuwenAgent = original; };
}

describe("adviceNarrative 中台 agent 通道（一期试点）", () => {
  it("waits for a fallback choice after an agent timeout", async () => {
    const timedOut = Object.assign(new Error("agent deadline"), {
      name: "OpenJiuwenError", timedOut: true, requestId: "advice-timeout",
    });
    const restore = setAgentChannel(true, undefined, timedOut);
    try {
      await expect(adviceNarrative({ ...base, revenueCents: base.revenueCents + 901 }))
        .rejects.toMatchObject({ code: "TIMEOUT", agentRequestId: "advice-timeout" });
      expect(chatText).not.toHaveBeenCalled();
    } finally { restore(); }
  });
  it("开关开启且中台返回句子时标注 ai-agent，并优先于商汤直连", async () => {
    const restore = setAgentChannel(true, "毛利率 71%，红线之上，这个价能报。\n议价空间 31.4 万，让到 24.6 万就要审批。");
    try {
      const result = await adviceNarrative({ ...base, revenueCents: base.revenueCents + 300 } as never);
      expect(result.source).toBe("ai-agent");
      expect(result.sentences).toHaveLength(2);
      expect(chatText).not.toHaveBeenCalled();
      expect(callOpenJiuwenAgent).toHaveBeenCalledTimes(1);
    } finally { restore(); }
  });

  it("中台失败时降级商汤直连（source=ai），不透出错误", async () => {
    const restore = setAgentChannel(true, undefined, new Error("network down"));
    chatText.mockResolvedValue("毛利率 71%，这个价能报。下一步核对差旅。");
    try {
      const result = await adviceNarrative({ ...base, revenueCents: base.revenueCents + 400 } as never);
      expect(result.source).toBe("ai");
      expect(callOpenJiuwenAgent).toHaveBeenCalledTimes(1);
      expect(chatText).toHaveBeenCalledTimes(1);
    } finally { restore(); }
  });

  it("开关关闭时直接走商汤直连，不调中台", async () => {
    const restore = setAgentChannel(false, "中台不应被调用");
    chatText.mockResolvedValue("毛利率 71%，这个价能报。下一步核对差旅。");
    try {
      const result = await adviceNarrative({ ...base, revenueCents: base.revenueCents + 500 } as never);
      expect(result.source).toBe("ai");
      expect(callOpenJiuwenAgent).not.toHaveBeenCalled();
    } finally { restore(); }
  });

  it("中台与商汤都失败时降级规则模板", async () => {
    const restore = setAgentChannel(true, undefined, new Error("agent 5xx"));
    chatText.mockRejectedValue(new Error("AI服务尚未配置"));
    try {
      const result = await adviceNarrative({ ...base, revenueCents: base.revenueCents + 600 } as never);
      expect(result.source).toBe("rule");
      expect(result.sentences.join(" ")).toContain("35.0%");
    } finally { restore(); }
  });

  it("中台返回空文本/不可切分句子时降级，不算成功", async () => {
    const restore = setAgentChannel(true, "。");
    chatText.mockResolvedValue("毛利率 71%，这个价能报。下一步核对差旅。");
    try {
      const result = await adviceNarrative({ ...base, revenueCents: base.revenueCents + 700 } as never);
      expect(result.source).toBe("ai");
    } finally { restore(); }
  });

  it("同一数字包中台结果也进缓存，不重复调用", async () => {
    const restore = setAgentChannel(true, "结论先行。下一步核对差旅费用。");
    try {
      const input = { ...base, revenueCents: base.revenueCents + 800 } as never;
      const first = await adviceNarrative(input);
      const second = await adviceNarrative(input);
      expect(callOpenJiuwenAgent).toHaveBeenCalledTimes(1);
      expect(second).toEqual(first);
      expect(second.source).toBe("ai-agent");
    } finally { restore(); }
  });

  it("真实模型直连路径回归：中台关、商汤返回句子标注 ai", async () => {
    const restore = setAgentChannel(false);
    chatText.mockResolvedValue("毛利率 71%，红线之上，这个价能报。\n议价空间 31.4 万，让到 24.6 万就要审批。");
    try {
      const result = await adviceNarrative({ ...base, revenueCents: base.revenueCents + 900 } as never);
      expect(result.source).toBe("ai");
      expect(result.sentences).toHaveLength(2);
    } finally { restore(); }
  });
});
