import { describe, expect, it } from "vitest";
import { buildAttachEvidenceUpdate } from "./candidateAcceptance";

describe("attach_evidence candidate", () => {
  it("only prepares evidence and proposal fields", () => {
    const update = buildAttachEvidenceUpdate({
      evidenceQuote: "下周会补充材料",
      evidenceStart: 4,
      evidenceEnd: 12,
      sourceSummaryId: 9,
      payload: {
        type: "action_item",
        version: 1,
        content: "补充材料",
        owner: "customer",
        dueDate: "2026-10-16",
        suggestedRole: "sales",
        suggestedPriority: "high",
        suggestionReason: "客户承诺",
      },
      now: new Date("2026-10-09T00:00:00Z"),
    });
    expect(update).not.toHaveProperty("content");
    expect(update).not.toHaveProperty("owner");
    expect(update).not.toHaveProperty("dueDate");
    expect(update).not.toHaveProperty("priority");
    expect(update).not.toHaveProperty("status");
    expect(update).not.toHaveProperty("assigneeUserId");
    expect(update.proposedPriority).toBe("high");
  });
});

