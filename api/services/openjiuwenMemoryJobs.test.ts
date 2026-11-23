import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const sqlite = new Database(":memory:");
  return { ...actual, getSqliteClient: () => sqlite };
});

import { getSqliteClient } from "../queries/connection";
import { migrateOpenJiuwenMemory } from "../../db/openjiuwen-memory-schema";
import {
  claimMemoryJobs,
  enqueueMemoryJob,
  listMemoryJobs,
  markFailed,
  markSubmitted,
  retryMemoryJob,
} from "./openjiuwenMemoryJobs";

const sqlite = getSqliteClient();

beforeEach(() => {
  sqlite.exec("DROP TABLE IF EXISTS openjiuwen_memory_jobs; DROP TABLE IF EXISTS schema_migrations;");
  migrateOpenJiuwenMemory(sqlite);
});

describe("记忆沉淀任务队列", () => {
  it("同一 job_key 只入队一次", () => {
    enqueueMemoryJob({ sourceType: "quote", quoteId: 1, revisionNo: 2, status: "accepted", now: 1000 });
    enqueueMemoryJob({ sourceType: "quote", quoteId: 1, revisionNo: 2, status: "accepted", now: 1001 });
    const jobs = listMemoryJobs(10);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ jobKey: "quote:1:2:accepted", status: "pending", attempts: 0 });
  });

  it("领取后进入 submitting，提交成功记 submitted", () => {
    enqueueMemoryJob({ sourceType: "contract", contractId: 9, status: "signed", now: 1000 });
    const [claimed] = claimMemoryJobs(3, 2000);
    expect(claimed.status).toBe("submitting");
    markSubmitted(claimed.id, { requestId: "req-1", responseBrief: "已整理为一条记忆", now: 3000 });
    const [job] = listMemoryJobs(10);
    expect(job.status).toBe("submitted");
    expect(job.requestId).toBe("req-1");
  });

  it("失败按 30s 起指数退避，重试回到 pending", () => {
    enqueueMemoryJob({ sourceType: "quote", quoteId: 2, revisionNo: 1, status: "sent", now: 1000 });
    const [claimed] = claimMemoryJobs(3, 2000);
    markFailed(claimed.id, "network: timeout", 5000);
    const [failed] = listMemoryJobs(10);
    expect(failed.status).toBe("failed");
    expect(failed.attempts).toBe(1);
    expect(failed.nextAttemptAtMs).toBe(5000 + 30_000);
    expect(retryMemoryJob(claimed.id, 6000)).toBe(true);
    const [retried] = listMemoryJobs(10);
    expect(retried.status).toBe("pending");
    expect(retried.nextAttemptAtMs).toBe(0);
  });

  it("失败退避到期后自动再次领取，而不是永久停在 failed", () => {
    enqueueMemoryJob({ sourceType: "quote", quoteId: 4, revisionNo: 1, status: "sent", now: 1000 });
    const [claimed] = claimMemoryJobs(3, 2000);
    markFailed(claimed.id, "network: timeout", 5000);
    expect(claimMemoryJobs(3, 5000 + 29_000)).toHaveLength(0);
    const [retriedAgain] = claimMemoryJobs(3, 5000 + 31_000);
    expect(retriedAgain.id).toBe(claimed.id);
    expect(retriedAgain.status).toBe("submitting");
    expect(retriedAgain.attempts).toBe(1);
  });

  it("回收卡在 submitting 超过 5 分钟的任务", () => {
    enqueueMemoryJob({ sourceType: "quote", quoteId: 3, revisionNo: 1, status: "accepted", now: 1000 });
    claimMemoryJobs(3, 2000);
    const [again] = claimMemoryJobs(3, 2000 + 6 * 60_000);
    expect(again.id).toBe(listMemoryJobs(10)[0].id);
    expect(again.status).toBe("submitting");
  });
});
