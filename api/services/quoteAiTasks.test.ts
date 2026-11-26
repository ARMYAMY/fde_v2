import { TRPCError } from "@trpc/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../queries/connection", async () => {
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(":memory:");
  return { getSqliteClient: () => db };
});
vi.mock("./quoteAiTaskHandlers", () => ({ validateQuoteAiTask: (_kind: string, input: unknown) => input, prepareQuoteAiTaskSnapshot: vi.fn(async () => null), assertQuoteAiTaskReadable: vi.fn(async () => {}), executeQuoteAiTask: vi.fn() }));
import { getSqliteClient } from "../queries/connection";
import { assertQuoteAiTaskReadable, executeQuoteAiTask, prepareQuoteAiTaskSnapshot } from "./quoteAiTaskHandlers";
import { reportAiFirstToken, reportAiSnapshot, reportAiText } from "./aiTaskProgress";
import { startQuoteAiTask, getQuoteAiTask, latestQuoteAiTask, cancelQuoteAiTask } from "./quoteEstimateJobs";
const db = getSqliteClient();
const execute = vi.mocked(executeQuoteAiTask);
beforeEach(() => { db.exec("DROP TABLE IF EXISTS quote_estimate_jobs"); vi.mocked(assertQuoteAiTaskReadable).mockReset().mockResolvedValue(undefined); vi.mocked(prepareQuoteAiTaskSnapshot).mockReset().mockResolvedValue(null); execute.mockReset().mockResolvedValue({ suggestion: "恢复的建议", cautions: [], source: "ai" }); });
afterAll(async () => { await new Promise(resolve => setTimeout(resolve, 15)); db.close(); });
describe("all quote/contract AI task lifecycle", () => {
  it("runs a short operation beside a blocked long operation, while serializing the same lane", async () => {
    let finish!: (value: never) => void;
    execute.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await startQuoteAiTask(1, "slow-running", "contractReview", "contract-1", {});
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    vi.mocked(prepareQuoteAiTaskSnapshot).mockResolvedValueOnce({ result: { plans: [], note: "" }, stage: "方案已计算" });
    await startQuoteAiTask(1, "slow-waiting", "optimize", "quote-1", {});
    await startQuoteAiTask(1, "fast", "contractReview", "annotation", { focus: { clauseKey: "payment" } });
    await vi.waitFor(async () => expect((await getQuoteAiTask(1, "fast")).status).toBe("succeeded"));
    expect((await getQuoteAiTask(1, "slow-running")).status).toBe("running");
    expect((await getQuoteAiTask(1, "slow-waiting")).status).toBe("queued");
    expect((await getQuoteAiTask(1, "slow-waiting")).partial).toMatchObject({ plans: [] });
    expect((await getQuoteAiTask(1, "fast")).timing).toMatchObject({ lane: "fast", queueMs: expect.any(Number), totalMs: expect.any(Number) });
    finish({ done: true } as never);
    await vi.waitFor(async () => expect((await getQuoteAiTask(1, "slow-waiting")).status).toBe("succeeded"));
  });
  it("persists partial checks and visible output before completion, isolating structured operations", async () => {
    let finish!: (value: never) => void;
    execute.mockImplementationOnce(() => {
      reportAiSnapshot({ source: "rule", sections: { conclusion: "占位符未补齐" } }, "规则检查已完成");
      reportAiFirstToken(); reportAiText("结论："); reportAiText("请复核", true);
      return new Promise(resolve => { finish = resolve; });
    });
    await startQuoteAiTask(1, "partial", "contractReview", "contract-1", {});
    await vi.waitFor(async () => expect((await getQuoteAiTask(1, "partial")).partial).toMatchObject({ source: "rule" }));
    expect(await latestQuoteAiTask(1, "contract-1")).toMatchObject({ status: "running", progressText: "请复核", timing: { firstTokenMs: expect.any(Number) } });
    expect(await latestQuoteAiTask(2, "contract-1")).toBeNull();
    finish({ source: "ai-agent" } as never);
    await vi.waitFor(async () => expect((await getQuoteAiTask(1, "partial")).status).toBe("succeeded"));
    execute.mockImplementationOnce(async () => { reportAiText('{"suggestion":"unvalidated"}'); return {} as never; });
    await startQuoteAiTask(1, "structured", "contractReview", "annotation", { focus: { clauseKey: "payment" } });
    await vi.waitFor(async () => expect((await getQuoteAiTask(1, "structured")).status).toBe("succeeded"));
    expect((await getQuoteAiTask(1, "structured")).progressText).toBe("");
  });
  it("preserves operation, scope, input and completed result across observer lifecycles", async () => {
    await startQuoteAiTask(1, "rewrite-1", "rewrite", "quote-1:title", { text: "原文" });
    await vi.waitFor(async () => expect((await getQuoteAiTask(1, "rewrite-1")).status).toBe("succeeded"));
    expect(await latestQuoteAiTask(1, "quote-1:title")).toMatchObject({ kind: "rewrite", input: { text: "原文" }, result: { suggestion: "恢复的建议" } });
    expect(await latestQuoteAiTask(2, "quote-1:title")).toBeNull();
    await expect(getQuoteAiTask(2, "rewrite-1")).rejects.toThrow(/不存在/);
    await expect(cancelQuoteAiTask(2, "rewrite-1")).rejects.toThrow(/不存在/);
    await startQuoteAiTask(1, "rewrite-1", "rewrite", "quote-1:title", { text: "原文" });
    expect(execute).toHaveBeenCalledTimes(1);
    await expect(startQuoteAiTask(1, "rewrite-1", "rewrite", "quote-2:title", { text: "原文" })).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("queues different operations serially per account and drains without a browser polling", async () => {
    let finish!: (value: { done: boolean }) => void;
    execute.mockImplementationOnce(() => new Promise(resolve => { finish = resolve as unknown as typeof finish; }));
    await startQuoteAiTask(1, "contract", "contractReview", "contract-1", { contractId: 1 });
    await startQuoteAiTask(1, "optimize", "optimize", "quote-1", { items: [] });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    expect((await getQuoteAiTask(1, "optimize")).status).toBe("queued");
    finish({ done: true });
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    await vi.waitFor(async () => expect((await getQuoteAiTask(1, "optimize")).status).toBe("succeeded"));
  });
  it("removes file bytes at completion without breaking idempotency or restored OCR text", async () => {
    execute.mockResolvedValue({ text: "已恢复的材料文字", requiresReview: false, truncated: false, parserType: "vision" });
    const input = { fileName: "demand.png", dataBase64: "SENSITIVE-IMAGE-BYTES" };
    await startQuoteAiTask(1, "ocr", "recognize", "material-1", input);
    await vi.waitFor(async () => expect((await getQuoteAiTask(1, "ocr")).status).toBe("succeeded"));
    const saved = await getQuoteAiTask(1, "ocr");
    expect(saved.input).toEqual({ fileName: "demand.png" });
    expect(JSON.stringify(db.prepare("SELECT input_json FROM quote_estimate_jobs").get())).not.toContain("SENSITIVE-IMAGE-BYTES");
    expect((await startQuoteAiTask(1, "ocr", "recognize", "material-1", input)).result).toMatchObject({ text: "已恢复的材料文字" });
    expect(execute).toHaveBeenCalledTimes(1);
  });
  it("checks current contract access before serving retained review data", async () => {
    await startQuoteAiTask(1, "review-access", "contractReview", "contract-9", { contractId: 9 });
    await vi.waitFor(async () => expect((await getQuoteAiTask(1, "review-access")).status).toBe("succeeded"));
    vi.mocked(assertQuoteAiTaskReadable).mockRejectedValue(new TRPCError({ code: "FORBIDDEN" }));
    await expect(getQuoteAiTask(1, "review-access")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(latestQuoteAiTask(1, "contract-9")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(startQuoteAiTask(1, "review-access", "contractReview", "contract-9", { contractId: 9 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(cancelQuoteAiTask(1, "review-access")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(assertQuoteAiTaskReadable).toHaveBeenLastCalledWith("contractReview", { contractId: 9 }, 1);
  });
  it("explicit cancellation wins over a late result", async () => {
    let finish!: (value: { done: boolean }) => void;
    execute.mockImplementationOnce(() => new Promise(resolve => { finish = resolve as unknown as typeof finish; }));
    await startQuoteAiTask(1, "copilot", "copilot", "quote-1", {});
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    await cancelQuoteAiTask(1, "copilot"); finish({ done: true });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(await getQuoteAiTask(1, "copilot")).toMatchObject({ status: "cancelled", result: null });
  });
});
