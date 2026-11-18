import { describe, expect, it } from "vitest";
import "dotenv/config";

import { rewriteQuoteText } from "./quoteRewriteService";

/**
 * 真实中台联调（手动验证用）：
 *   npx vitest run api/services/quoteRewriteService.real.test.ts
 */
describe("quote rewrite 中台 agent 真实联调", () => {
  it("备注润色：业务边界保持，标注来源", { timeout: 90_000 }, async () => {
    const result = await rewriteQuoteText({
      kind: "notes",
      text: "价格含税，不含差旅",
      context: { quoteType: "project", totalCents: 23860600 },
    }, { operationTimeoutMs: 60_000 });
    // eslint-disable-next-line no-console
    console.info("source:", result.source, "| suggestion:", result.suggestion, "| cautions:", result.cautions);
    expect(["ai-agent", "ai"]).toContain(result.source);
    expect(result.suggestion.length).toBeGreaterThan(4);
  });
});
