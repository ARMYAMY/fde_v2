import { getDb } from "../../../api/queries/connection";
import type { PackInput } from "@contracts/knowledgePack";
import type { ProjectWriteTransaction } from "../../../api/repositories/projectWriteRepository";
import { customers, pocScenarios, painPoints, aiOpportunities, talkTracks, faqItems, riskItems, stakeholders, openQuestions, transcripts, analysisTasks } from "@db/schema";

export function insertVisit(db: ProjectWriteTransaction, actor: {id:number; displayName?:string|null; username:string}, input: PackInput, customerGroupId: number|null, analyze: boolean) {
      // Build meeting context from visit number + purpose
      const meetingContextParts: string[] = [];
      if (input.visitNumber) {
        meetingContextParts.push(`第${input.visitNumber}次拜访`);
      }
      if (input.visitPurpose?.trim()) {
        meetingContextParts.push(input.visitPurpose.trim());
      }
      const meetingContext = meetingContextParts.join(' - ') || input.meetingContext || null;

      // 1. Insert customer
      const result = db.insert(customers).values({
        slug: input.slug,
        name: input.name,
        industry: input.industry || "未知行业",
        summary: input.summary || "",
        data: input.data,
        source: "upload",
        userId: actor.id,
        createdByName: actor.displayName || actor.username,
        meetingContext: meetingContext,
        visitNumber: input.visitNumber || null,
        visitPurpose: input.visitPurpose || null,
        visitAt: input.visitAt ? new Date(input.visitAt * 1000) : new Date(),
        customerGroupId,
      }).returning({ id: customers.id }).all();

      const customerId = result[0].id;
      const d = input.data;

      // Helper: extract string[] from data field
      const strArr = (v: unknown): string[] => {
        if (Array.isArray(v)) return v.filter((i): i is string => typeof i === "string");
        return [];
      };

      // Helper: extract array of objects from data field
      const objArr = (v: unknown): Array<Record<string, unknown>> => {
        if (Array.isArray(v)) return v.filter((i): i is Record<string, unknown> => typeof i === "object" && i !== null);
        return [];
      };

      // 2. Insert POC Scenarios
      const pocList = objArr(d.priority_poc_scenarios);
      if (pocList.length > 0) {
        for (const poc of pocList) {
          db.insert(pocScenarios).values({
            customerId,
            name: String(poc.name || ""),
            goal: poc.goal ? String(poc.goal) : null,
            successCriteria: strArr(poc.success_criteria),
            steps: strArr(poc.steps),
            keyPoints: strArr(poc.key_points),
            likelyQuestions: strArr(poc.likely_questions),
          }).run();
        }
      }

      // 3. Insert Pain Points
      const painList = objArr(d.business_pain_points);
      if (painList.length > 0) {
        for (const pain of painList) {
          const evidence = pain.evidence as Record<string, unknown> | undefined;
          db.insert(painPoints).values({
            customerId,
            pain: String(pain.pain || ""),
            impact: pain.impact ? String(pain.impact) : null,
            urgency: String(pain.urgency || "medium"),
            evidenceQuote: evidence?.quote ? String(evidence.quote) : null,
            evidenceConclusion: evidence?.conclusion ? String(evidence.conclusion) : null,
          }).run();
        }
      }

      // 4. Insert AI Opportunities
      const oppList = objArr(d.ai_opportunities);
      if (oppList.length > 0) {
        for (const opp of oppList) {
          db.insert(aiOpportunities).values({
            customerId,
            scenario: String(opp.scenario || ""),
            type: String(opp.type || "explicit"),
            priority: String(opp.priority || "P1"),
            value: opp.value ? String(opp.value) : null,
            difficulty: opp.difficulty ? String(opp.difficulty) : null,
            risk: opp.risk ? String(opp.risk) : null,
          }).run();
        }
      }

      // 5. Insert Talk Tracks
      const talkList = objArr(d.talk_tracks);
      if (talkList.length > 0) {
        for (const talk of talkList) {
          db.insert(talkTracks).values({
            customerId,
            scene: talk.scene ? String(talk.scene) : null,
            script: String(talk.script || ""),
            type: String(talk.type || "value_guidance"),
            intent: talk.intent ? String(talk.intent) : null,
            risk: talk.risk ? String(talk.risk) : null,
          }).run();
        }
      }

      // 6. Insert FAQ Items
      const faqList = objArr(d.faq);
      if (faqList.length > 0) {
        for (const faq of faqList) {
          db.insert(faqItems).values({
            customerId,
            question: String(faq.question || ""),
            answer: String(faq.answer || ""),
            risk: String(faq.risk || "low"),
            needsInternalConfirmation: faq.needs_internal_confirmation === true ? 1 : 0,
          }).run();
        }
      }

      // 7. Insert Risk Items
      const riskList = objArr(d.risks);
      if (riskList.length > 0) {
        for (const risk of riskList) {
          db.insert(riskItems).values({
            customerId,
            risk: String(risk.risk || ""),
            level: String(risk.level || "medium"),
            category: String(risk.category || "general"),
            mitigation: risk.mitigation ? String(risk.mitigation) : null,
          }).run();
        }
      }

      // 8. Insert Stakeholders
      const stkList = objArr(d.stakeholders);
      if (stkList.length > 0) {
        for (const stk of stkList) {
          const evidence = stk.evidence as Record<string, unknown> | undefined;
          db.insert(stakeholders).values({
            customerId,
            role: String(stk.role || ""),
            speaker: stk.speaker ? String(stk.speaker) : null,
            influence: String(stk.influence || "medium"),
            attitude: stk.attitude ? String(stk.attitude) : null,
            concerns: strArr(stk.concerns),
            evidenceQuote: evidence?.quote ? String(evidence.quote) : null,
          }).run();
        }
      }

      // 9. Insert Open Questions
      // Handle both string[] and {question, ...}[] formats
      const rawQuestions = Array.isArray(d.open_questions) ? d.open_questions : [];
      const questionsToInsert: string[] = [];
      for (const q of rawQuestions) {
        if (typeof q === "string") {
          questionsToInsert.push(q);
        } else if (typeof q === "object" && q !== null) {
          const qObj = q as Record<string, unknown>;
          if (typeof qObj.question === "string") {
            questionsToInsert.push(qObj.question);
          }
        }
      }
      if (questionsToInsert.length > 0) {
        for (const q of questionsToInsert) {
          db.insert(openQuestions).values({
            customerId,
            question: q,
          }).run();
        }
      }

      // 10. v2.1：存储原稿并创建 AI 分析任务（同事务语义：全部成功后立即返回，AI 后台异步跑）
      let analysisTaskId: number | null = null;
      if (input.transcriptText?.trim()) {
        db.insert(transcripts).values({
          customerId,
          content: input.transcriptText,
          source: input.transcriptSource || "upload",
        }).run();
        if (analyze) {
          const t = db
            .insert(analysisTasks)
            .values({
              type: "visit_analysis",
              customerId,
              status: "pending",
              createdBy: actor.id,
            })
            .returning({ id: analysisTasks.id }).all();
          analysisTaskId = t[0].id;
        }
      }

      return { customerId, analysisTaskId };
}

export function saveVisit(actor: Parameters<typeof insertVisit>[1], input: PackInput, groupId: number | null, analyze: boolean) {
  return getDb().transaction(tx => insertVisit(tx, actor, input, groupId, analyze));
}
