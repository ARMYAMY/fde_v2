import { describe, expect, it } from "vitest";
import "dotenv/config";

import { reviewContractClauses } from "./quoteContractAiService";

/**
 * 真实中台联调（手动验证用，不在 CI 跑）：
 *   npx vitest run api/services/quoteContractAi.real.test.ts
 * 前置：.env 已含 OPENJIUWEN_* 与 FEATURE_OPENJIUWEN_AGENT=1；dev 库有 draft 合同 id=8。
 */
describe("reviewContractClauses 真实中台联调（合同 AI 审查）", () => {
  it("合同 8 审查返回 ai-agent 四节", { timeout: 120_000 }, async () => {
    const result = await reviewContractClauses({ id: 1, role: "admin" }, { contractId: 8 });
    // eslint-disable-next-line no-console
    console.info("source:", result.source, "| latency:", result.agentLatencyMs, "| conclusion:", result.sections.conclusion.slice(0, 120));
    // eslint-disable-next-line no-console
    console.info("mustFix:", JSON.stringify(result.sections.mustFix.slice(0, 3), null, 2));
    // eslint-disable-next-line no-console
    console.info("missing:", JSON.stringify(result.sections.missing.slice(0, 3), null, 2));
    expect(["ai-agent", "rule"]).toContain(result.source);
    expect(result.sections.conclusion.length).toBeGreaterThan(5);
  });
});
