import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema";

const DB_PATH = process.env.DATABASE_PATH || "fde_training.db";
const client = new Database(DB_PATH);
const db = drizzle(client, { schema });

import yunhanData from "../src/data/customers/demo-manufacturing.json";
import retailDemoData from "../src/data/customers/demo-retail.json";
import guojinData from "../src/data/customers/demo-services.json";
import wanyaoData from "../src/data/customers/demo-events.json";

const dataMap: Record<string, unknown> = {
  "demo-manufacturing": yunhanData,
  "demo-retail": retailDemoData,
  "demo-services": guojinData,
  "demo-events": wanyaoData,
};

function seed() {
  console.log("Seeding module tables...\n");

  for (const [slug, raw] of Object.entries(dataMap)) {
    const r = raw as Record<string, unknown>;
    console.log(`Processing: ${slug}`);

    const customerRows = db.select().from(schema.customers).all();
    const matched = customerRows.filter(c => c.slug === slug);

    if (matched.length === 0) {
      console.log(`  Customer ${slug} not found, skipping`);
      continue;
    }

    const customerId = matched[0].id;
    console.log(`  Customer ID: ${customerId}`);

    // POC Scenarios
    const pocs = (r.priority_poc_scenarios || []) as Array<Record<string, unknown>>;
    for (const poc of pocs) {
      db.insert(schema.pocScenarios).values({
        customerId,
        name: String(poc.name || ""),
        goal: poc.goal ? String(poc.goal) : null,
        successCriteria: (poc.success_criteria || []) as string[],
        steps: (poc.steps || []) as string[],
        keyPoints: (poc.key_points || []) as string[],
        likelyQuestions: (poc.likely_questions || []) as string[],
      }).run();
    }
    if (pocs.length > 0) console.log(`  Inserted ${pocs.length} POC scenarios`);

    // Pain Points
    const pains = (r.business_pain_points || []) as Array<Record<string, unknown>>;
    for (const pain of pains) {
      const evidence = (pain.evidence || {}) as Record<string, unknown>;
      db.insert(schema.painPoints).values({
        customerId,
        pain: String(pain.pain || ""),
        impact: pain.impact ? String(pain.impact) : null,
        urgency: String(pain.urgency || "medium"),
        evidenceQuote: evidence.quote ? String(evidence.quote) : null,
        evidenceConclusion: evidence.conclusion ? String(evidence.conclusion) : null,
      }).run();
    }
    if (pains.length > 0) console.log(`  Inserted ${pains.length} pain points`);

    // AI Opportunities
    const opps = (r.ai_opportunities || []) as Array<Record<string, unknown>>;
    for (const opp of opps) {
      db.insert(schema.aiOpportunities).values({
        customerId,
        scenario: String(opp.scenario || ""),
        type: String(opp.type || "explicit"),
        priority: String(opp.priority || "P1"),
        value: opp.value ? String(opp.value) : null,
        difficulty: opp.difficulty ? String(opp.difficulty) : null,
        risk: opp.risk ? String(opp.risk) : null,
      }).run();
    }
    if (opps.length > 0) console.log(`  Inserted ${opps.length} AI opportunities`);

    // Talk Tracks
    const tracks = (r.talk_tracks || []) as Array<Record<string, unknown>>;
    for (const tt of tracks) {
      db.insert(schema.talkTracks).values({
        customerId,
        scene: tt.scene ? String(tt.scene) : null,
        script: String(tt.script || ""),
        type: String(tt.type || "value_guidance"),
        intent: tt.intent ? String(tt.intent) : null,
        risk: tt.risk ? String(tt.risk) : null,
      }).run();
    }
    if (tracks.length > 0) console.log(`  Inserted ${tracks.length} talk tracks`);

    // FAQ
    const faqs = (r.faq || []) as Array<Record<string, unknown>>;
    for (const faq of faqs) {
      db.insert(schema.faqItems).values({
        customerId,
        question: String(faq.question || ""),
        answer: String(faq.answer || ""),
        risk: String(faq.risk || "low"),
        needsInternalConfirmation: faq.needs_internal_confirmation ? 1 : 0,
      }).run();
    }
    if (faqs.length > 0) console.log(`  Inserted ${faqs.length} FAQ items`);

    // Risk Items
    const risks = (r.risks || []) as Array<Record<string, unknown>>;
    for (const risk of risks) {
      if (typeof risk === "string") {
        db.insert(schema.riskItems).values({ customerId, risk, level: "medium", category: "general" }).run();
      } else {
        db.insert(schema.riskItems).values({
          customerId,
          risk: String(risk.risk || ""),
          level: String(risk.level || "medium"),
          category: String(risk.category || "general"),
          mitigation: risk.mitigation ? String(risk.mitigation) : null,
        }).run();
      }
    }
    if (risks.length > 0) console.log(`  Inserted ${risks.length} risk items`);

    // Stakeholders
    const stks = (r.stakeholders || []) as Array<Record<string, unknown>>;
    for (const s of stks) {
      const evidence = (s.evidence || {}) as Record<string, unknown>;
      db.insert(schema.stakeholders).values({
        customerId,
        role: String(s.role || ""),
        speaker: s.speaker ? String(s.speaker) : null,
        influence: String(s.influence || "medium"),
        attitude: s.attitude ? String(s.attitude) : null,
        concerns: (s.concerns || []) as string[],
        evidenceQuote: evidence.quote ? String(evidence.quote) : null,
      }).run();
    }
    if (stks.length > 0) console.log(`  Inserted ${stks.length} stakeholders`);

    // Open Questions
    const questions = (r.open_questions || []) as string[];
    for (const q of questions) {
      db.insert(schema.openQuestions).values({ customerId, question: String(q) }).run();
    }
    if (questions.length > 0) console.log(`  Inserted ${questions.length} open questions`);

    console.log("");
  }

  console.log("Seed complete!");
}

seed();
client.close();
