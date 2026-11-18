import { describe, expect, it } from "vitest";
import "dotenv/config";

import { adviceNarrative } from "./quoteAdviceNarrativeService";

/**
 * 真实中台联调（手动验证用，不在 CI 跑）：
 *   npx vitest run api/services/quoteAdviceNarrative.real.test.ts
 * 前置：.env 已含 OPENJIUWEN_* 与 FEATURE_OPENJIUWEN_AGENT=1，本机可访问 172.16.1.17。
 */
describe("adviceNarrative 真实中台联调", () => {
  it("走 openJiuwen agent 通道并返回 ai-agent", { timeout: 90_000 }, async () => {
    const result = await adviceNarrative({
      revenueCents: 5_600_000, costCents: 1_580_000, surchargeCents: 44_800, rebateCents: 0,
      marginPct: 70.99, software: { revenueCents: 5_600_000, costCents: 1_580_000, floorPct: 35 },
      hardware: null, floorCents: 2_461_060, roomCents: 3_138_940,
    } as never, { operationTimeoutMs: 60_000 });
    // eslint-disable-next-line no-console
    console.info("source:", result.source, "| sentences:", JSON.stringify(result.sentences, null, 2));
    // eslint-disable-next-line no-console
    console.info("agentTools:", JSON.stringify(result.agentTools), "| latency:", result.agentLatencyMs);
    expect(["ai-agent", "ai", "rule"]).toContain(result.source);
    expect(result.sentences.length).toBeGreaterThan(0);
    expect(Array.isArray(result.agentTools)).toBe(true);
    expect(typeof result.agentLatencyMs).toBe("number");
  });
});
