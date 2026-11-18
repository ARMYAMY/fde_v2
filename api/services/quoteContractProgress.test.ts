import { expect, it, vi } from "vitest";
vi.mock("../lib/env", () => ({ env: { featureOpenjiuwenAgent: true } }));
vi.mock("./openjiuwenConfig", () => ({ resolveOpenJiuwenConfig: () => ({ shortCode: "fixture" }), resolveContractShortCode: () => null }));
vi.mock("../integrations/openjiuwen", () => ({ callOpenJiuwenAgent: vi.fn(), auditOpenJiuwenFallback: vi.fn(), OpenJiuwenError: class extends Error {} }));
import { callOpenJiuwenAgent } from "../integrations/openjiuwen";
import { reviewContractClauses } from "./quoteContractAiService";
import { withAiTaskProgress, type AiTaskProgressEvent } from "./aiTaskProgress";
import type { QuoteContractDocument } from "@contracts/quoteContract";
it("publishes rule checks from the captured contract before the agent finishes", async () => {
  let finish!: (reply: Awaited<ReturnType<typeof callOpenJiuwenAgent>>) => void;
  vi.mocked(callOpenJiuwenAgent).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const events: AiTaskProgressEvent[] = [];
  const document = { content: { clauses: { payment: "付款时间：________" } }, amounts: {} } as unknown as QuoteContractDocument;
  const pending = withAiTaskProgress(event => events.push(event), () => reviewContractClauses({ id: 1, role: "admin" }, { contractId: 1 }, { document }));
  expect(events[0]).toMatchObject({ type: "snapshot", result: { source: "rule", sections: { mustFix: [expect.stringContaining("占位符")] } } });
  expect(JSON.stringify(events)).not.toContain("AI 中台暂不可用");
  finish({ text: "结论：付款期限必须补齐。\n必改项：支付时间尚未约定。", latencyMs: 100, requestId: "fixture", toolCalls: [] });
  expect(await pending).toMatchObject({ source: "ai-agent", sections: { conclusion: "付款期限必须补齐。" } });
});
