import { relations } from "drizzle-orm";
import {
  customers,
  pocScenarios,
  painPoints,
  aiOpportunities,
  talkTracks,
  faqItems,
  riskItems,
  stakeholders,
  openQuestions,
  stages,
  customerStageHistory,
  weeklyProgress,
  milestones,
} from "./schema";

export const customersRelations = relations(customers, ({ many }) => ({
  pocScenarios: many(pocScenarios),
  painPoints: many(painPoints),
  aiOpportunities: many(aiOpportunities),
  talkTracks: many(talkTracks),
  faqItems: many(faqItems),
  riskItems: many(riskItems),
  stakeholders: many(stakeholders),
  openQuestions: many(openQuestions),
}));

export const pocScenariosRelations = relations(pocScenarios, ({ one }) => ({
  customer: one(customers, {
    fields: [pocScenarios.customerId],
    references: [customers.id],
  }),
}));

export const painPointsRelations = relations(painPoints, ({ one }) => ({
  customer: one(customers, {
    fields: [painPoints.customerId],
    references: [customers.id],
  }),
}));

export const aiOpportunitiesRelations = relations(aiOpportunities, ({ one }) => ({
  customer: one(customers, {
    fields: [aiOpportunities.customerId],
    references: [customers.id],
  }),
}));

export const talkTracksRelations = relations(talkTracks, ({ one }) => ({
  customer: one(customers, {
    fields: [talkTracks.customerId],
    references: [customers.id],
  }),
}));

export const faqItemsRelations = relations(faqItems, ({ one }) => ({
  customer: one(customers, {
    fields: [faqItems.customerId],
    references: [customers.id],
  }),
}));

export const riskItemsRelations = relations(riskItems, ({ one }) => ({
  customer: one(customers, {
    fields: [riskItems.customerId],
    references: [customers.id],
  }),
}));

export const stakeholdersRelations = relations(stakeholders, ({ one }) => ({
  customer: one(customers, {
    fields: [stakeholders.customerId],
    references: [customers.id],
  }),
}));

export const openQuestionsRelations = relations(openQuestions, ({ one }) => ({
  customer: one(customers, {
    fields: [openQuestions.customerId],
    references: [customers.id],
  }),
}));

export const stagesRelations = relations(stages, ({ many }) => ({
  customers: many(customers),
}));

export const customerStageHistoryRelations = relations(customerStageHistory, ({ one }) => ({
  customer: one(customers, {
    fields: [customerStageHistory.customerId],
    references: [customers.id],
  }),
}));

export const weeklyProgressRelations = relations(weeklyProgress, ({ one }) => ({
  customer: one(customers, {
    fields: [weeklyProgress.customerId],
    references: [customers.id],
  }),
}));

export const milestonesRelations = relations(milestones, ({ one }) => ({
  customer: one(customers, {
    fields: [milestones.customerId],
    references: [customers.id],
  }),
}));
