/**
 * api/services/briefService.ts — 拜访前简报生成（v2.1）
 *
 * 数据来源优先级：人工确认内容 > 结构化表数据 > AI 抽取 > AI 推断。
 * "遗留事项"直接读 action_items 表，不由 LLM 猜测。
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "../queries/connection";
import {
  actionItems,
  aiOpportunities,
  analysisTasks,
  customerGroups,
  customers,
  painPoints,
  riskItems,
  stakeholders,
  talkTracks,
  visitBriefs,
  visitSummaries,
} from "@db/schema";
import { PROMPT_VERSIONS, VisitBriefSchema, type VisitBrief } from "@contracts/visitAnalysis";
import { chatJson, LLM_CONFIG } from "../lib/llm";
import { buildBriefPrompt } from "../prompts/visitBrief";
import { handleTaskFailure } from "./analysisTaskLifecycle";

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
  if (patch.status === "done" || patch.status === "failed") data.completedAt = new Date();
  await db.update(analysisTasks).set(data).where(eq(analysisTasks.id, taskId));
}

/** 计算逾期天数（派生状态，不入库） */
function overdueDays(dueDate: string | null): number | null {
  if (!dueDate) return null;
  const due = new Date(dueDate).getTime();
  if (Number.isNaN(due)) return null;
  return Math.floor((Date.now() - due) / 86400000);
}

export async function runVisitBrief(taskId: number): Promise<void> {
  const db = getDb();
  const taskRows = await db.select().from(analysisTasks).where(eq(analysisTasks.id, taskId)).limit(1);
  const task = taskRows[0];
  if (!task || task.type !== "visit_brief" || !task.customerGroupId) return;

  const groupId = task.customerGroupId;

  try {
    await updateTask(taskId, { status: "running", step: "loading", progress: 10 });

    const groupRows = await db
      .select()
      .from(customerGroups)
      .where(eq(customerGroups.id, groupId))
      .limit(1);
    const group = groupRows[0];
    if (!group) throw new Error(`客户分组不存在：${groupId}`);

    // 该分组下全部拜访（按业务时间排序）
    const visits = await db
      .select()
      .from(customers)
      .where(eq(customers.customerGroupId, groupId))
      .orderBy(desc(customers.visitAt), desc(customers.id));

    if (visits.length === 0) throw new Error("该客户还没有任何拜访记录");

    await updateTask(taskId, { step: "gathering", progress: 30 });

    // 最近一次总结（人工确认优先）
    let latestSummaryText: string | null = null;
    for (const v of visits) {
      const sums = await db
        .select()
        .from(visitSummaries)
        .where(and(eq(visitSummaries.customerId, v.id), eq(visitSummaries.isCurrent, 1)))
        .limit(1);
      const s = sums[0];
      if (s && s.status === "done") {
        const snap = (s.summaryJson as { customerSnapshot?: string }).customerSnapshot;
        latestSummaryText = `${s.confirmState === "human_confirmed" ? "【人工确认】" : "【AI生成】"}${
          snap || JSON.stringify(s.summaryJson).slice(0, 500)
        }`;
        break;
      }
    }

    // 聚合各拜访的结构化数据（每类取最近 3 次拜访的数据）
    const recentVisitIds = visits.slice(0, 3).map((v) => v.id);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const gather = async <T>(
      table: any,
      pick: (row: Record<string, unknown>) => T
    ): Promise<T[]> => {
      const out: T[] = [];
      for (const vid of recentVisitIds) {
        const rows = await db.select().from(table).where(eq(table.customerId, vid));
        out.push(...rows.map((r: Record<string, unknown>) => pick(r)));
      }
      return out;
    };

    const stakeholderList = await gather(stakeholders, (r) => ({
      role: String(r.role || ""),
      speaker: (r.speaker as string) || null,
      attitude: (r.attitude as string) || null,
    }));
    const riskList = await gather(riskItems, (r) => ({
      risk: String(r.risk || ""),
      level: String(r.level || "medium"),
    }));
    const painList = await gather(painPoints, (r) => ({
      pain: String(r.pain || ""),
      urgency: String(r.urgency || "medium"),
    }));
    const talkList = await gather(talkTracks, (r) => ({
      scene: (r.scene as string) || null,
      script: String(r.script || ""),
    }));
    const oppList = await gather(aiOpportunities, (r) => ({
      scenario: String(r.scenario || ""),
      priority: String(r.priority || "P1"),
    }));

    // 遗留事项：直接读 action_items（open，逾期派生）
    const openItems = await db
      .select()
      .from(actionItems)
      .where(
        and(
          eq(actionItems.customerGroupId, groupId),
          inArray(actionItems.status, ["open", "in_progress"]),
        ),
      );

    await updateTask(taskId, { step: "generating", progress: 60 });

    const brief = await chatJson(
      buildBriefPrompt({
        customerName: group.name,
        industry: visits[0].industry,
        visitCount: visits.length,
        latestSummary: latestSummaryText,
        stakeholders: stakeholderList,
        risks: riskList,
        painPoints: painList,
        openItems: openItems.map((i) => ({
          content: i.content,
          owner: i.owner,
          dueDate: i.dueDate,
          overdueDays: overdueDays(i.dueDate),
        })),
        talkTracks: talkList,
        opportunities: oppList,
      }),
      VisitBriefSchema,
      { maxAttempts: 2 }
    );

    await updateTask(taskId, { step: "saving", progress: 90 });

    // 简报 = AI 产物 + 后端组装的"承诺分档计数"（准确可追溯）
    const counts = { done: 0, open: 0, overdue: 0, pendingConfirm: 0 };
    const allItems = await db
      .select()
      .from(actionItems)
      .where(eq(actionItems.customerGroupId, groupId));
    for (const i of allItems) {
      if (i.status === "done") counts.done++;
      else if (i.status === "open" || i.status === "in_progress") {
        const od = overdueDays(i.dueDate);
        if (od != null && od > 0) counts.overdue++;
        else counts.open++;
      }
      if (i.proposedStatus) counts.pendingConfirm++;
    }

    const briefWithMeta = {
      ...(brief as VisitBrief),
      openItems: openItems.map((i) => ({
        id: i.id,
        content: i.content,
        owner: i.owner,
        dueDate: i.dueDate,
        overdueDays: overdueDays(i.dueDate),
        proposedStatus: i.proposedStatus,
      })),
      commitmentCounts: counts,
      generatedFor: { groupId, groupName: group.name, visitCount: visits.length },
    };

    await db
      .update(visitBriefs)
      .set({ isCurrent: 0 })
      .where(and(eq(visitBriefs.customerGroupId, groupId), eq(visitBriefs.isCurrent, 1)));

    const versionRows = await db
      .select({ version: visitBriefs.version })
      .from(visitBriefs)
      .where(eq(visitBriefs.customerGroupId, groupId))
      .orderBy(desc(visitBriefs.version))
      .limit(1);

    const inserted = await db
      .insert(visitBriefs)
      .values({
        customerGroupId: groupId,
        version: (versionRows[0]?.version ?? 0) + 1,
        isCurrent: 1,
        briefJson: briefWithMeta as Record<string, unknown>,
        promptVersion: PROMPT_VERSIONS.visitBrief,
        model: LLM_CONFIG.model,
        status: "done",
      })
      .returning({ id: visitBriefs.id });

    await updateTask(taskId, { status: "done", progress: 100, step: "done", resultId: inserted[0].id });
  } catch (err) {
    await handleTaskFailure(taskId, err);
  }
}
