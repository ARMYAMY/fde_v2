import { z } from "zod";
import { createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import { assertUnmaskedChildWrite, createContactPrivacyProjection } from "../application/customer/contactPrivacyProjection";
import {
  aiOpportunities,
  talkTracks,
  faqItems,
  customers,
  customerGroups,
  weeklyProgress,
  milestones,
  riskItems,
  fdeStaffProjects,
  stages,
  customerStageHistory,
  painPoints,
  stakeholders,
  openQuestions,
} from "@db/schema";
import { eq, sql } from "drizzle-orm";
import { PENDING_VISIT_MATERIALS } from "@contracts/visitMaterials";
import {
  customerWriteFlags,
  withCustomerMutation,
  requireCustomerChildWrite,
  requireCustomerWrite,
} from "../services/customerPolicy";

/** FAQ 风险等级只接受枚举值，避免自由文本落库；历史数据读取不受影响。 */
const faqRiskSchema = z.enum(["low", "medium", "high"]);

export const aggregateRouter = createRouter({
  // ── All Scenarios (cross-customer) ──
  listAllScenarios: protectedQuery.query(async ({ ctx }) => {
    const db = getDb();
    const results = await db
      .select({
        id: aiOpportunities.id,
        scenario: aiOpportunities.scenario,
        type: aiOpportunities.type,
        priority: aiOpportunities.priority,
        value: aiOpportunities.value,
        difficulty: aiOpportunities.difficulty,
        risk: aiOpportunities.risk,
        customerId: customers.id,
        customerSlug: customers.slug,
        customerName: customers.name,
        industry: customers.industry,
        creatorId: customers.userId, groupId: customers.customerGroupId,
      })
      .from(aiOpportunities)
      .innerJoin(customers, eq(aiOpportunities.customerId, customers.id))
      .orderBy(aiOpportunities.priority);
    const canEditVisit = customerWriteFlags(ctx.user);
    const privacy = createContactPrivacyProjection();
    return results.map(({ creatorId, groupId, ...row }) => privacy.forVisit(row.customerId, {
      ...row,
      canWrite: canEditVisit(groupId, row.customerName, creatorId),
    }));
  }),

  createScenario: protectedQuery
    .input(
      z.object({
        customerId: z.number(),
        scenario: z.string().min(1),
        type: z.string().optional(),
        priority: z.string().optional(),
        value: z.string().optional(),
        difficulty: z.string().optional(),
        risk: z.string().optional(),
      })
    )
    .mutation(({ input, ctx }) => withCustomerMutation(db => {
      requireCustomerWrite(db, ctx.user, input.customerId);
      db.insert(aiOpportunities).values({
        customerId: input.customerId,
        scenario: input.scenario,
        type: input.type || "explicit",
        priority: input.priority || "P1",
        value: input.value || null,
        difficulty: input.difficulty || null,
        risk: input.risk || null,
      }).run();
      return { success: true };
    })),

  updateScenario: protectedQuery
    .input(
      z.object({
        id: z.number(),
        scenario: z.string().optional(),
        type: z.string().optional(),
        priority: z.string().optional(),
        value: z.string().optional(),
        difficulty: z.string().optional(),
        risk: z.string().optional(),
      })
    )
    .mutation(({ input, ctx }) => withCustomerMutation(db => {
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = {};
      if (updates.scenario !== undefined) updateData.scenario = updates.scenario;
      if (updates.type !== undefined) updateData.type = updates.type;
      if (updates.priority !== undefined) updateData.priority = updates.priority;
      if (updates.value !== undefined) updateData.value = updates.value;
      if (updates.difficulty !== undefined) updateData.difficulty = updates.difficulty;
      if (updates.risk !== undefined) updateData.risk = updates.risk;
      requireCustomerChildWrite(db, ctx.user, aiOpportunities, id);
      assertUnmaskedChildWrite("aiOpportunities", id, updateData);
      db.update(aiOpportunities).set(updateData).where(eq(aiOpportunities.id, id)).run();
      return { success: true };
    })),

  deleteScenario: protectedQuery
    .input(z.object({ id: z.number() }))
    .mutation(({ input, ctx }) => withCustomerMutation(db => {
      requireCustomerChildWrite(db, ctx.user, aiOpportunities, input.id);
      db.delete(aiOpportunities).where(eq(aiOpportunities.id, input.id)).run();
      return { success: true };
    })),

  // ── All Talk Tracks (cross-customer) ──
  listAllTalkTracks: protectedQuery.query(async ({ ctx }) => {
    const db = getDb();
    const results = await db
      .select({
        id: talkTracks.id,
        scene: talkTracks.scene,
        script: talkTracks.script,
        type: talkTracks.type,
        intent: talkTracks.intent,
        risk: talkTracks.risk,
        customerId: customers.id,
        customerSlug: customers.slug,
        customerName: customers.name,
        creatorId: customers.userId, groupId: customers.customerGroupId,
      })
      .from(talkTracks)
      .innerJoin(customers, eq(talkTracks.customerId, customers.id))
      .orderBy(talkTracks.id);
    const canEditVisit = customerWriteFlags(ctx.user);
    const privacy = createContactPrivacyProjection();
    return results.map(({ creatorId, groupId, ...row }) => privacy.forVisit(row.customerId, {
      ...row,
      canWrite: canEditVisit(groupId, row.customerName, creatorId),
    }));
  }),

  createTalkTrack: protectedQuery
    .input(
      z.object({
        customerId: z.number(),
        scene: z.string().optional(),
        script: z.string().min(1),
        type: z.string().optional(),
        intent: z.string().optional(),
        risk: z.string().optional(),
      })
    )
    .mutation(({ input, ctx }) => withCustomerMutation(db => {
      requireCustomerWrite(db, ctx.user, input.customerId);
      db.insert(talkTracks).values({
        customerId: input.customerId,
        scene: input.scene || null,
        script: input.script,
        type: input.type || "value_guidance",
        intent: input.intent || null,
        risk: input.risk || null,
      }).run();
      return { success: true };
    })),

  updateTalkTrack: protectedQuery
    .input(
      z.object({
        id: z.number(),
        scene: z.string().optional(),
        script: z.string().optional(),
        type: z.string().optional(),
        intent: z.string().optional(),
        risk: z.string().optional(),
      })
    )
    .mutation(({ input, ctx }) => withCustomerMutation(db => {
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = {};
      if (updates.scene !== undefined) updateData.scene = updates.scene;
      if (updates.script !== undefined) updateData.script = updates.script;
      if (updates.type !== undefined) updateData.type = updates.type;
      if (updates.intent !== undefined) updateData.intent = updates.intent;
      if (updates.risk !== undefined) updateData.risk = updates.risk;
      requireCustomerChildWrite(db, ctx.user, talkTracks, id);
      assertUnmaskedChildWrite("talkTracks", id, updateData);
      db.update(talkTracks).set(updateData).where(eq(talkTracks.id, id)).run();
      return { success: true };
    })),

  deleteTalkTrack: protectedQuery
    .input(z.object({ id: z.number() }))
    .mutation(({ input, ctx }) => withCustomerMutation(db => {
      requireCustomerChildWrite(db, ctx.user, talkTracks, input.id);
      db.delete(talkTracks).where(eq(talkTracks.id, input.id)).run();
      return { success: true };
    })),

  // ── All FAQ Items (cross-customer) ──
  listAllFaqItems: protectedQuery.query(async ({ ctx }) => {
    const db = getDb();
    const results = await db
      .select({
        id: faqItems.id,
        question: faqItems.question,
        answer: faqItems.answer,
        risk: faqItems.risk,
        needsInternalConfirmation: faqItems.needsInternalConfirmation,
        customerId: customers.id,
        customerSlug: customers.slug,
        customerName: customers.name,
        creatorId: customers.userId, groupId: customers.customerGroupId,
      })
      .from(faqItems)
      .innerJoin(customers, eq(faqItems.customerId, customers.id))
      .orderBy(faqItems.id);
    const canEditVisit = customerWriteFlags(ctx.user);
    const privacy = createContactPrivacyProjection();
    return results.map(({ creatorId, groupId, ...row }) => privacy.forVisit(row.customerId, {
      ...row,
      canWrite: canEditVisit(groupId, row.customerName, creatorId),
    }));
  }),

  createFaqItem: protectedQuery
    .input(
      z.object({
        customerId: z.number(),
        question: z.string().min(1),
        answer: z.string().min(1),
        risk: faqRiskSchema.optional(),
        needsInternalConfirmation: z.boolean().optional(),
      })
    )
    .mutation(({ input, ctx }) => withCustomerMutation(db => {
      requireCustomerWrite(db, ctx.user, input.customerId);
      db.insert(faqItems).values({
        customerId: input.customerId,
        question: input.question,
        answer: input.answer,
        risk: input.risk || "low",
        needsInternalConfirmation: input.needsInternalConfirmation ? 1 : 0,
      }).run();
      return { success: true };
    })),

  updateFaqItem: protectedQuery
    .input(
      z.object({
        id: z.number(),
        question: z.string().optional(),
        answer: z.string().optional(),
        risk: faqRiskSchema.optional(),
        needsInternalConfirmation: z.boolean().optional(),
      })
    )
    .mutation(({ input, ctx }) => withCustomerMutation(db => {
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = {};
      if (updates.question !== undefined) updateData.question = updates.question;
      if (updates.answer !== undefined) updateData.answer = updates.answer;
      if (updates.risk !== undefined) updateData.risk = updates.risk;
      if (updates.needsInternalConfirmation !== undefined)
        updateData.needsInternalConfirmation = updates.needsInternalConfirmation ? 1 : 0;
      requireCustomerChildWrite(db, ctx.user, faqItems, id);
      assertUnmaskedChildWrite("faqItems", id, updateData);
      db.update(faqItems).set(updateData).where(eq(faqItems.id, id)).run();
      return { success: true };
    })),

  deleteFaqItem: protectedQuery
    .input(z.object({ id: z.number() }))
    .mutation(({ input, ctx }) => withCustomerMutation(db => {
      requireCustomerChildWrite(db, ctx.user, faqItems, input.id);
      db.delete(faqItems).where(eq(faqItems.id, input.id)).run();
      return { success: true };
    })),

  // ── Active project progress (for Dashboard) ──
  listActiveProjectProgress: protectedQuery
    .input(z.object({
      weekStart: z.string().optional(),
      businessType: z.enum(["opportunity", "project"]).default("opportunity"),
    }))
    .query(async ({ input, ctx }) => {
      const db = getDb();

      // Determine the week start (Monday)
      let weekStart: string;
      if (input.weekStart) {
        weekStart = input.weekStart;
      } else {
        const d = new Date();
        const day = d.getDay();
        const diff = d.getDate() - day + (day === 0 ? -6 : 1);
        d.setDate(diff);
        d.setHours(0, 0, 0, 0);
        weekStart = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      }

      // 1. Get all stages for mapping
      const allStages = (await db.select().from(stages))
        .filter((stage) => stage.stageType === input.businessType);
      const stageMap = new Map(allStages.map(s => [s.id, s]));

      // 2. 每个稳定客户组只取最新一次拜访，避免把多次拜访误算成多个项目。
      const allGroups = await db.select().from(customerGroups);
      const groupMap = new Map(allGroups.map((group) => [group.id, group]));
      const customerRows = await db.select().from(customers).orderBy(customers.name);
      const latestByGroup = new Map<string, typeof customerRows[number]>();
      const activityTime = (customer: typeof customerRows[number]) =>
        (customer.visitAt ?? customer.updatedAt ?? customer.createdAt)?.getTime() ?? 0;
      for (const customer of customerRows) {
        const key = customer.customerGroupId != null ? `group:${customer.customerGroupId}` : `visit:${customer.id}`;
        const previous = latestByGroup.get(key);
        const pending = customer.source === PENDING_VISIT_MATERIALS;
        const previousPending = previous?.source === PENDING_VISIT_MATERIALS;
        if (!previous || (previousPending && !pending) || (pending === previousPending &&
          (activityTime(customer) > activityTime(previous) ||
            (activityTime(customer) === activityTime(previous) && customer.id > previous.id)))) {
          latestByGroup.set(key, customer);
        }
      }
      const canEditVisit = customerWriteFlags(ctx.user);
      const allCustomers = [...latestByGroup.values()]
        .filter((customer) => {
          if (customer.customerGroupId == null) return input.businessType === "opportunity";
          return groupMap.get(customer.customerGroupId)?.primaryBusinessState === input.businessType;
        })
        .sort((a, b) => a.name.localeCompare(b.name));

      // 3. Get weekly progress for this week
      const progress = await db
        .select()
        .from(weeklyProgress)
        .where(eq(weeklyProgress.weekStart, weekStart));
      const progressMap = new Map(progress.map(p => [p.customerId, p]));

      // 3b. Get last weekly progress time per customer (any week)
      const allProgress = await db
        .select({
          customerId: weeklyProgress.customerId,
          weekStart: weeklyProgress.weekStart,
          updatedAt: weeklyProgress.updatedAt,
        })
        .from(weeklyProgress);
      const lastProgressMap = new Map<number, { weekStart: string; updatedAt: Date | null }>();
      for (const p of allProgress) {
        const prev = lastProgressMap.get(p.customerId);
        // Prefer the latest week_start; break ties by updatedAt
        if (!prev || p.weekStart > prev.weekStart) {
          lastProgressMap.set(p.customerId, { weekStart: p.weekStart, updatedAt: p.updatedAt });
        }
      }

      // 4. Get milestones for all customers
      const allMilestones = await db.select().from(milestones);
      const milestoneMap = new Map<number, typeof allMilestones>();
      const milestoneGroupMap = new Map<number, typeof allMilestones>();
      for (const m of allMilestones) {
        if (!milestoneMap.has(m.customerId)) {
          milestoneMap.set(m.customerId, []);
        }
        milestoneMap.get(m.customerId)!.push(m);
        if (m.customerGroupId != null) {
          if (!milestoneGroupMap.has(m.customerGroupId)) milestoneGroupMap.set(m.customerGroupId, []);
          milestoneGroupMap.get(m.customerGroupId)!.push(m);
        }
      }

      // 5. Get risk items per customer
      const allRisks = await db.select().from(riskItems);
      const riskMap = new Map<number, typeof allRisks>();
      for (const r of allRisks) {
        if (!riskMap.has(r.customerId)) {
          riskMap.set(r.customerId, []);
        }
        riskMap.get(r.customerId)!.push(r);
      }

      // 6. Get staff project counts per customer
      const staffCounts = await db
        .select({
          customerId: fdeStaffProjects.customerId,
          count: sql<number>`count(*)`,
        })
        .from(fdeStaffProjects)
        .where(eq(fdeStaffProjects.status, '进行中'))
        .groupBy(fdeStaffProjects.customerId);
      const staffCountMap = new Map(staffCounts.map(s => [s.customerId, s.count]));

      // 7. Get last stage change time per customer
      const allStageHistory = await db.select().from(customerStageHistory);
      const lastStageChangeMap = new Map<number, Date | null>();
      for (const h of allStageHistory) {
        const prev = lastStageChangeMap.get(h.customerId);
        const cur = h.changedAt;
        if (prev === undefined || (cur && prev && cur > prev) || (cur && !prev)) {
          lastStageChangeMap.set(h.customerId, cur);
        }
      }

      // Build result: one entry per customer (project = customer)
      const privacy = createContactPrivacyProjection();
      const results = allCustomers.map(c => {
        const stage = c.stageId ? stageMap.get(c.stageId) : null;
        const wp = progressMap.get(c.id) || null;
        const ms = c.customerGroupId != null
          ? (milestoneGroupMap.get(c.customerGroupId) || [])
          : (milestoneMap.get(c.id) || []);
        const rs = riskMap.get(c.id) || [];
        const sc = staffCountMap.get(c.id) || 0;

        // Find next upcoming milestone
        const upcomingMilestones = ms
          .filter(m => m.status !== 'done')
          .sort((a, b) => {
            if (a.status === 'overdue' && b.status !== 'overdue') return -1;
            if (a.status !== 'overdue' && b.status === 'overdue') return 1;
            return a.date.localeCompare(b.date);
          });
        const nextMilestone = upcomingMilestones[0] || null;

        // Find highest risk
        const sortedRisks = [...rs].sort((a, b) => {
          const order: Record<string, number> = { high: 0, medium: 1, low: 2 };
          return (order[a.level] ?? 3) - (order[b.level] ?? 3);
        });
        const topRisk = sortedRisks[0] || null;

        // Compute last activity time (stage change / weekly progress / customer update)
        const lp = lastProgressMap.get(c.id);
        const ls = lastStageChangeMap.get(c.id);
        const candidates: Array<{ ts: number; kind: string }> = [];
        if (lp?.updatedAt) candidates.push({ ts: new Date(lp.updatedAt).getTime(), kind: 'progress' });
        if (ls) candidates.push({ ts: new Date(ls).getTime(), kind: 'stage' });
        if (c.updatedAt) candidates.push({ ts: new Date(c.updatedAt).getTime(), kind: 'customer' });
        candidates.sort((a, b) => b.ts - a.ts);
        const lastActivity = candidates[0] || null;

        return privacy.forVisit(c.id, {
          customerId: c.id,
          customerGroupId: c.customerGroupId,
          canWrite: canEditVisit(c.customerGroupId, c.name, c.userId),
          businessState: c.customerGroupId != null
            ? groupMap.get(c.customerGroupId)?.primaryBusinessState ?? "opportunity"
            : "opportunity",
          customerName: c.name,
          customerSlug: c.slug,
          industry: c.industry,
          stageId: c.stageId,
          stageName: stage?.name || '未分类',
          stageColor: stage?.color || '#94a3b8',
          summary: c.summary,
          staffCount: sc,
          hasWeeklyProgress: !!wp,
          lastProgressWeek: lp?.weekStart || null,
          lastActivityAt: lastActivity ? new Date(lastActivity.ts).toISOString() : null,
          lastActivityKind: lastActivity?.kind || null,
          weeklyProgress: wp ? {
            customerDynamic: wp.customerDynamic,
            ourAction: wp.ourAction,
            nextPlan: wp.nextPlan,
          } : null,
          nextMilestone: nextMilestone ? {
            title: nextMilestone.title,
            date: nextMilestone.date,
            status: nextMilestone.status,
          } : null,
          topRisk: topRisk ? {
            risk: topRisk.risk,
            level: topRisk.level,
            category: topRisk.category,
            mitigation: topRisk.mitigation,
          } : null,
          milestoneCount: ms.length,
          riskCount: rs.length,
        });
      });

      return { weekStart, projects: results };
    }),

  // ── Global search across customers and modules ──
  globalSearch: protectedQuery
    .input(z.object({ query: z.string().min(1).max(200) }))
    .query(async ({ input }) => {
      const db = getDb();
      const q = input.query.trim();
      if (!q) return { results: [] };

      const pattern = `%${q}%`;
      const LIMIT = 20;

      // Customers by name / industry / summary
      const matchedCustomers = await db
        .select({
          id: customers.id,
          name: customers.name,
          industry: customers.industry,
          summary: customers.summary,
        })
        .from(customers)
        .where(sql`(${customers.name} LIKE ${pattern} OR ${customers.industry} LIKE ${pattern} OR ${customers.summary} LIKE ${pattern})`)
        .limit(LIMIT);

      // Scenarios (AI opportunities)
      const matchedScenarios = await db
        .select({
          id: aiOpportunities.id,
          scenario: aiOpportunities.scenario,
          value: aiOpportunities.value,
          customerId: customers.id,
          customerName: customers.name,
        })
        .from(aiOpportunities)
        .innerJoin(customers, eq(aiOpportunities.customerId, customers.id))
        .where(sql`(${aiOpportunities.scenario} LIKE ${pattern} OR ${aiOpportunities.value} LIKE ${pattern})`)
        .limit(LIMIT);

      // FAQ
      const matchedFaq = await db
        .select({
          id: faqItems.id,
          question: faqItems.question,
          answer: faqItems.answer,
          customerId: customers.id,
          customerName: customers.name,
        })
        .from(faqItems)
        .innerJoin(customers, eq(faqItems.customerId, customers.id))
        .where(sql`(${faqItems.question} LIKE ${pattern} OR ${faqItems.answer} LIKE ${pattern})`)
        .limit(LIMIT);

      // Talk tracks
      const matchedTalkTracks = await db
        .select({
          id: talkTracks.id,
          scene: talkTracks.scene,
          script: talkTracks.script,
          customerId: customers.id,
          customerName: customers.name,
        })
        .from(talkTracks)
        .innerJoin(customers, eq(talkTracks.customerId, customers.id))
        .where(sql`(${talkTracks.scene} LIKE ${pattern} OR ${talkTracks.script} LIKE ${pattern})`)
        .limit(LIMIT);

      // Risks
      const matchedRisks = await db
        .select({
          id: riskItems.id,
          risk: riskItems.risk,
          level: riskItems.level,
          customerId: customers.id,
          customerName: customers.name,
        })
        .from(riskItems)
        .innerJoin(customers, eq(riskItems.customerId, customers.id))
        .where(sql`${riskItems.risk} LIKE ${pattern}`)
        .limit(LIMIT);

      // Pain points
      const matchedPains = await db
        .select({
          id: painPoints.id,
          pain: painPoints.pain,
          impact: painPoints.impact,
          customerId: customers.id,
          customerName: customers.name,
        })
        .from(painPoints)
        .innerJoin(customers, eq(painPoints.customerId, customers.id))
        .where(sql`(${painPoints.pain} LIKE ${pattern} OR ${painPoints.impact} LIKE ${pattern})`)
        .limit(LIMIT);

      // Evidence (stakeholder quotes + pain point evidence)
      const matchedStakeholders = await db
        .select({
          id: stakeholders.id,
          role: stakeholders.role,
          speaker: stakeholders.speaker,
          evidenceQuote: stakeholders.evidenceQuote,
          customerId: customers.id,
          customerName: customers.name,
        })
        .from(stakeholders)
        .innerJoin(customers, eq(stakeholders.customerId, customers.id))
        .where(sql`(${stakeholders.speaker} LIKE ${pattern} OR ${stakeholders.role} LIKE ${pattern} OR ${stakeholders.evidenceQuote} LIKE ${pattern})`)
        .limit(LIMIT);

      // Open questions
      const matchedQuestions = await db
        .select({
          id: openQuestions.id,
          question: openQuestions.question,
          customerId: customers.id,
          customerName: customers.name,
        })
        .from(openQuestions)
        .innerJoin(customers, eq(openQuestions.customerId, customers.id))
        .where(sql`${openQuestions.question} LIKE ${pattern}`)
        .limit(LIMIT);

      const privacy = createContactPrivacyProjection();
      const results = [
        ...matchedCustomers.map(c => privacy.forVisit(c.id, c)).map(c => ({
          type: 'customer' as const,
          title: c.name,
          content: c.summary || '',
          customerId: c.name, // use customer NAME for navigation (detail page looks up by name)
          customerName: c.name,
          extra: c.industry || '',
        })),
        ...matchedScenarios.map(s => privacy.forVisit(s.customerId, s)).map(s => ({
          type: 'scenario' as const,
          title: s.scenario,
          content: s.value || '',
          customerId: s.customerName,
          customerName: s.customerName,
          extra: '',
        })),
        ...matchedFaq.map(f => privacy.forVisit(f.customerId, f)).map(f => ({
          type: 'faq' as const,
          title: f.question,
          content: f.answer,
          customerId: f.customerName,
          customerName: f.customerName,
          extra: '',
        })),
        ...matchedTalkTracks.map(t => privacy.forVisit(t.customerId, t)).map(t => ({
          type: 'talk_track' as const,
          title: t.scene || '话术',
          content: t.script,
          customerId: t.customerName,
          customerName: t.customerName,
          extra: '',
        })),
        ...matchedRisks.map(r => privacy.forVisit(r.customerId, r)).map(r => ({
          type: 'risk' as const,
          title: r.risk,
          content: '',
          customerId: r.customerName,
          customerName: r.customerName,
          extra: r.level === 'high' ? '高风险' : r.level === 'medium' ? '中风险' : r.level === 'low' ? '低风险' : '',
        })),
        ...matchedPains.map(p => privacy.forVisit(p.customerId, p)).map(p => ({
          type: 'pain_point' as const,
          title: p.pain,
          content: p.impact || '',
          customerId: p.customerName,
          customerName: p.customerName,
          extra: '',
        })),
        ...matchedStakeholders.map(s => privacy.forVisit(s.customerId, s)).map(s => ({
          type: 'evidence' as const,
          title: s.speaker ? `${s.speaker}（${s.role}）` : s.role,
          content: s.evidenceQuote || '',
          customerId: s.customerName,
          customerName: s.customerName,
          extra: '',
        })),
        ...matchedQuestions.map(qq => privacy.forVisit(qq.customerId, qq)).map(qq => ({
          type: 'faq' as const,
          title: qq.question,
          content: '',
          customerId: qq.customerName,
          customerName: qq.customerName,
          extra: '待确认问题',
        })),
      ];

      return { results };
    }),
});
