import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../queries/connection", () => ({ getSqliteClient: () => ({ prepare: () => ({ get: () => ({ id: 1, role: "admin", status: "approved", mustChange: 0 }) }) }) }));
vi.mock("./quoteAccess", () => ({ assertContractContribution: vi.fn(), assertContractReadable: vi.fn() }));
vi.mock("./quoteContractService", () => ({ getQuoteContract: vi.fn() }));
vi.mock("./quoteContractAiService", async importOriginal => {
  const actual = await importOriginal<typeof import("./quoteContractAiService")>();
  return { ...actual, reviewContractClauses: vi.fn(async () => ({ source: "rule", sections: { conclusion: "test", annotations: [] } })) };
});
vi.mock("./quoteContractReviewStore", () => ({ saveContractAiReview: vi.fn(), updateContractAiReviewSuggestion: vi.fn() }));
import { executeQuoteAiTask, validateQuoteAiTask, prepareQuoteAiTaskSnapshot } from "./quoteAiTaskHandlers";
import { getQuoteContract } from "./quoteContractService";
import { reviewContractClauses } from "./quoteContractAiService";
import { saveContractAiReview, updateContractAiReviewSuggestion } from "./quoteContractReviewStore";
beforeEach(() => { vi.mocked(getQuoteContract).mockReset(); vi.mocked(reviewContractClauses).mockClear(); vi.mocked(saveContractAiReview).mockClear(); vi.mocked(updateContractAiReviewSuggestion).mockClear(); });
describe("AI task input/version boundary", () => {
  it("rejects malformed input before enqueue for every task kind", () => {
    for (const kind of ["optimize", "copilot", "advice", "rewrite", "contractReview", "recognize", "parseRequirement", "draft"] as const) expect(() => validateQuoteAiTask(kind, {})).toThrow(/输入不完整/);
  });
  it("captures the exact reviewed contract document and forwards cancellation", async () => {
    const doc = { editToken: "token-v1", revisionNo: 3 } as Awaited<ReturnType<typeof getQuoteContract>>;
    vi.mocked(getQuoteContract).mockResolvedValue(doc);
    const signal = new AbortController().signal;
    await executeQuoteAiTask("contractReview", { contractId: 1, editToken: "token-v1", revisionNo: 3 }, 1, signal);
    expect(reviewContractClauses).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), expect.objectContaining({ contractId: 1 }), expect.objectContaining({ signal, document: doc, operationTimeoutMs: 90_000 }));
    expect(saveContractAiReview).toHaveBeenCalledWith(expect.objectContaining({ contractId: 1, revisionNo: 3, editToken: "token-v1" }));
  });
  it("rejects either a changed contract token or a changed quote revision", async () => {
    vi.mocked(getQuoteContract).mockResolvedValue({ editToken: "new-token", revisionNo: 4 } as Awaited<ReturnType<typeof getQuoteContract>>);
    for (const input of [{ contractId: 1, editToken: "old-token", revisionNo: 4 }, { contractId: 1, editToken: "new-token", revisionNo: 3 }]) await expect(executeQuoteAiTask("contractReview", input, 1, new AbortController().signal)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(reviewContractClauses).not.toHaveBeenCalled();
    await expect(prepareQuoteAiTaskSnapshot("contractReview", { contractId: 1, editToken: "old-token", revisionNo: 4 }, 1)).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("prepares version-bound rule checks without starting an AI review", async () => {
    vi.mocked(getQuoteContract).mockResolvedValue({ editToken: "token", revisionNo: 2, content: { clauses: { payment: "付款日期：________" } } } as Awaited<ReturnType<typeof getQuoteContract>>);
    const snapshot = await prepareQuoteAiTaskSnapshot("contractReview", { contractId: 1, editToken: "token", revisionNo: 2 }, 1);
    expect(snapshot).toMatchObject({ result: { source: "rule", sections: { mustFix: [expect.stringContaining("占位符")] } } });
    expect(JSON.stringify(snapshot)).not.toContain("AI 中台暂不可用");
    expect(reviewContractClauses).not.toHaveBeenCalled();
  });
  it("does not push a whole-document snapshot for a focused annotation regeneration", async () => {
    vi.mocked(getQuoteContract).mockResolvedValue({ editToken: "token", revisionNo: 2, editable: true } as Awaited<ReturnType<typeof getQuoteContract>>);
    const input = {
      contractId: 1, editToken: "token", revisionNo: 2,
      focus: { clauseKey: "payment", clauseText: "付款节点为签订后 30 日内 30%。", quote: "", advice: "首付款比例偏高。", severity: "must-fix" },
    };
    expect(validateQuoteAiTask("contractReview", input)).toMatchObject({ focus: { clauseKey: "payment" } });
    expect(await prepareQuoteAiTaskSnapshot("contractReview", input, 1)).toBeNull();
    expect(getQuoteContract).toHaveBeenCalledTimes(1);
    vi.mocked(getQuoteContract).mockResolvedValue({ editToken: "token", revisionNo: 2, editable: false } as Awaited<ReturnType<typeof getQuoteContract>>);
    await expect(prepareQuoteAiTaskSnapshot("contractReview", input, 1)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("forwards the focused annotation payload and only updates the current user's suggestion", async () => {
    vi.mocked(getQuoteContract).mockResolvedValue({ editToken: "token", revisionNo: 2, editable: true } as Awaited<ReturnType<typeof getQuoteContract>>);
    vi.mocked(reviewContractClauses).mockResolvedValueOnce({ source: "ai-model", sections: { conclusion: "建议", mustFix: [], missing: [], nextSteps: [], annotations: [{ id: "merged-x", clauseKey: "payment", severity: "must-fix", quote: "", occurrence: 0, advice: "首付款比例偏高。", suggestion: "首付调整为 20%。", authors: [], stale: false }] }, agentLatencyMs: null });
    const focus = { clauseKey: "payment", clauseText: "付款节点为签订后 30 日内 30%。", quote: "", occurrence: 0, advice: "首付款比例偏高。", severity: "must-fix" };
    await executeQuoteAiTask("contractReview", { contractId: 1, editToken: "token", revisionNo: 2, focus }, 1, new AbortController().signal);
    expect(updateContractAiReviewSuggestion).toHaveBeenCalledWith(expect.objectContaining({ contractId: 1, userId: 1, focus, suggestion: "首付调整为 20%。" }));
    expect(saveContractAiReview).not.toHaveBeenCalled();
    expect(reviewContractClauses).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1 }),
      expect.objectContaining({ contractId: 1, focus }),
      expect.objectContaining({ operationTimeoutMs: 12_000 }),
    );
  });
});
