/**
 * api/services/analysisService.ts — 拜访分析核心逻辑（v2.1）
 *
 * 职责：Step A 总结（含证据定位、承诺去重入库）+ Step B 环比。
 * 所有 AI 产物版本化、可追溯；AI 建议与事实状态物理分离。
 */
import { createHash } from "crypto";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb, type AppDatabase } from "../queries/connection";
import {
  actionItems,
  analysisTasks,
  customers,
  extractionCandidates,
  transcripts,
  users,
  visitSummaries,
} from "@db/schema";
import {
  PROMPT_VERSIONS,
  VisitDeltaSchema,
  VisitSummarySchema,
  type ActionItemCandidatePayload,
  type VisitSummary,
} from "@contracts/visitAnalysis";
import { chatJson, LLM_CONFIG } from "../lib/llm";
import { buildDeltaPrompt, buildSummaryPrompt } from "../prompts/visitAnalysis";
import { getCompensationAction, handleTaskFailure } from "./analysisTaskLifecycle";
import { updateAnalysisTask } from "./analysisTaskStore";
import { makeActionItemFingerprint, makeCandidateDedupeKey } from "./candidateDedupe";
import { PENDING_VISIT_MATERIALS } from "@contracts/visitMaterials";
import { getVisitMaterialRunForTask, withVisitMaterialTransaction } from "@db/repositories/customer/visitMaterialRuns";
import { assertCanOrganizeVisitMaterialIn } from "../application/customer/visitMaterialOrganization";
import { assertVisitAiAnalysisEnabled } from "./featureFlags";
import { withAiActor } from "./aiResources";
import { buildVisitAnalysisSnapshot } from "./visitAnalysisHistory";
import { locateVisitAnalysisCitation } from "../../domain/customer/visitAnalysisHistory";
import {
  hasVisitAnalysisHistoryTable,
  insertVisitAnalysisSnapshot,
} from "@db/repositories/customer/visitAnalysisHistory";

// ── 工具 ──────────────────────────────────────────────────

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 32);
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

export async function runVisitAnalysis(
  taskId: number,
  // Worker-provided claim generation. Selected text is always loaded from the
  // persisted task binding, never accepted as a caller-supplied model input.
  claim?: { version: number },
): Promise<void> {
  const db = getDb();

  const taskRows = await db
    .select()
    .from(analysisTasks)
    .where(eq(analysisTasks.id, taskId))
    .limit(1);
  const task = taskRows[0];
  if (!task || task.type !== "visit_analysis" || !task.customerId) return;

  const customerId = task.customerId;
  const materialRef = getVisitMaterialRunForTask(taskId);
  const versioned = materialRef !== undefined || task.customerGroupId !== null;
  if (versioned && (task.status !== "running" || (claim && claim.version !== task.version))) return;
  let material: ReturnType<typeof assertCanOrganizeVisitMaterialIn> | undefined;
  function activeActor(reader: Pick<AppDatabase, "select">) {
    const actor = task.createdBy == null ? undefined : reader.select({
      id: users.id, role: users.role, status: users.status, mustChangePassword: users.mustChangePassword,
    }).from(users).where(eq(users.id, task.createdBy)).get();
    if (!actor || actor.status !== "approved" || actor.mustChangePassword) {
      throw new Error("发起人已无权整理该拜访资料");
    }
    return actor;
  }
  let taskVersion = task.version;
  const runningTask = () => and(
    eq(analysisTasks.id, taskId),
    eq(analysisTasks.status, "running"),
    eq(analysisTasks.version, taskVersion),
  );

  async function reportProgress(step: string, progress: number) {
    if (!versioned) {
      await updateAnalysisTask(taskId, { step, progress });
      return;
    }
    const updated = db.update(analysisTasks).set({
      step,
      progress,
      version: sql`${analysisTasks.version} + 1`,
      updatedAt: new Date(),
    }).where(runningTask()).returning({ version: analysisTasks.version }).get();
    if (!updated) throw new Error("整理任务已变化");
    taskVersion = updated.version;
  }

  try {
    await reportProgress("loading", 5);

    // 1. 加载拜访与原稿
    const custRows = await db.select().from(customers).where(eq(customers.id, customerId)).limit(1);
    const customer = custRows[0];
    if (!customer) throw new Error(`拜访记录不存在：customerId=${customerId}`);
    if (!customer.customerGroupId) throw new Error("该拜访未关联客户分组，请先运行迁移脚本");

    if (versioned && (!materialRef || materialRef.visitId !== customerId ||
      materialRef.customerGroupId !== task.customerGroupId || customer.source === "deleted" ||
      task.customerGroupId !== customer.customerGroupId)) {
      throw new Error("整理任务与已登记的原文版本不匹配");
    }
    if (versioned && !hasVisitAnalysisHistoryTable()) {
      throw new Error("当前数据库需升级后才能保存材料版本的分析");
    }
    if (materialRef) {
      assertVisitAiAnalysisEnabled();
      material = withVisitMaterialTransaction(tx => assertCanOrganizeVisitMaterialIn(tx, activeActor(tx), materialRef));
    } else if (customer.source === PENDING_VISIT_MATERIALS) {
      throw new Error("整理任务缺少已登记的原文版本");
    }
    const transcript = material?.content ?? db
      .select({ content: transcripts.content })
      .from(transcripts)
      .where(eq(transcripts.customerId, customerId))
      .get()?.content ?? "";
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

    await reportProgress("summary", 20);

    const runAsInitiator = <T>(work: () => Promise<T>) => {
      if (materialRef) {
        assertVisitAiAnalysisEnabled();
        withVisitMaterialTransaction(tx => assertCanOrganizeVisitMaterialIn(tx, activeActor(tx), materialRef));
      }
      return materialRef && task.createdBy != null ? withAiActor(task.createdBy, work) : work();
    };

    // 3. Step A：生成总结
    const summary = await runAsInitiator(() => chatJson(
      buildSummaryPrompt({
        transcript,
        customerName: customer.name,
        industry: customer.industry,
        visitContext: material ? [customer.visitPurpose, material.participants].filter(Boolean).join(" · ") || customer.meetingContext : customer.meetingContext,
        existingOpenItems: openItems.map((i) => ({
          id: i.id,
          content: i.content,
          owner: i.owner,
        })),
      }),
      VisitSummarySchema,
      { maxAttempts: 2 }
    ));

    await reportProgress("action_items", 55);

    // 4. 只生成候选，不写正式 action_items。AI 判重只决定候选操作语义。
    const commitments: { list: VisitSummary["commitments"]["byCustomer"]; owner: "customer" | "us" }[] = [
      { list: summary.commitments.byCustomer, owner: "customer" },
      { list: summary.commitments.byUs, owner: "us" },
    ];
    const candidateDrafts: Array<{
      snapshotCandidateId: string;
      operation: "create" | "attach_evidence";
      targetEntityId: number | null;
      payload: ActionItemCandidatePayload;
      evidenceQuote: string;
      evidenceStart: number | null;
      evidenceEnd: number | null;
      dedupeKey: string;
    }> = [];
    for (const { list, owner } of commitments) {
      for (const [index, c] of list.entries()) {
        const fingerprint = makeActionItemFingerprint({
          groupId: customer.customerGroupId,
          owner,
          content: c.content,
        });
        const explicitTarget =
          c.existingItemId == null
            ? null
            : openItems.find((item) => item.id === c.existingItemId) ?? null;
        const fingerprintTarget = openItems.find((item) => item.fingerprint === fingerprint) ?? null;
        const target = explicitTarget ?? fingerprintTarget;
        const loc = material
          ? locateVisitAnalysisCitation(material, c.evidence.quote)
          : locateEvidence(transcript, c.evidence.quote);
        // 不能在原稿中定位的“引文”不具备证据资格，不进入可接受候选。
        if (!loc) continue;
        const payload: ActionItemCandidatePayload = {
          type: "action_item",
          version: 1,
          content: c.content,
          owner,
          dueDate: c.dueDate,
          suggestedRole: c.suggestedRole,
          suggestedPriority: c.suggestedPriority,
          suggestionReason: c.suggestionReason,
        };
        const operation = target ? "attach_evidence" : "create";
        const targetEntityId = target?.id ?? null;
        candidateDrafts.push({
          snapshotCandidateId: `commitment:${owner}:${index}`,
          operation,
          targetEntityId,
          payload,
          evidenceQuote: c.evidence.quote,
          evidenceStart: loc.start,
          evidenceEnd: loc.end,
          dedupeKey: makeCandidateDedupeKey({
            sourceVisitId: customerId,
            candidateType: "action_item",
            operation,
            targetEntityId,
            payload,
            evidenceQuote: c.evidence.quote,
            evidenceStart: loc.start,
            evidenceEnd: loc.end,
          }),
        });
      }
    }

    // 5. Step B：环比（找上一次拜访的 current 总结，人工确认优先）
    await reportProgress("delta", 70);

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
        const deltaResult = await runAsInitiator(() => chatJson(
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
        ));
        delta = deltaResult as Record<string, unknown>;

        break;
      }
    }

    await reportProgress("saving", 90);

    // 6. 保存总结（版本化，只插不改）
    const inputHash = computeInputHash({
      prevSummaryKey,
      openItemsKey: sha256(openItems.map((i) => `${i.id}:${(i.updatedAt ?? new Date()).getTime()}`).join(",") || "empty"),
      transcript,
      structuredData: JSON.stringify(customer.data),
      promptVersion: `${PROMPT_VERSIONS.visitSummary}+${PROMPT_VERSIONS.visitDelta}`,
    });

    const history = material ? {
      materialVersion: material.version,
      snapshot: buildVisitAnalysisSnapshot(material, summary, delta),
    } : null;

    // Preserve the existing legacy version read/transaction behavior. The new
    // versioned path allocates its result version under its result transaction.
    const legacyVersion = material ? undefined : (await db.select({ version: visitSummaries.version })
      .from(visitSummaries).where(eq(visitSummaries.customerId, customerId))
      .orderBy(desc(visitSummaries.version)).limit(1))[0]?.version;

    const inserted = db.transaction((tx) => {
      const latest = material ? tx.select({ version: visitSummaries.version })
        .from(visitSummaries)
        .where(eq(visitSummaries.customerId, customerId))
        .orderBy(desc(visitSummaries.version))
        .get() : undefined;
      if (history) {
        if (!tx.select({ id: analysisTasks.id }).from(analysisTasks).where(runningTask()).get()) return null;
        const visit = tx.select({ id: customers.id }).from(customers).where(and(
          eq(customers.id, customerId),
          eq(customers.customerGroupId, customer.customerGroupId!),
          ne(customers.source, "deleted"),
        )).get();
        if (!visit) throw new Error("分析期间拜访归属已变更");
        const currentMaterial = assertCanOrganizeVisitMaterialIn(tx, activeActor(tx), materialRef!);
        if (currentMaterial.content !== material!.content) throw new Error("登记的材料版本已变化，请刷新后重试");
      } else {
        tx.update(visitSummaries)
          .set({ isCurrent: 0 })
          .where(and(eq(visitSummaries.customerId, customerId), eq(visitSummaries.isCurrent, 1)))
          .run();
      }
      const saved = tx
        .insert(visitSummaries)
        .values({
          customerId,
          version: ((material ? latest?.version : legacyVersion) ?? 0) + 1,
          isCurrent: material ? 0 : 1,
          summaryJson: summary as Record<string, unknown>,
          deltaJson: delta,
          promptVersion: `${PROMPT_VERSIONS.visitSummary}+${PROMPT_VERSIONS.visitDelta}`,
          model: LLM_CONFIG.model,
          inputHash,
          stale: 0,
          status: "done",
        })
        .returning({ id: visitSummaries.id })
        .get();
      const candidateBindings: Record<string, number | null> = {};
      const boundSlots = new Map<number, string>();
      for (const candidate of history?.snapshot.candidates ?? []) {
        if (candidate.category === "commitment") candidateBindings[candidate.id] = null;
      }
      for (const candidate of candidateDrafts) {
        const dedupeKey = material
          ? sha256(`material:${material.version}:${candidate.dedupeKey}`)
          : candidate.dedupeKey;
        const insert = tx.insert(extractionCandidates)
          .values({
            candidateType: "action_item",
            operation: candidate.operation,
            customerGroupId: customer.customerGroupId!,
            sourceVisitId: customerId,
            sourceSummaryId: saved.id,
            targetEntityId: candidate.targetEntityId,
            payloadVersion: candidate.payload.version,
            payloadJson: candidate.payload as unknown as Record<string, unknown>,
            evidenceQuote: candidate.evidenceQuote,
            evidenceStart: candidate.evidenceStart,
            evidenceEnd: candidate.evidenceEnd,
            dedupeKey,
            status: "pending",
            model: LLM_CONFIG.model,
            promptVersion: PROMPT_VERSIONS.visitSummary,
          })
          .onConflictDoNothing({ target: extractionCandidates.dedupeKey });
        if (!history) {
          insert.run();
          continue;
        }
        const recorded = insert.returning({ id: extractionCandidates.id }).get()
          ?? tx.select({ id: extractionCandidates.id }).from(extractionCandidates).where(and(
            eq(extractionCandidates.dedupeKey, dedupeKey),
            eq(extractionCandidates.sourceSummaryId, saved.id),
          )).get();
        if (!recorded) continue;
        const previousSlot = boundSlots.get(recorded.id);
        if (previousSlot) {
          candidateBindings[previousSlot] = null;
          candidateBindings[candidate.snapshotCandidateId] = null;
        } else {
          candidateBindings[candidate.snapshotCandidateId] = recorded.id;
          boundSlots.set(recorded.id, candidate.snapshotCandidateId);
        }
      }
      if (history) {
        insertVisitAnalysisSnapshot(tx, {
          summaryId: saved.id,
          ...history,
          snapshot: { ...history.snapshot, candidateBindings },
        });
        const completed = tx.update(analysisTasks).set({
          status: "done",
          progress: 100,
          step: "done",
          resultId: saved.id,
          errorMsg: null,
          completedAt: new Date(),
          version: sql`${analysisTasks.version} + 1`,
          updatedAt: new Date(),
        }).where(runningTask()).returning({ id: analysisTasks.id }).get();
        if (!completed) throw new Error("整理任务已变化，未保存本次结果");
      }
      return saved;
    }, { behavior: material ? "immediate" : "deferred" });

    if (material || !inserted) return;

    // 7. stale 标记：本组内后续拜访的 current 总结输入已过期
    await markLaterSummariesStale(customer.customerGroupId, currentVisit);

    await updateAnalysisTask(taskId, {
      status: "done",
      progress: 100,
      step: "done",
      resultId: inserted.id,
      completedAt: new Date(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (versioned) {
      // #209 supplies the persistent task/material binding for worker retries. Without
      // it, retrying via the legacy queue would lose the selected version.
      db.update(analysisTasks).set({
        status: "failed",
        progress: 0,
        step: "failed",
        errorMsg: msg,
        completedAt: new Date(),
        version: sql`${analysisTasks.version} + 1`,
        updatedAt: new Date(),
      }).where(runningTask()).run();
      return;
    }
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
    .where(and(ne(customers.source, "deleted"), ne(customers.source, PENDING_VISIT_MATERIALS)));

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

export { locateEvidence };
