/**
 * api/services/analysisService.ts — 拜访分析核心逻辑（v2.1）
 *
 * 职责：Step A 总结（含证据定位、承诺去重入库）+ Step B 环比。
 * 所有 AI 产物版本化、可追溯；AI 建议与事实状态物理分离。
 */
import { createHash } from "crypto";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb } from "../queries/connection";
import {
  actionItems,
  analysisTasks,
  customers,
  transcripts,
  visitSummaries,
} from "@db/schema";
import {
  PROMPT_VERSIONS,
  VisitDeltaSchema,
  VisitSummarySchema,
  type VisitSummary,
} from "@contracts/visitAnalysis";
import { chatJson, LLM_CONFIG } from "../lib/llm";
import { buildDeltaPrompt, buildSummaryPrompt } from "../prompts/visitAnalysis";
import { getCompensationAction, handleTaskFailure } from "./analysisTaskLifecycle";

// ── 工具 ──────────────────────────────────────────────────

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 32);
}

/** 承诺内容规范化（用于去重指纹） */
function normalizeContent(s: string): string {
  return s.trim().toLowerCase().replace(/[\s　，。,.、；;：:]/g, "");
}

function makeFingerprint(params: {
  groupId: number;
  owner: string;
  content: string;
}): string {
  // 注意：不含 sourceVisitId——同一承诺在后续拜访被再次提到时，应识别为同一条，
  // 而不是新建。同客户+同归属+同内容 即同一承诺。
  return sha256(`${params.groupId}|${params.owner}|${normalizeContent(params.content)}`);
}

/** 证据反向定位：在原稿中搜索引文，返回字符偏移 */
function locateEvidence(transcript: string, quote: string): { start: number; end: number } | null {
  if (!quote) return null;
  const cleaned = quote.trim().slice(0, 60);
  const idx = transcript.indexOf(cleaned);
  if (idx === -1) {
    // 尝试去掉首尾标点再找
    const loose = cleaned.replace(/^[“"'\s]+|[”"'\s。，,.]+$/g, "");
    const idx2 = loose ? transcript.indexOf(loose) : -1;
    if (idx2 === -1) return null;
    return { start: idx2, end: idx2 + loose.length };
  }
  return { start: idx, end: idx + cleaned.length };
}

async function updateTask(
  taskId: number,
  patch: Partial<{
    status: "pending" | "running" | "done" | "failed";
    progress: number;
    step: string;
    resultId: number;
    errorMsg: string;
  }>
) {
  const db = getDb();
  const data: Record<string, unknown> = { ...patch };
  if (patch.status === "running") {
    data.startedAt = new Date();
    data.completedAt = null;
  }
  if (patch.status === "done" || patch.status === "failed") {
    data.completedAt = new Date();
  }
  await db.update(analysisTasks).set(data).where(eq(analysisTasks.id, taskId));
}

// ── 环比输入指纹 ──────────────────────────────────────────

function computeInputHash(parts: {
  prevSummaryKey: string;
  openItemsKey: string;
  transcript: string;
  structuredData: string;
  promptVersion: string;
}): string {
  return sha256(
    [
      parts.prevSummaryKey,
      parts.openItemsKey,
      sha256(parts.transcript),
      sha256(parts.structuredData),
      parts.promptVersion,
      LLM_CONFIG.model,
    ].join("|")
  );
}

// ── Step A+B：拜访分析主流程 ──────────────────────────────

export async function runVisitAnalysis(taskId: number): Promise<void> {
  const db = getDb();

  const taskRows = await db
    .select()
    .from(analysisTasks)
    .where(eq(analysisTasks.id, taskId))
    .limit(1);
  const task = taskRows[0];
  if (!task || task.type !== "visit_analysis" || !task.customerId) return;

  const customerId = task.customerId;

  try {
    await updateTask(taskId, { status: "running", step: "loading", progress: 5 });

    // 1. 加载拜访与原稿
    const custRows = await db.select().from(customers).where(eq(customers.id, customerId)).limit(1);
    const customer = custRows[0];
    if (!customer) throw new Error(`拜访记录不存在：customerId=${customerId}`);
    if (!customer.customerGroupId) throw new Error("该拜访未关联客户分组，请先运行迁移脚本");

    const trRows = await db
      .select()
      .from(transcripts)
      .where(eq(transcripts.customerId, customerId))
      .limit(1);
    const transcript = trRows[0]?.content || "";
    if (!transcript.trim()) throw new Error("该拜访没有文字稿，无法分析");

    // 2. 读取该客户分组的未关闭承诺（用于判重 + 环比）
    const openItems = await db
      .select()
      .from(actionItems)
      .where(
        and(
          eq(actionItems.customerGroupId, customer.customerGroupId),
          ne(actionItems.status, "done"),
          ne(actionItems.status, "cancelled")
        )
      );

    await updateTask(taskId, { step: "summary", progress: 20 });

    // 3. Step A：生成总结
    const summary = await chatJson(
      buildSummaryPrompt({
        transcript,
        customerName: customer.name,
        industry: customer.industry,
        visitContext: customer.meetingContext,
        existingOpenItems: openItems.map((i) => ({
          id: i.id,
          content: i.content,
          owner: i.owner,
        })),
      }),
      VisitSummarySchema,
      { maxAttempts: 2 }
    );

    await updateTask(taskId, { step: "action_items", progress: 55 });

    // 4. 承诺入库：指纹去重 + AI 判重（existingItemId），绝不自动删除旧承诺
    const commitments: { list: VisitSummary["commitments"]["byCustomer"]; owner: "customer" | "us" }[] = [
      { list: summary.commitments.byCustomer, owner: "customer" },
      { list: summary.commitments.byUs, owner: "us" },
    ];

    for (const { list, owner } of commitments) {
      for (const c of list) {
        // 4a. AI 判重命中：只更新证据，不新建
        if (c.existingItemId != null) {
          const existing = openItems.find((i) => i.id === c.existingItemId);
          if (existing) {
            await db
              .update(actionItems)
              .set({
                proposedEvidence: c.evidence.quote,
                proposedAssigneeRole: c.suggestedRole,
                proposedPriority: c.suggestedPriority,
                assignmentProposalReason: c.suggestionReason,
                updatedAt: new Date(),
                version: sql`${actionItems.version} + 1`,
              })
              .where(eq(actionItems.id, existing.id));
            continue;
          }
        }
        // 4b. 指纹去重（跨拜访）
        const fingerprint = makeFingerprint({
          groupId: customer.customerGroupId,
          owner,
          content: c.content,
        });
        const dup = await db
          .select({ id: actionItems.id })
          .from(actionItems)
          .where(eq(actionItems.fingerprint, fingerprint))
          .limit(1);
        if (dup.length > 0) {
          // 已有同一条：更新证据引用到最新原稿，不新建
          const loc = locateEvidence(transcript, c.evidence.quote);
          await db
            .update(actionItems)
            .set({
              evidenceQuote: c.evidence.quote,
              evidenceStart: loc?.start ?? null,
              evidenceEnd: loc?.end ?? null,
              proposedEvidence: c.evidence.quote,
              proposedAssigneeRole: c.suggestedRole,
              proposedPriority: c.suggestedPriority,
              assignmentProposalReason: c.suggestionReason,
              updatedAt: new Date(),
              version: sql`${actionItems.version} + 1`,
            })
            .where(eq(actionItems.id, dup[0].id));
          continue;
        }

        const loc = locateEvidence(transcript, c.evidence.quote);
        await db.insert(actionItems).values({
          customerGroupId: customer.customerGroupId,
          sourceVisitId: customerId,
          fingerprint,
          content: c.content,
          owner,
          dueDate: c.dueDate,
          status: "open",
          statusSource: "ai",
          priority: "normal",
          sourceType: "visit_commitment",
          sourceRefId: customerId,
          proposedAssigneeRole: c.suggestedRole,
          proposedPriority: c.suggestedPriority,
          assignmentProposalReason: c.suggestionReason,
          evidenceQuote: c.evidence.quote,
          evidenceStart: loc?.start ?? null,
          evidenceEnd: loc?.end ?? null,
        });
      }
    }

    // 5. Step B：环比（找上一次拜访的 current 总结，人工确认优先）
    await updateTask(taskId, { step: "delta", progress: 70 });

    const groupVisits = await db
      .select({ id: customers.id, visitAt: customers.visitAt, createdAt: customers.createdAt })
      .from(customers)
      .where(
        and(
          eq(customers.customerGroupId, customer.customerGroupId),
          ne(customers.id, customerId)
        )
      )
      .orderBy(desc(customers.visitAt), desc(customers.id));

    const currentVisit = {
      id: customer.id,
      visitAt: customer.visitAt,
      createdAt: customer.createdAt,
    };
    const prevVisits = groupVisits.filter((visit) => compareVisitOrder(visit, currentVisit) < 0);

    let delta: Record<string, unknown> | null = null;
    let prevSummaryKey = "none";

    if (prevVisits.length > 0) {
      // 依次找最近一次有 current 总结的拜访（人工确认优先）
      for (const pv of prevVisits) {
        const prevSummaries = await db
          .select()
          .from(visitSummaries)
          .where(and(eq(visitSummaries.customerId, pv.id), eq(visitSummaries.isCurrent, 1)))
          .limit(1);
        const prev = prevSummaries[0];
        if (!prev || prev.status !== "done") continue;

        prevSummaryKey = `${prev.id}@v${prev.version}:${prev.confirmState}`;
        const deltaResult = await chatJson(
          buildDeltaPrompt({
            customerName: customer.name,
            previousSummary: JSON.stringify(prev.summaryJson),
            openItems: openItems.map((i) => ({
              id: i.id,
              content: i.content,
              owner: i.owner,
              dueDate: i.dueDate,
            })),
            currentTranscript: transcript,
            currentStructuredData: JSON.stringify(customer.data).slice(0, 6000),
          }),
          VisitDeltaSchema,
          { maxAttempts: 2 }
        );
        delta = deltaResult as Record<string, unknown>;

        // 5b. 对 delta.stalled 关联的承诺写 AI 建议（不动事实状态）
        for (const s of deltaResult.stalled) {
          if (s.relatedActionItemId == null) continue;
          await db
            .update(actionItems)
            .set({
              proposedStatus: null, // 停滞 ≠ 完成建议，仅记录"本次未见兑现证据"
              proposedEvidence: s.content,
              updatedAt: new Date(),
            })
            .where(eq(actionItems.id, s.relatedActionItemId));
        }
        break;
      }
    }

    await updateTask(taskId, { step: "saving", progress: 90 });

    // 6. 保存总结（版本化，只插不改）
    const inputHash = computeInputHash({
      prevSummaryKey,
      openItemsKey: sha256(openItems.map((i) => `${i.id}:${(i.updatedAt ?? new Date()).getTime()}`).join(",") || "empty"),
      transcript,
      structuredData: JSON.stringify(customer.data),
      promptVersion: `${PROMPT_VERSIONS.visitSummary}+${PROMPT_VERSIONS.visitDelta}`,
    });

    await db
      .update(visitSummaries)
      .set({ isCurrent: 0 })
      .where(and(eq(visitSummaries.customerId, customerId), eq(visitSummaries.isCurrent, 1)));

    const versionRows = await db
      .select({ version: visitSummaries.version })
      .from(visitSummaries)
      .where(eq(visitSummaries.customerId, customerId))
      .orderBy(desc(visitSummaries.version))
      .limit(1);
    const nextVersion = (versionRows[0]?.version ?? 0) + 1;

    const inserted = await db
      .insert(visitSummaries)
      .values({
        customerId,
        version: nextVersion,
        isCurrent: 1,
        summaryJson: summary as Record<string, unknown>,
        deltaJson: delta,
        promptVersion: `${PROMPT_VERSIONS.visitSummary}+${PROMPT_VERSIONS.visitDelta}`,
        model: LLM_CONFIG.model,
        inputHash,
        stale: 0,
        status: "done",
      })
      .returning({ id: visitSummaries.id });

    // 7. stale 标记：本组内后续拜访的 current 总结输入已过期
    await markLaterSummariesStale(customer.customerGroupId, currentVisit);

    await updateTask(taskId, {
      status: "done",
      progress: 100,
      step: "done",
      resultId: inserted[0].id,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const transition = await handleTaskFailure(taskId, err);
    // 只在最终失败时落失败记录；中间重试不制造重复失败版本。
    if (transition?.status === "failed") {
      await db
        .insert(visitSummaries)
        .values({
          customerId,
          version: 0,
          isCurrent: 0,
          summaryJson: {},
          deltaJson: null,
          promptVersion: PROMPT_VERSIONS.visitSummary,
          model: LLM_CONFIG.model,
          inputHash: "failed",
          stale: 0,
          status: "failed",
          errorMsg: msg,
        })
        .catch(() => {});
    }
  }
}

export type VisitOrderPoint = {
  id: number;
  visitAt: Date | null;
  createdAt: Date | null;
};

/** 按业务拜访时间排序；时间相同时以稳定的记录 ID 决定先后。 */
export function compareVisitOrder(left: VisitOrderPoint, right: VisitOrderPoint): number {
  const leftTime = (left.visitAt ?? left.createdAt ?? new Date(0)).getTime();
  const rightTime = (right.visitAt ?? right.createdAt ?? new Date(0)).getTime();
  if (leftTime !== rightTime) return leftTime - rightTime;
  return left.id - right.id;
}

/** 标记某分组内、业务顺序晚于当前拜访的 current 总结为 stale。 */
async function markLaterSummariesStale(groupId: number, currentVisit: VisitOrderPoint) {
  const db = getDb();
  const groupVisits = await db
    .select({ id: customers.id, visitAt: customers.visitAt, createdAt: customers.createdAt })
    .from(customers)
    .where(eq(customers.customerGroupId, groupId));

  const laterVisitIds = groupVisits
    .filter((visit) => compareVisitOrder(visit, currentVisit) > 0)
    .map((visit) => visit.id);

  if (laterVisitIds.length === 0) return;

  await db
    .update(visitSummaries)
    .set({ stale: 1 })
    .where(
      and(
        inArray(visitSummaries.customerId, laterVisitIds),
        eq(visitSummaries.isCurrent, 1),
        eq(visitSummaries.stale, 0)
      )
    );
}

// ── 补偿扫描：找"有材料包但无 current 总结且无进行中任务"的拜访 ──

export async function compensateMissingAnalyses(): Promise<number> {
  const db = getDb();
  const allCustomers = await db
    .select({ id: customers.id })
    .from(customers)
    .where(ne(customers.source, "deleted"));

  let created = 0;
  for (const c of allCustomers) {
    const [sums, latestTasks, trs] = await Promise.all([
      db
        .select({ id: visitSummaries.id })
        .from(visitSummaries)
        .where(and(eq(visitSummaries.customerId, c.id), eq(visitSummaries.isCurrent, 1)))
        .limit(1),
      db
        .select()
        .from(analysisTasks)
        .where(
          and(
            eq(analysisTasks.customerId, c.id),
            eq(analysisTasks.type, "visit_analysis")
          )
        )
        .orderBy(desc(analysisTasks.id))
        .limit(1),
      db
        .select({ id: transcripts.id })
        .from(transcripts)
        .where(eq(transcripts.customerId, c.id))
        .limit(1),
    ]);
    const latestTask = latestTasks[0];
    const action = getCompensationAction({
      hasCurrentSummary: sums.length > 0,
      hasTranscript: trs.length > 0,
      latestTaskStatus: latestTask?.status ?? null,
    });

    if (action === "skip") continue;
    if (action === "enqueue" && latestTask) {
      // 也修复因进程时序或计时器丢失而滞留的 pending 任务。
      const { enqueueAnalysis } = await import("./analysisWorker");
      enqueueAnalysis(latestTask.id);
      continue;
    }
    if (action === "report_inconsistent" && latestTask) {
      console.error(
        `[compensate] task ${latestTask.id} is done but customer ${c.id} has no current summary`
      );
      continue;
    }
    if (action === "create") {
      const t = await db
        .insert(analysisTasks)
        .values({ type: "visit_analysis", customerId: c.id, status: "pending" })
        .returning({ id: analysisTasks.id });
      created++;
      const { enqueueAnalysis } = await import("./analysisWorker");
      enqueueAnalysis(t[0].id);
    }
  }
  return created;
}

export { locateEvidence, makeFingerprint, normalizeContent };
