import { describe, expect, it } from "vitest";
import "dotenv/config";
import Database from "better-sqlite3";
import path from "node:path";

import { QUOTE_REQUIREMENT_SAMPLE } from "@/lib/quoteRequirementSample";
import { estimateBuilderWithAi } from "./quoteBuilderEstimateService";

/**
 * 真实中台联调（手动验证用，不在 CI 跑）：
 *   npx vitest run --config vitest.real.config.ts api/services/quoteBuilderSample.real.test.ts
 * 前置：.env 已含 OPENJIUWEN_* 与 FEATURE_OPENJIUWEN_AGENT=1，本机可访问 172.16.1.17。
 * 目的：新建报价「填入示例」的文案调整后，确认工作流能一次返回明细，而不是只回追问。
 * 注意：平台工作流仍是 max_tokens=2500 且代码节点严格校验时，该用例会因
 * INVALID_WORKFLOW_OUTPUT 回退默认模型而失败；按单模型版「联调说明」更新并重新发布后应通过。
 */
describe("新建报价默认示例", () => {
  it("示例需求一次通过范围核对并生成明细", { timeout: 150_000 }, async () => {
    const db = new Database(process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db"), { readonly: true });
    const book = db.prepare("select id from quote_price_books where status = 'active' order by activated_at desc, id desc limit 1").get() as { id: number } | undefined;
    db.close();
    expect(book?.id).toBeTruthy();

    const startedAt = Date.now();
    const result = await estimateBuilderWithAi(
      { requirement: QUOTE_REQUIREMENT_SAMPLE, priceBookId: book!.id },
      { userId: 1, operationTimeoutMs: 150_000 },
    );

    // eslint-disable-next-line no-console
    console.info(JSON.stringify({
      items: result.items.map(item => ({ kind: item.kind, name: item.name, days: item.days, headcount: item.headcount, months: item.months })),
      questions: result.questions,
      assumptions: result.assumptions,
    }, null, 2));

    expect(result.items.length).toBeGreaterThan(0);
    expect(result.items.some(item => item.kind === "training"), "示例写明 2 场培训，应单独生成培训条目").toBe(true);
    expect(result.items.every(item => item.kind !== "hardware"), "示例写明不采购硬件，不应出现硬件代采").toBe(true);

    // 审计行证明结果来自已发布工作流的一次通过，而不是工作流被拒后回退模型。
    const audit = new Database(process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db"), { readonly: true });
    const row = audit.prepare(
      "select status, fallback_kind, error_brief, latency_ms from openjiuwen_agent_calls where channel = 'quoteEstimate' and created_at_ms >= ? order by id desc limit 1"
    ).get(startedAt) as { status: string; fallback_kind: string | null; error_brief: string | null; latency_ms: number } | undefined;
    audit.close();
    // eslint-disable-next-line no-console
    console.info("audit:", JSON.stringify(row));
    expect(row?.error_brief).toBe("estimate_ready");
    expect(row?.fallback_kind ?? "").toBe("");
  });
});
