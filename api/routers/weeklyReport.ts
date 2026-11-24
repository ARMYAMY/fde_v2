import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, protectedQuery } from "../middleware";
import {
  isFutureWeekStart,
  isMondayWeekStart,
  parseWeekStart,
  weekStartEpochMs,
} from "@contracts/week";
import { getDb } from "../queries/connection";
import {
  weeklyReports,
  weeklyProgress,
  milestones,
  customers,
  talkTracks,
  riskItems,
  openQuestions,
  fdeStaffProjects,
  stages,
  customerGroups,
} from "@db/schema";
import { eq, and, sql } from "drizzle-orm";

// ── Types ────────────────────────────────────────────────

export interface AggregatedWeekData {
  weekStart: string;
  customers: Array<{
    id: number;
    name: string;
    industry: string | null;
    stageName: string | null;
    stageColor: string | null;
    summary: string | null;
    visitNumber: number | null;
    visitPurpose: string | null;
    includeReasons: Array<'new_visit' | 'has_progress'>;
    weeklyProgress: {
      customerDynamic: string | null;
      ourAction: string | null;
      nextPlan: string | null;
    } | null;
    milestones: Array<{
      title: string;
      date: string;
      status: string;
      note: string | null;
    }>;
    risks: Array<{
      risk: string;
      level: string;
      category: string;
      mitigation: string | null;
    }>;
    openQuestions: Array<{ question: string }>;
    staffCount: number;
  }>;
  newTalkTracks: Array<{
    scene: string | null;
    script: string;
    type: string;
    customerName: string;
  }>;
  totalCustomers: number;
  totalStaff: number;
  // Coverage stats for the selection scope
  newVisitCount: number;
  progressCount: number;
  selectionMode: 'scoped' | 'all';
}

// ── Week validation ──────────────────────────────────────

/**
 * 周报周期统一为北京时间周一 00:00 起算。
 * 未来周（周期起始日晚于当前周起始日）没有任何实际进展数据，禁止生成；
 * 当前周与历史周保持原有可用行为。
 */
function assertWeekStartGeneratable(weekStart: string, now = new Date()): void {
  if (!parseWeekStart(weekStart)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "周起始日期格式无效，应为 YYYY-MM-DD",
    });
  }
  if (!isMondayWeekStart(weekStart)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "周报周期必须以周一为起点",
    });
  }
  if (isFutureWeekStart(weekStart, now)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "该周期尚未开始，暂不可生成",
    });
  }
}

// ── Router ───────────────────────────────────────────────

export const weeklyReportRouter = createRouter({
  // ── Aggregate data for a given week ──────────────
  aggregateData: protectedQuery
    .input(z.object({
      weekStart: z.string(),
      includeAll: z.boolean().optional(), // fallback: use all customers when scoped set is empty
    }))
    .query(async ({ input }) => {
      assertWeekStartGeneratable(input.weekStart);
      return await aggregateWeekData(input.weekStart, input.includeAll ?? false);
    }),

  // ── Save generated report ────────────────────────
  save: protectedQuery
    .input(z.object({
      weekStart: z.string(),
      title: z.string().optional(),
      content: z.record(z.string(), z.unknown()),
      rawContent: z.record(z.string(), z.unknown()).optional(),
      aggregatedData: z.record(z.string(), z.unknown()).optional(),
      createdBy: z.number().int().optional(),
    }))
    .mutation(async ({ input }) => {
      // 先校验周期，避免未来周在删除旧周报之后才被拒绝。
      assertWeekStartGeneratable(input.weekStart);

      const db = getDb();

      // Delete existing report for this week (regeneration)
      await db.delete(weeklyReports).where(eq(weeklyReports.weekStart, input.weekStart));

      const result = await db.insert(weeklyReports).values({
        weekStart: input.weekStart,
        title: input.title || `团队周报 (${input.weekStart})`,
        content: input.content,
        rawContent: input.rawContent || input.content,
        aggregatedData: input.aggregatedData || null,
        status: 'draft',
        createdBy: input.createdBy || null,
      }).returning({ id: weeklyReports.id });

      return { success: true, id: result[0].id };
    }),

  // ── Get report by week ───────────────────────────
  getByWeek: protectedQuery
    .input(z.object({ weekStart: z.string() }))
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db
        .select()
        .from(weeklyReports)
        .where(eq(weeklyReports.weekStart, input.weekStart))
        .limit(1);
      return result[0] || null;
    }),

  // ── Update report content (manual edits) ─────────
  update: protectedQuery
    .input(z.object({
      id: z.number().int(),
      content: z.record(z.string(), z.unknown()),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db
        .update(weeklyReports)
        .set({
          content: input.content,
          updatedAt: new Date(),
        })
        .where(eq(weeklyReports.id, input.id));
      return { success: true };
    }),

  // ── Update single section (after regeneration) ──
  updateSection: protectedQuery
    .input(z.object({
      id: z.number().int(),
      sectionKey: z.string(),
      sectionData: z.unknown(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const report = await db
        .select()
        .from(weeklyReports)
        .where(eq(weeklyReports.id, input.id))
        .limit(1);

      if (report.length === 0) {
        throw new Error('周报不存在');
      }

      const currentContent = report[0].content as Record<string, unknown>;
      const updatedContent = {
        ...currentContent,
        [input.sectionKey]: input.sectionData,
      };

      await db
        .update(weeklyReports)
        .set({
          content: updatedContent,
          updatedAt: new Date(),
        })
        .where(eq(weeklyReports.id, input.id));

      return { success: true, content: updatedContent };
    }),

  // ── Delete report ────────────────────────────────
  delete: protectedQuery
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.delete(weeklyReports).where(eq(weeklyReports.id, input.id));
      return { success: true };
    }),
});

// ── Internal: aggregate week data ────────────────────────

async function aggregateWeekData(weekStart: string, includeAll = false): Promise<AggregatedWeekData> {
  const db = getDb();

  // Week boundaries (unix seconds). The week starts at Monday 00:00 Beijing
  // time (UTC+8), independent of the server process timezone.
  const weekStartMs = weekStartEpochMs(weekStart);
  if (weekStartMs === null) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "周起始日期格式无效，应为 YYYY-MM-DD" });
  }
  const weekEndMs = weekStartMs + 7 * 24 * 60 * 60 * 1000;
  const weekStartTs = Math.floor(weekStartMs / 1000);
  const weekEndTs = Math.floor(weekEndMs / 1000);

  // 1. Get all stages for mapping
  const allStages = await db.select().from(stages);
  const stageMap = new Map(allStages.map(s => [s.id, s]));

  // 2. Get all visits and stable customer-group display names
  const allCustomers = await db.select().from(customers).orderBy(customers.name);
  const allCustomerGroups = await db.select().from(customerGroups);
  const customerGroupMap = new Map(allCustomerGroups.map((group) => [group.id, group]));

  // 3. Get weekly progress for this week
  const progress = await db
    .select()
    .from(weeklyProgress)
    .where(eq(weeklyProgress.weekStart, weekStart));
  const progressMap = new Map(progress.map(p => [p.customerId, p]));

  // 3b. Scope selection: customer groups with a business visit_at in this week
  // OR with weekly progress this week.
  // Multiple visits of the same customer collapse into one entry (latest wins).
  const newVisitIdSet = new Set<number>();
  for (const c of allCustomers) {
    const visitTs = c.visitAt ? Math.floor(c.visitAt.getTime() / 1000) : 0;
    if (visitTs >= weekStartTs && visitTs < weekEndTs) {
      newVisitIdSet.add(c.id);
    }
  }

  // Group by stable customer_group_id. Legacy rows without a group stay
  // independent instead of all collapsing into a single null bucket.
  const byGroup = new Map<string, typeof allCustomers>();
  for (const c of allCustomers) {
    const key = c.customerGroupId == null ? `visit:${c.id}` : `group:${c.customerGroupId}`;
    if (!byGroup.has(key)) byGroup.set(key, []);
    byGroup.get(key)!.push(c);
  }

  type SelectedCustomer = (typeof allCustomers)[number];
  const selected: Array<{ record: SelectedCustomer; reasons: Array<'new_visit' | 'has_progress'> }> = [];

  for (const [, visits] of byGroup) {
    // Sort newest business visit first; ID is a deterministic tie-breaker.
    visits.sort((a, b) => {
      const tA = (a.visitAt ?? a.createdAt ?? new Date(0)).getTime();
      const tB = (b.visitAt ?? b.createdAt ?? new Date(0)).getTime();
      return tB - tA || b.id - a.id;
    });
    const newest = visits[0];

    const reasons: Array<'new_visit' | 'has_progress'> = [];
    if (visits.some(v => newVisitIdSet.has(v.id))) reasons.push('new_visit');
    if (visits.some(v => progressMap.has(v.id))) reasons.push('has_progress');

    if (includeAll || reasons.length > 0) {
      // Prefer the visit record that has this week's progress; otherwise newest
      const withProgress = visits.find(v => progressMap.has(v.id));
      const record = withProgress || newest;
      selected.push({ record, reasons });
    }
  }

  const selectionMode: 'scoped' | 'all' = includeAll ? 'all' : 'scoped';
  const newVisitCount = selected.filter(s => s.reasons.includes('new_visit')).length;
  const progressCount = selected.filter(s => s.reasons.includes('has_progress')).length;
  const selectedRecords = selected.map(s => s.record);

  // 4. Get milestones for all customers
  const allMilestones = await db.select().from(milestones);
  const milestoneMap = new Map<number, typeof allMilestones>();
  for (const m of allMilestones) {
    if (!milestoneMap.has(m.customerId)) {
      milestoneMap.set(m.customerId, []);
    }
    milestoneMap.get(m.customerId)!.push(m);
  }

  // 5. Get risk items
  const allRisks = await db.select().from(riskItems);
  const riskMap = new Map<number, typeof allRisks>();
  for (const r of allRisks) {
    if (!riskMap.has(r.customerId)) {
      riskMap.set(r.customerId, []);
    }
    riskMap.get(r.customerId)!.push(r);
  }

  // 6. Get open questions
  const allQuestions = await db.select().from(openQuestions);
  const questionMap = new Map<number, typeof allQuestions>();
  for (const q of allQuestions) {
    if (!questionMap.has(q.customerId)) {
      questionMap.set(q.customerId, []);
    }
    questionMap.get(q.customerId)!.push(q);
  }

  // 7. Get staff project counts per customer
  const staffCounts = await db
    .select({
      customerId: fdeStaffProjects.customerId,
      count: sql<number>`count(*)`,
    })
    .from(fdeStaffProjects)
    .where(eq(fdeStaffProjects.status, '进行中'))
    .groupBy(fdeStaffProjects.customerId);
  const staffCountMap = new Map(staffCounts.map(s => [s.customerId, s.count]));

  // 8. Get new talk tracks created this week
  const newTalkTracksRaw = await db
    .select({
      id: talkTracks.id,
      scene: talkTracks.scene,
      script: talkTracks.script,
      type: talkTracks.type,
      customerId: talkTracks.customerId,
      customerName: customers.name,
      createdAt: talkTracks.createdAt,
    })
    .from(talkTracks)
    .innerJoin(customers, eq(talkTracks.customerId, customers.id))
    .where(and(
      sql`${talkTracks.createdAt} >= ${weekStartTs}`,
      sql`${talkTracks.createdAt} < ${weekEndTs}`
    ));

  const reasonsById = new Map(selected.map(s => [s.record.id, s.reasons]));

  const customerList = selectedRecords.map(c => {
    const stage = c.stageId ? stageMap.get(c.stageId) : null;
    const wp = progressMap.get(c.id) || null;
    const ms = milestoneMap.get(c.id) || [];
    const rs = riskMap.get(c.id) || [];
    const qs = questionMap.get(c.id) || [];
    const sc = staffCountMap.get(c.id) || 0;

    return {
      id: c.id,
      name: c.customerGroupId == null
        ? c.name
        : customerGroupMap.get(c.customerGroupId)?.name ?? c.name,
      industry: c.industry,
      stageName: stage?.name || null,
      stageColor: stage?.color || null,
      summary: c.summary,
      visitNumber: c.visitNumber,
      visitPurpose: c.visitPurpose,
      includeReasons: reasonsById.get(c.id) || [],
      weeklyProgress: wp ? {
        customerDynamic: wp.customerDynamic,
        ourAction: wp.ourAction,
        nextPlan: wp.nextPlan,
        blockers: wp.blockers,
        resolution: wp.resolution,
      } : null,
      milestones: ms.map(m => ({
        title: m.title,
        date: m.date,
        status: m.status,
        note: m.note,
      })),
      risks: rs.map(r => ({
        risk: r.risk,
        level: r.level,
        category: r.category,
        mitigation: r.mitigation,
      })),
      openQuestions: qs.map(q => ({ question: q.question })),
      staffCount: sc,
    };
  });

  const totalStaffResult = await db
    .select({ count: sql<number>`count(distinct ${fdeStaffProjects.staffId})` })
    .from(fdeStaffProjects)
    .where(eq(fdeStaffProjects.status, '进行中'));

  return {
    weekStart,
    customers: customerList,
    newTalkTracks: newTalkTracksRaw.map(t => ({
      scene: t.scene,
      script: t.script,
      type: t.type,
      customerName: t.customerName,
    })),
    totalCustomers: customerList.length,
    totalStaff: totalStaffResult[0]?.count || 0,
    newVisitCount,
    progressCount,
    selectionMode,
  };
}
