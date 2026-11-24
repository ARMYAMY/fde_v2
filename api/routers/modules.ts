import { z } from "zod";
import { createRouter, protectedQuery } from "../middleware";
import { getDb } from "../queries/connection";
import {
  pocScenarios,
  painPoints,
  aiOpportunities,
  talkTracks,
  faqItems,
  riskItems,
  stakeholders,
  openQuestions,
} from "@db/schema";
import { eq } from "drizzle-orm";
import {
  requireCustomerChildWrite,
  requireCustomerWrite,
} from "../services/customerPolicy";

// ── POC Scenarios Router ────────────────────────────────

export const pocScenarioRouter = createRouter({
  list: protectedQuery
    .query(async () => {
      const db = getDb();
      return db
        .select()
        .from(pocScenarios)
        .orderBy(pocScenarios.name);
    }),

  listByCustomer: protectedQuery
    .input(z.object({ customerId: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db
        .select()
        .from(pocScenarios)
        .where(eq(pocScenarios.customerId, input.customerId))
        .orderBy(pocScenarios.name);
    }),

  create: protectedQuery
    .input(
      z.object({
        customerId: z.number(),
        name: z.string().min(1),
        goal: z.string().optional(),
        successCriteria: z.array(z.string()).optional(),
        steps: z.array(z.string()).optional(),
        keyPoints: z.array(z.string()).optional(),
        likelyQuestions: z.array(z.string()).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerWrite(ctx.user, input.customerId);
      const result = await db.insert(pocScenarios).values({
        customerId: input.customerId,
        name: input.name,
        goal: input.goal || null,
        successCriteria: input.successCriteria || [],
        steps: input.steps || [],
        keyPoints: input.keyPoints || [],
        likelyQuestions: input.likelyQuestions || [],
      });
      return { id: Number(result.lastInsertRowid), success: true };
    }),

  update: protectedQuery
    .input(
      z.object({
        id: z.number(),
        name: z.string().optional(),
        goal: z.string().optional(),
        successCriteria: z.array(z.string()).optional(),
        steps: z.array(z.string()).optional(),
        keyPoints: z.array(z.string()).optional(),
        likelyQuestions: z.array(z.string()).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = {};
      if (updates.name !== undefined) updateData.name = updates.name;
      if (updates.goal !== undefined) updateData.goal = updates.goal;
      if (updates.successCriteria !== undefined) updateData.successCriteria = updates.successCriteria;
      if (updates.steps !== undefined) updateData.steps = updates.steps;
      if (updates.keyPoints !== undefined) updateData.keyPoints = updates.keyPoints;
      if (updates.likelyQuestions !== undefined) updateData.likelyQuestions = updates.likelyQuestions;
      await requireCustomerChildWrite(ctx.user, pocScenarios, id);
      await db.update(pocScenarios).set(updateData).where(eq(pocScenarios.id, id));
      return { success: true };
    }),

  delete: protectedQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerChildWrite(ctx.user, pocScenarios, input.id);
      await db.delete(pocScenarios).where(eq(pocScenarios.id, input.id));
      return { success: true };
    }),
});

// ── Pain Points Router ──────────────────────────────────

export const painPointRouter = createRouter({
  list: protectedQuery
    .query(async () => {
      const db = getDb();
      return db.select().from(painPoints).orderBy(painPoints.id);
    }),

  listByCustomer: protectedQuery
    .input(z.object({ customerId: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db
        .select()
        .from(painPoints)
        .where(eq(painPoints.customerId, input.customerId))
        .orderBy(painPoints.id);
    }),

  create: protectedQuery
    .input(
      z.object({
        customerId: z.number(),
        pain: z.string().min(1),
        impact: z.string().optional(),
        urgency: z.string().optional(),
        evidenceQuote: z.string().optional(),
        evidenceConclusion: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerWrite(ctx.user, input.customerId);
      await db.insert(painPoints).values({
        customerId: input.customerId,
        pain: input.pain,
        impact: input.impact || null,
        urgency: input.urgency || "medium",
        evidenceQuote: input.evidenceQuote || null,
        evidenceConclusion: input.evidenceConclusion || null,
      });
      return { success: true };
    }),

  update: protectedQuery
    .input(
      z.object({
        id: z.number(),
        pain: z.string().optional(),
        impact: z.string().optional(),
        urgency: z.string().optional(),
        evidenceQuote: z.string().optional(),
        evidenceConclusion: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = {};
      if (updates.pain !== undefined) updateData.pain = updates.pain;
      if (updates.impact !== undefined) updateData.impact = updates.impact;
      if (updates.urgency !== undefined) updateData.urgency = updates.urgency;
      if (updates.evidenceQuote !== undefined) updateData.evidenceQuote = updates.evidenceQuote;
      if (updates.evidenceConclusion !== undefined) updateData.evidenceConclusion = updates.evidenceConclusion;
      await requireCustomerChildWrite(ctx.user, painPoints, id);
      await db.update(painPoints).set(updateData).where(eq(painPoints.id, id));
      return { success: true };
    }),

  delete: protectedQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerChildWrite(ctx.user, painPoints, input.id);
      await db.delete(painPoints).where(eq(painPoints.id, input.id));
      return { success: true };
    }),
});

// ── AI Opportunities Router ─────────────────────────────

export const aiOpportunityRouter = createRouter({
  list: protectedQuery
    .query(async () => {
      const db = getDb();
      return db.select().from(aiOpportunities).orderBy(aiOpportunities.priority);
    }),

  listByCustomer: protectedQuery
    .input(z.object({ customerId: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db
        .select()
        .from(aiOpportunities)
        .where(eq(aiOpportunities.customerId, input.customerId))
        .orderBy(aiOpportunities.priority);
    }),

  create: protectedQuery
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
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerWrite(ctx.user, input.customerId);
      await db.insert(aiOpportunities).values({
        customerId: input.customerId,
        scenario: input.scenario,
        type: input.type || "explicit",
        priority: input.priority || "P1",
        value: input.value || null,
        difficulty: input.difficulty || null,
        risk: input.risk || null,
      });
      return { success: true };
    }),

  update: protectedQuery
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
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = {};
      if (updates.scenario !== undefined) updateData.scenario = updates.scenario;
      if (updates.type !== undefined) updateData.type = updates.type;
      if (updates.priority !== undefined) updateData.priority = updates.priority;
      if (updates.value !== undefined) updateData.value = updates.value;
      if (updates.difficulty !== undefined) updateData.difficulty = updates.difficulty;
      if (updates.risk !== undefined) updateData.risk = updates.risk;
      await requireCustomerChildWrite(ctx.user, aiOpportunities, id);
      await db.update(aiOpportunities).set(updateData).where(eq(aiOpportunities.id, id));
      return { success: true };
    }),

  delete: protectedQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerChildWrite(ctx.user, aiOpportunities, input.id);
      await db.delete(aiOpportunities).where(eq(aiOpportunities.id, input.id));
      return { success: true };
    }),
});

// ── Talk Tracks Router ──────────────────────────────────

export const talkTrackRouter = createRouter({
  list: protectedQuery
    .query(async () => {
      const db = getDb();
      return db.select().from(talkTracks).orderBy(talkTracks.id);
    }),

  listByCustomer: protectedQuery
    .input(z.object({ customerId: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db
        .select()
        .from(talkTracks)
        .where(eq(talkTracks.customerId, input.customerId))
        .orderBy(talkTracks.id);
    }),

  create: protectedQuery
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
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerWrite(ctx.user, input.customerId);
      await db.insert(talkTracks).values({
        customerId: input.customerId,
        scene: input.scene || null,
        script: input.script,
        type: input.type || "value_guidance",
        intent: input.intent || null,
        risk: input.risk || null,
      });
      return { success: true };
    }),

  update: protectedQuery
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
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = {};
      if (updates.scene !== undefined) updateData.scene = updates.scene;
      if (updates.script !== undefined) updateData.script = updates.script;
      if (updates.type !== undefined) updateData.type = updates.type;
      if (updates.intent !== undefined) updateData.intent = updates.intent;
      if (updates.risk !== undefined) updateData.risk = updates.risk;
      await requireCustomerChildWrite(ctx.user, talkTracks, id);
      await db.update(talkTracks).set(updateData).where(eq(talkTracks.id, id));
      return { success: true };
    }),

  delete: protectedQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerChildWrite(ctx.user, talkTracks, input.id);
      await db.delete(talkTracks).where(eq(talkTracks.id, input.id));
      return { success: true };
    }),
});

// ── FAQ Items Router ────────────────────────────────────

export const faqItemRouter = createRouter({
  list: protectedQuery
    .query(async () => {
      const db = getDb();
      return db.select().from(faqItems).orderBy(faqItems.id);
    }),

  listByCustomer: protectedQuery
    .input(z.object({ customerId: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db
        .select()
        .from(faqItems)
        .where(eq(faqItems.customerId, input.customerId))
        .orderBy(faqItems.id);
    }),

  create: protectedQuery
    .input(
      z.object({
        customerId: z.number(),
        question: z.string().min(1),
        answer: z.string().min(1),
        risk: z.string().optional(),
        needsInternalConfirmation: z.boolean().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerWrite(ctx.user, input.customerId);
      await db.insert(faqItems).values({
        customerId: input.customerId,
        question: input.question,
        answer: input.answer,
        risk: input.risk || "low",
        needsInternalConfirmation: input.needsInternalConfirmation ? 1 : 0,
      });
      return { success: true };
    }),

  update: protectedQuery
    .input(
      z.object({
        id: z.number(),
        question: z.string().optional(),
        answer: z.string().optional(),
        risk: z.string().optional(),
        needsInternalConfirmation: z.boolean().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = {};
      if (updates.question !== undefined) updateData.question = updates.question;
      if (updates.answer !== undefined) updateData.answer = updates.answer;
      if (updates.risk !== undefined) updateData.risk = updates.risk;
      if (updates.needsInternalConfirmation !== undefined)
        updateData.needsInternalConfirmation = updates.needsInternalConfirmation ? 1 : 0;
      await requireCustomerChildWrite(ctx.user, faqItems, id);
      await db.update(faqItems).set(updateData).where(eq(faqItems.id, id));
      return { success: true };
    }),

  delete: protectedQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerChildWrite(ctx.user, faqItems, input.id);
      await db.delete(faqItems).where(eq(faqItems.id, input.id));
      return { success: true };
    }),
});

// ── Risk Items Router ───────────────────────────────────

export const riskItemRouter = createRouter({
  list: protectedQuery
    .query(async () => {
      const db = getDb();
      return db.select().from(riskItems).orderBy(riskItems.id);
    }),

  listByCustomer: protectedQuery
    .input(z.object({ customerId: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db
        .select()
        .from(riskItems)
        .where(eq(riskItems.customerId, input.customerId))
        .orderBy(riskItems.id);
    }),

  create: protectedQuery
    .input(
      z.object({
        customerId: z.number(),
        risk: z.string().min(1),
        level: z.string().optional(),
        category: z.string().optional(),
        mitigation: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerWrite(ctx.user, input.customerId);
      await db.insert(riskItems).values({
        customerId: input.customerId,
        risk: input.risk,
        level: input.level || "medium",
        category: input.category || "general",
        mitigation: input.mitigation || null,
      });
      return { success: true };
    }),

  update: protectedQuery
    .input(
      z.object({
        id: z.number(),
        risk: z.string().optional(),
        level: z.string().optional(),
        category: z.string().optional(),
        mitigation: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = {};
      if (updates.risk !== undefined) updateData.risk = updates.risk;
      if (updates.level !== undefined) updateData.level = updates.level;
      if (updates.category !== undefined) updateData.category = updates.category;
      if (updates.mitigation !== undefined) updateData.mitigation = updates.mitigation;
      await requireCustomerChildWrite(ctx.user, riskItems, id);
      await db.update(riskItems).set(updateData).where(eq(riskItems.id, id));
      return { success: true };
    }),

  delete: protectedQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerChildWrite(ctx.user, riskItems, input.id);
      await db.delete(riskItems).where(eq(riskItems.id, input.id));
      return { success: true };
    }),
});

// ── Stakeholders Router ─────────────────────────────────

export const stakeholderRouter = createRouter({
  list: protectedQuery
    .query(async () => {
      const db = getDb();
      return db.select().from(stakeholders).orderBy(stakeholders.id);
    }),

  listByCustomer: protectedQuery
    .input(z.object({ customerId: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db
        .select()
        .from(stakeholders)
        .where(eq(stakeholders.customerId, input.customerId))
        .orderBy(stakeholders.id);
    }),

  create: protectedQuery
    .input(
      z.object({
        customerId: z.number(),
        role: z.string().min(1),
        speaker: z.string().optional(),
        influence: z.string().optional(),
        attitude: z.string().optional(),
        concerns: z.array(z.string()).optional(),
        evidenceQuote: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerWrite(ctx.user, input.customerId);
      await db.insert(stakeholders).values({
        customerId: input.customerId,
        role: input.role,
        speaker: input.speaker || null,
        influence: input.influence || "medium",
        attitude: input.attitude || null,
        concerns: input.concerns || [],
        evidenceQuote: input.evidenceQuote || null,
      });
      return { success: true };
    }),

  update: protectedQuery
    .input(
      z.object({
        id: z.number(),
        role: z.string().optional(),
        speaker: z.string().optional(),
        influence: z.string().optional(),
        attitude: z.string().optional(),
        concerns: z.array(z.string()).optional(),
        evidenceQuote: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = {};
      if (updates.role !== undefined) updateData.role = updates.role;
      if (updates.speaker !== undefined) updateData.speaker = updates.speaker;
      if (updates.influence !== undefined) updateData.influence = updates.influence;
      if (updates.attitude !== undefined) updateData.attitude = updates.attitude;
      if (updates.concerns !== undefined) updateData.concerns = updates.concerns;
      if (updates.evidenceQuote !== undefined) updateData.evidenceQuote = updates.evidenceQuote;
      await requireCustomerChildWrite(ctx.user, stakeholders, id);
      await db.update(stakeholders).set(updateData).where(eq(stakeholders.id, id));
      return { success: true };
    }),

  delete: protectedQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerChildWrite(ctx.user, stakeholders, input.id);
      await db.delete(stakeholders).where(eq(stakeholders.id, input.id));
      return { success: true };
    }),
});

// ── Open Questions Router ───────────────────────────────

export const openQuestionRouter = createRouter({
  list: protectedQuery
    .query(async () => {
      const db = getDb();
      return db.select().from(openQuestions).orderBy(openQuestions.id);
    }),

  listByCustomer: protectedQuery
    .input(z.object({ customerId: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db
        .select()
        .from(openQuestions)
        .where(eq(openQuestions.customerId, input.customerId))
        .orderBy(openQuestions.id);
    }),

  create: protectedQuery
    .input(
      z.object({
        customerId: z.number(),
        question: z.string().min(1),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerWrite(ctx.user, input.customerId);
      await db.insert(openQuestions).values({
        customerId: input.customerId,
        question: input.question,
      });
      return { success: true };
    }),

  update: protectedQuery
    .input(
      z.object({
        id: z.number(),
        question: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const { id, ...updates } = input;
      const updateData: Record<string, unknown> = {};
      if (updates.question !== undefined) updateData.question = updates.question;
      await requireCustomerChildWrite(ctx.user, openQuestions, id);
      await db.update(openQuestions).set(updateData).where(eq(openQuestions.id, id));
      return { success: true };
    }),

  delete: protectedQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      await requireCustomerChildWrite(ctx.user, openQuestions, input.id);
      await db.delete(openQuestions).where(eq(openQuestions.id, input.id));
      return { success: true };
    }),
});
