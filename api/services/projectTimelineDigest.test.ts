import { describe, expect, it } from "vitest";
import {
  buildProgressTimeline,
  classifyTimelineEvent,
  type TimelineEventRow,
} from "./projectTimelineDigest";

const at = new Date("2026-10-12T01:54:20.000Z");
function event(partial: Partial<TimelineEventRow> & Pick<TimelineEventRow, "id" | "uniqueKey" | "eventType" | "title">): TimelineEventRow {
  return {
    summary: null,
    occurredAt: at,
    targetType: null,
    targetId: null,
    createdBy: 7,
    actorName: "陈家韵",
    actionType: null,
    importance: null,
    batchKey: null,
    metadataJson: null,
    ...partial,
  };
}

describe("project timeline digest", () => {
  it("keeps AI-confirmed and manual sessions distinct and exposes source titles without quotations", () => {
    const rows=[event({id:2,eventType:"project_state",title:"AI简报",uniqueKey:"project-ai-candidate:2:accepted",actionType:"project_progress.ai_candidate_accepted",targetType:"project_progress",targetId:2,metadataJson:{sourceDocumentId:4}}),event({id:1,eventType:"requirement",title:"人工需求",uniqueKey:"requirement:1:v0",targetType:"requirement",targetId:1})];
    const groups=buildProgressTimeline(rows,[],[{id:4,title:"会议资料"}]);
    expect(groups).toHaveLength(2);
    const ai=groups.find(group=>group.origin==="ai_confirmed")!;
    expect(ai.title).toBe("AI简报");
    expect(ai.sourceRefs).toEqual([{id:4,title:"会议资料"}]);expect(ai.counts.sources).toBe(1);
  });
  it("keeps manual/AI tasks and deliveries in their business categories", () => {
    for (const [targetType, category] of [["project_plan_item", "task"], ["project_task", "task"], ["project_phase", "task"], ["delivery_version", "delivery"]]) {
      const [group] = buildProgressTimeline([event({ id: 1, eventType: "project_state", targetType, targetId: 5, title: "业务变化", uniqueKey: "fixture:1" })], [], []);
      expect(group.category).toBe(category);
      expect(group.targetRefs).toEqual([{ type: targetType, id: 5 }]);
    }
  });
  it("classifies historical detail and key events without rewriting them", () => {
    expect(classifyTimelineEvent(event({ id: 1, eventType: "decision", title: "关联", uniqueKey: "decision:5:source:2" }))).toBe("detail");
    expect(classifyTimelineEvent(event({ id: 2, eventType: "decision", title: "确认", uniqueKey: "decision:5:confirmed" }))).toBe("key");
  });

  it("combines requirements, decisions and their evidence into one readable session", () => {
    const rows = [
      event({ id: 4, eventType: "decision", title: "决策关联资料", uniqueKey: "decision:5:source:2", targetType: "decision", targetId: 5 }),
      event({ id: 3, eventType: "decision", title: "创建决策草稿", uniqueKey: "decision:5:v0", targetType: "decision", targetId: 5 }),
      event({ id: 2, eventType: "requirement", title: "需求关联资料", uniqueKey: "requirement:8:source:2", targetType: "requirement", targetId: 8 }),
      event({ id: 1, eventType: "requirement", title: "创建需求草稿", uniqueKey: "requirement:8:v0", targetType: "requirement", targetId: 8 }),
    ];
    const groups = buildProgressTimeline(
      rows,
      [
        { type: "requirement", id: 8, code: "REQ-002", title: "附件提取", status: "proposed" },
        { type: "decision", id: 5, code: "DEC-002", title: "缺失字段留空", status: "proposed" },
      ],
      [{ id: 2, title: "项目PRD" }],
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].title).toBe("完成一轮需求与决策梳理");
    expect(groups[0].counts).toEqual({ sources: 1, requirements: 1, decisions: 1, details: 4 });
    expect(groups[0].statusLabel).toBe("待确认");
  });

  it("never folds a key event into a nearby normal session", () => {
    const groups = buildProgressTimeline(
      [
        event({ id: 2, eventType: "decision", title: "确认决策", uniqueKey: "decision:5:confirmed", targetType: "decision", targetId: 5 }),
        event({ id: 1, eventType: "decision", title: "创建决策草稿", uniqueKey: "decision:5:v0", targetType: "decision", targetId: 5 }),
      ],
      [{ type: "decision", id: 5, code: "DEC-002", title: "缺失字段留空", status: "confirmed" }],
      [],
    );
    expect(groups).toHaveLength(2);
    expect(groups[0].importance).toBe("key");
  });

  it("keeps different users and sessions more than ten minutes apart", () => {
    const groups = buildProgressTimeline(
      [
        event({ id: 3, eventType: "requirement", title: "第三条", uniqueKey: "requirement:3:v0", targetType: "requirement", targetId: 3, occurredAt: new Date(at.getTime() + 11 * 60 * 1000) }),
        event({ id: 2, eventType: "requirement", title: "第二条", uniqueKey: "requirement:2:v0", targetType: "requirement", targetId: 2, createdBy: 8 }),
        event({ id: 1, eventType: "requirement", title: "第一条", uniqueKey: "requirement:1:v0", targetType: "requirement", targetId: 1 }),
      ],
      [],
      [],
    );
    expect(groups).toHaveLength(3);
    expect(groups.flatMap(group => group.details.map(detail => detail.id)).sort()).toEqual([1, 2, 3]);
  });

  it("uses a batch key across categories while keeping key events separate", () => {
    const batchKey = "1:7:56c90116-1a2c-4e60-ac15-60ea1d8a32cc";
    const groups = buildProgressTimeline(
      [
        event({ id: 3, eventType: "decision", title: "确认", uniqueKey: "decision:4:confirmed", targetType: "decision", targetId: 4, batchKey }),
        event({ id: 2, eventType: "decision", title: "草稿", uniqueKey: "decision:4:v0", targetType: "decision", targetId: 4, batchKey }),
        event({ id: 1, eventType: "source", title: "资料", uniqueKey: "source:2:v0", targetType: "source_document", targetId: 2, batchKey }),
      ],
      [],
      [{ id: 2, title: "资料" }],
    );
    expect(groups).toHaveLength(2);
    expect(groups.find(group => group.groupId.startsWith("batch:"))?.details).toHaveLength(2);
    expect(groups.find(group => group.importance === "key")?.details).toHaveLength(1);
  });
});
