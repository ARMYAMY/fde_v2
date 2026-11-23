import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
vi.mock("../queries/connection", async () => {
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(":memory:");
  return { getSqliteClient: () => db };
});
vi.mock("./quoteBuilderEstimateService", () => ({ estimateBuilderWithAi: vi.fn() }));
vi.mock("./quoteAiTaskHandlers", () => ({
  quoteAiTaskActor: (id: number) => ({ id, role: "user" }),
  validateQuoteAiTask: (_kind: string, input: unknown) => input,
  prepareQuoteAiTaskSnapshot: () => null,
  executeQuoteAiTask: () => new Promise(() => {}),
}));
import { getSqliteClient } from "../queries/connection";
import { estimateBuilderWithAi } from "./quoteBuilderEstimateService";
import { BUILDER_CLARIFICATION_MESSAGE } from "./quoteEstimateClarification";
import { AgentFallbackChoiceRequired, isDefaultModelOnly } from "./agentFallbackChoice";
import { cancelQuoteAiTask, cancelQuoteEstimate, decideQuoteAgentFallback, getQuoteAiTask, getQuoteEstimate, latestQuoteAiTask, listQuoteEstimateStatuses, startQuoteAiTask, startQuoteEstimate } from "./quoteEstimateJobs";
const db = getSqliteClient();
const input = { requirement: "券商知识库，3000份文档，部门权限，原文引用，企业微信和OA登录，200题评测，2台GPU部署，业务和运维各半天培训", priceBookId: 7 };
const result = {
  estimateId: "estimate-fixture", priceBookId: 7, priceBookVersion: 1, priceBookHash: "hash", title: "知识库", summary: "待复核",
  items: [{ id: "ai-1", kind: "custom", name: "知识库", note: "交付知识库", roleId: "developer", taxCategory: "service_6", days: 10, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null }],
  memoryReferences: [], assumptions: ["待人工复核"], questions: [], evidence: [{ itemId: "ai-1", quote: "券商知识库" }],
  calibration: { status: "not_calibrated", reason: "样本不足", profileKey: null, version: null, sampleCount: 0, independentQuotes: 0, boost: 1, uncalibratedDays: 10, adjustedDays: 10, adjustments: [] },
};
const estimate = vi.mocked(estimateBuilderWithAi);
beforeEach(() => {
  db.exec("DROP TABLE IF EXISTS quote_estimate_jobs");
  estimate.mockReset().mockResolvedValue(result as Awaited<ReturnType<typeof estimateBuilderWithAi>>);
});
afterAll(async () => { await new Promise(resolve => setTimeout(resolve, 10)); db.close(); });
describe("durable quote estimate jobs", () => {
  it("releases the lane on a model timeout and resumes the same request with explicit consent only", async () => {
    estimate.mockRejectedValueOnce(new AgentFallbackChoiceRequired("test-agent-request"))
      .mockResolvedValueOnce(result as Awaited<ReturnType<typeof estimateBuilderWithAi>>)
      .mockImplementationOnce(async () => {
        expect(isDefaultModelOnly()).toBe(true);
        return result as Awaited<ReturnType<typeof estimateBuilderWithAi>>;
      });
    startQuoteEstimate(1, "choose-fallback", input);
    startQuoteEstimate(2, "different-user", input);
    await vi.waitFor(() => expect(getQuoteEstimate(2, "different-user").status).toBe("succeeded"));
    expect(getQuoteEstimate(1, "choose-fallback")).toMatchObject({ status: "awaiting_fallback", fallbackUntil: expect.any(Number) });
    expect(estimate).toHaveBeenCalledTimes(2);
    expect(() => decideQuoteAgentFallback(2, "choose-fallback", true)).toThrow();
    expect(decideQuoteAgentFallback(1, "choose-fallback", true)).toEqual({ changed: true });
    expect(decideQuoteAgentFallback(1, "choose-fallback", true)).toEqual({ changed: false });
    await vi.waitFor(() => expect(getQuoteEstimate(1, "choose-fallback").status).toBe("succeeded"));
    expect(estimate).toHaveBeenCalledTimes(3);
  });

  it("preserves input and skips the default model on decline or expiration", async () => {
    estimate.mockRejectedValue(new AgentFallbackChoiceRequired());
    for (const id of ["decline-fallback", "expire-fallback"]) startQuoteEstimate(1, id, input);
    await vi.waitFor(() => expect(getQuoteEstimate(1, "expire-fallback").status).toBe("awaiting_fallback"));
    expect(decideQuoteAgentFallback(1, "decline-fallback", false)).toEqual({ changed: true });
    expect(getQuoteEstimate(1, "decline-fallback").status).toBe("cancelled");
    db.prepare("UPDATE quote_estimate_jobs SET fallback_until=0 WHERE request_id='expire-fallback'").run();
    expect(decideQuoteAgentFallback(1, "expire-fallback", true)).toEqual({ changed: false });
    expect(getQuoteEstimate(1, "expire-fallback").error).toContain("未选择切换");
    expect(estimate).toHaveBeenCalledTimes(2);
  });
  it("returns immediately, deduplicates and durably retains a result independent of the caller", async () => {
    let finish!: (value: typeof result) => void;
    estimate.mockImplementation(() => new Promise(resolve => { finish = resolve as typeof finish; }));
    expect(startQuoteEstimate(1, "request-1", input).status).toBe("queued");
    startQuoteEstimate(1, "request-1", input);
    await vi.waitFor(() => expect(estimate).toHaveBeenCalledTimes(1));
    expect(getQuoteEstimate(1, "request-1").status).toBe("running");
    expect(() => startQuoteEstimate(1, "request-1", { ...input, requirement: "其他需求" })).toThrow(/其他需求/);
    finish(result);
    await vi.waitFor(() => expect(getQuoteEstimate(1, "request-1").status).toBe("succeeded"));
    expect(startQuoteEstimate(1, "request-1", input).result?.estimateId).toBe(result.estimateId);
    expect(estimate).toHaveBeenCalledTimes(1);
    expect(JSON.parse((db.prepare("SELECT result_json FROM quote_estimate_jobs").get() as { result_json: string }).result_json).estimateId).toBe(result.estimateId);
  });
  it("isolates ownership and refuses a second active job from the same user", async () => {
    let finish!: (value: typeof result) => void;
    estimate.mockImplementation(() => new Promise(resolve => { finish = resolve as typeof finish; }));
    startQuoteEstimate(1, "request-2", input);
    expect(() => getQuoteEstimate(2, "request-2")).toThrow(/不存在/);
    expect(() => cancelQuoteEstimate(2, "request-2")).toThrow(/不存在/);
    expect(startQuoteEstimate(1, "another", input).status).toBe("queued");
    cancelQuoteEstimate(1, "another");
    await vi.waitFor(() => expect(estimate).toHaveBeenCalledTimes(1));
    cancelQuoteEstimate(1, "request-2");
    expect(estimate.mock.calls[0][1]?.signal?.aborted).toBe(true);
    finish(result); await new Promise(resolve => setTimeout(resolve, 5));
    expect(getQuoteEstimate(1, "request-2").status).toBe("cancelled");
    expect(getQuoteEstimate(1, "request-2").result).toBeNull();
  });
  it("retries a transient disconnect once, but retains validation failures without silently pricing", async () => {
    estimate.mockRejectedValueOnce(new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "通道中断" }));
    startQuoteEstimate(1, "retry", input);
    await vi.waitFor(() => expect(getQuoteEstimate(1, "retry").status).toBe("succeeded"));
    expect(getQuoteEstimate(1, "retry").attempt).toBe(2);
    estimate.mockRejectedValue(new TRPCError({ code: "BAD_GATEWAY", message: "原文证据未通过校验" }));
    startQuoteEstimate(1, "invalid", input);
    await vi.waitFor(() => expect(getQuoteEstimate(1, "invalid").status).toBe("failed"));
    expect(getQuoteEstimate(1, "invalid").error).toContain("证据");
    expect(getQuoteEstimate(1, "invalid").attempt).toBe(1);
  });
  it("durably returns structured clarification questions so the page can offer answer fields", async () => {
    estimate.mockRejectedValueOnce(new TRPCError({ code: "BAD_REQUEST", message: BUILDER_CLARIFICATION_MESSAGE, cause: { questions: ["现有文档总量是多少？", "权限控制到什么粒度？"] } }));
    startQuoteEstimate(1, "clarify", input);
    await vi.waitFor(() => expect(getQuoteEstimate(1, "clarify").status).toBe("failed"));
    const job = getQuoteEstimate(1, "clarify");
    expect(job.error).toBe(BUILDER_CLARIFICATION_MESSAGE);
    expect(job.questions).toEqual(["现有文档总量是多少？", "权限控制到什么粒度？"]);
    expect(JSON.parse((db.prepare("SELECT clarification_questions FROM quote_estimate_jobs WHERE request_id='clarify'").get() as { clarification_questions: string }).clarification_questions)).toEqual(job.questions);
  });
  it("persists provisional answers in job input so worker retries use the same clarified facts", async () => {
    startQuoteEstimate(1, "provisional", {
      ...input, provisional: true,
      clarificationAnswers: [{ question: "文档规模？", answer: "待客户确认" }],
    });
    await vi.waitFor(() => expect(getQuoteEstimate(1, "provisional").status).toBe("succeeded"));
    const row = db.prepare("SELECT input_json FROM quote_estimate_jobs WHERE request_id='provisional'").get() as { input_json: string };
    expect(JSON.parse(row.input_json)).toMatchObject({
      provisional: true,
      clarificationAnswers: [{ question: "文档规模？", answer: "待客户确认" }],
    });
  });
  it("restores questions from a legacy failed job so resumed drafts still get answer fields", () => {
    startQuoteEstimate(1, "legacy-clarify", input);
    db.prepare("UPDATE quote_estimate_jobs SET status='failed', error=?, updated_at=? WHERE request_id='legacy-clarify'")
      .run(`${BUILDER_CLARIFICATION_MESSAGE}：现有文档总量是多少？；权限控制到什么粒度？`, Date.now());
    expect(getQuoteEstimate(1, "legacy-clarify").questions).toEqual(["现有文档总量是多少？", "权限控制到什么粒度？"]);
  });
  it("exposes lost worker leases as recoverable failures after server restart", () => {
    startQuoteEstimate(1, "stale", input);
    db.prepare("UPDATE quote_estimate_jobs SET status='running',updated_at=?").run(Date.now() - 65_000);
    expect(getQuoteEstimate(1, "stale")).toMatchObject({ status: "failed", error: expect.stringContaining("后台服务曾中断") });
  });
  it("keeps queued jobs in submission order even when a later job is polled first", async () => {
    let finish!: (value: typeof result) => void;
    estimate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve as typeof finish; }));
    for (const name of ["first", "second", "third"]) startQuoteEstimate(1, name, { ...input, requirement: name });
    getQuoteEstimate(1, "third");
    await vi.waitFor(() => expect(getQuoteEstimate(1, "first").status).toBe("running"));
    expect(getQuoteEstimate(1, "second").status).toBe("queued");
    finish(result);
    await vi.waitFor(() => expect(getQuoteEstimate(1, "third").status).toBe("succeeded"));
    expect(estimate.mock.calls.map(([args]) => args.requirement)).toEqual(["first", "second", "third"]);
  });

  it("isolates task families and removes attachment bytes when cancelling before execution", async () => {
    startQuoteEstimate(1, "estimate", input);
    await startQuoteAiTask(1, "recognize", "recognize", "scope", { fileName: "request.pdf", dataBase64: "test-file-bytes" });
    await expect(cancelQuoteAiTask(1, "estimate")).rejects.toThrow(/不存在/);
    expect(() => cancelQuoteEstimate(1, "recognize")).toThrow(/不存在/);
    await expect(getQuoteAiTask(2, "recognize")).rejects.toThrow(/不存在/);
    expect(await latestQuoteAiTask(1, "scope")).toMatchObject({ status: "queued", input: { fileName: "request.pdf" } });
    expect((await cancelQuoteAiTask(1, "recognize")).status).toBe("cancelled");
    expect((db.prepare("SELECT input_json FROM quote_estimate_jobs WHERE request_id='recognize'").get() as { input_json: string }).input_json).not.toContain("dataBase64");
    cancelQuoteEstimate(1, "estimate");
  });

  it("stops serving expired results before physical cleanup runs", async () => {
    startQuoteEstimate(1, "expired", input);
    await vi.waitFor(() => expect(getQuoteEstimate(1, "expired").status).toBe("succeeded"));
    db.prepare("UPDATE quote_estimate_jobs SET updated_at=? WHERE request_id='expired'").run(Date.now() - 8 * 86400_000);
    expect(() => getQuoteEstimate(1, "expired")).toThrow(/过期/);
    expect(startQuoteEstimate(1, "expired", input).status).toBe("queued");
    cancelQuoteEstimate(1, "expired");
  });

  it("lists only the caller's pure estimate statuses and never exposes requirement or result", async () => {
    let finish!: (value: typeof result) => void;
    estimate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve as typeof finish; }));
    startQuoteEstimate(1, "status-running", input);
    startQuoteEstimate(2, "status-other", input);
    const running = listQuoteEstimateStatuses(1, ["status-running", "status-other", "missing"]);
    expect(running).toHaveLength(1);
    expect(running[0]).toMatchObject({ requestId: "status-running", status: expect.stringMatching(/queued|running/), error: null });
    expect(JSON.stringify(running)).not.toContain(input.requirement);
    expect(JSON.stringify(running)).not.toContain("items");
    await vi.waitFor(() => expect(estimate).toHaveBeenCalledTimes(1));
    finish(result);
    await vi.waitFor(() => expect(getQuoteEstimate(1, "status-running").status).toBe("succeeded"));
    const succeeded = listQuoteEstimateStatuses(1, ["status-running"]);
    expect(succeeded[0]).toMatchObject({ requestId: "status-running", status: "succeeded" });
    expect(JSON.stringify(succeeded)).not.toContain(result.items[0].name);
    cancelQuoteEstimate(2, "status-other");
    expect(listQuoteEstimateStatuses(1, ["status-other"])).toEqual([]);
  });

  it("keeps AI task rows out of the estimate status list and reports stale running work as failed", async () => {
    await startQuoteAiTask(1, "status-task", "recognize", "scope", { fileName: "需求.pdf", dataBase64: "bytes" });
    expect(listQuoteEstimateStatuses(1, ["status-task"])).toEqual([]);
    startQuoteEstimate(1, "status-stale", input);
    db.prepare("UPDATE quote_estimate_jobs SET status='running',updated_at=? WHERE request_id='status-stale'").run(Date.now() - 65_000);
    expect(listQuoteEstimateStatuses(1, ["status-stale"])[0]).toMatchObject({ requestId: "status-stale", status: "failed", error: expect.stringContaining("后台服务曾中断") });
    await cancelQuoteAiTask(1, "status-task");
  });
});
