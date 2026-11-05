export type TimelineCategory = "source" | "requirement" | "decision" | "task" | "delivery" | "project_state";
export type TimelineImportance = "key" | "normal" | "detail";

export type TimelineEventRow = {
  id: number;
  eventType: string;
  title: string;
  summary: string | null;
  occurredAt: Date;
  targetType: string | null;
  targetId: number | null;
  uniqueKey: string;
  createdBy: number | null;
  actorName: string | null;
  actionType: string | null;
  importance: string | null;
  batchKey: string | null;
  metadataJson: Record<string, unknown> | null;
};

export type TimelineTargetRef = {
  type: string;
  id: number;
  code?: string;
  title?: string;
  status?: string;
  parent?: { type: "delivery_version"; id: number };
};

export type TimelineSourceRef = { id: number; title: string };

export type ProgressTimelineGroup = {
  groupId: string;
  category: TimelineCategory | "mixed";
  importance: "key" | "normal";
  title: string;
  summary: string | null;
  occurredAt: Date;
  actor: { id: number; name: string } | null;
  origin: "system" | "manual" | "ai_confirmed";
  statusLabel?: string;
  detailOnly: boolean;
  counts: {
    sources: number;
    requirements: number;
    decisions: number;
    tasks?: number;
    deliveries?: number;
    details: number;
  };
  targetRefs: TimelineTargetRef[];
  sourceRefs: TimelineSourceRef[];
  details: Array<{
    id: number;
    title: string;
    summary: string | null;
    occurredAt: Date;
  }>;
  cursor: { occurredAt: Date; eventId: number };
};

const KEY_PATTERN = /(confirmed|cancelled|superseded|rejected|delivered|status:|project_state_history:|stage_changed|status_changed|converted_to_project|archived)/;
const DETAIL_PATTERN = /(:source:|:option:|source_(linked|unlinked)|option_(created|updated|removed))/;
const TEN_MINUTES = 10 * 60 * 1000;

function categoryOf(event: TimelineEventRow): TimelineCategory {
  const value = event.eventType;
  if (["project_plan_item", "project_task", "project_phase"].includes(event.targetType ?? "") || event.actionType?.startsWith("project_plan.")) return "task";
  if (event.targetType === "delivery_version") return "delivery";
  if (value === "source" || value === "requirement" || value === "decision" || value === "delivery" || value === "task" || value === "project_state") return value;
  return "project_state";
}

export function classifyTimelineEvent(event: TimelineEventRow): TimelineImportance {
  if (event.importance === "key" || event.importance === "normal" || event.importance === "detail") {
    return event.importance;
  }
  const evidence = `${event.actionType ?? ""} ${event.uniqueKey}`;
  if (KEY_PATTERN.test(evidence)) return "key";
  if (DETAIL_PATTERN.test(evidence)) return "detail";
  return "normal";
}

function sourceIdOf(event: TimelineEventRow) {
  if (event.targetType === "source_document" && event.targetId) return event.targetId;
  const metadataSource = event.metadataJson?.sourceDocumentId;
  if (typeof metadataSource === "number" && Number.isInteger(metadataSource) && metadataSource > 0) return metadataSource;
  const match = event.uniqueKey.match(/:source:(\d+)/);
  return match ? Number(match[1]) : null;
}

function sessionKey(event: TimelineEventRow) {
  if (classifyTimelineEvent(event) === "key") return `event:${event.id}`;
  if (event.batchKey) return `batch:${event.batchKey}`;
  if (event.createdBy == null) return `event:${event.id}`;
  const bucket = Math.floor(event.occurredAt.getTime() / TEN_MINUTES);
  const origin = event.actionType?.endsWith(".ai_candidate_accepted") ? "ai" : "human";
  return `session:${event.createdBy}:${bucket}:${origin}`;
}

function uniqueBy<T>(items: T[], key: (item: T) => string) {
  const seen = new Set<string>();
  return items.filter(item => {
    const value = key(item);
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

function groupTitle(
  events: TimelineEventRow[],
  importance: "key" | "normal",
  counts: ProgressTimelineGroup["counts"],
) {
  if (events.length === 1) return events[0].title;
  if ((counts.tasks || counts.deliveries) && (counts.requirements || counts.decisions)) return "完成一轮项目整理";
  if (counts.requirements && counts.decisions) return "完成一轮需求与决策梳理";
  if (counts.requirements) return `整理出${counts.requirements}项需求`;
  if (counts.decisions) return `整理出${counts.decisions}项项目决策`;
  if (counts.tasks) return `更新${counts.tasks}项计划与任务`;
  if (counts.deliveries) return `更新${counts.deliveries}个交付版本`;
  if (counts.sources && events.every(event => event.eventType === "source")) return `整理${counts.sources}份项目资料`;
  return events[0]?.title ?? "项目进展";
}

function groupSummary(
  events: TimelineEventRow[],
  importance: "key" | "normal",
  counts: ProgressTimelineGroup["counts"],
  pendingRequirements: number,
  pendingDecisions: number,
) {
  if (events.length === 1) return events[0].summary;
  const parts: string[] = [];
  if (counts.sources && (counts.requirements || counts.decisions)) {
    parts.push(`基于${counts.sources}份项目资料`);
  }
  if (counts.requirements) parts.push(`整理出${counts.requirements}项业务需求`);
  if (counts.decisions) parts.push(`形成${counts.decisions}项项目决策`);
  if (counts.tasks) parts.push(`更新${counts.tasks}项计划与任务`);
  if (counts.deliveries) parts.push(`更新${counts.deliveries}个交付版本`);
  if (!parts.length && events[0]?.summary) parts.push(events[0].summary);
  const pending: string[] = [];
  if (pendingRequirements) pending.push(`${pendingRequirements}项需求`);
  if (pendingDecisions) pending.push(`${pendingDecisions}项决策`);
  const result = parts.length ? `${parts.join("，")}。` : null;
  return pending.length ? `${result ?? ""}当前${pending.join("、")}等待负责人确认。` : result;
}

export function buildProgressTimeline(
  events: TimelineEventRow[],
  targetRefs: TimelineTargetRef[],
  sourceRefs: TimelineSourceRef[],
): ProgressTimelineGroup[] {
  const targetMap = new Map(targetRefs.map(item => [`${item.type}:${item.id}`, item]));
  const sourceMap = new Map(sourceRefs.map(item => [item.id, item]));
  const buckets = new Map<string, TimelineEventRow[]>();
  for (const event of events) {
    const key = sessionKey(event);
    const current = buckets.get(key) ?? [];
    current.push(event);
    buckets.set(key, current);
  }

  return [...buckets.entries()]
    .map(([groupId, raw]) => {
      const ordered = [...raw].sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || b.id - a.id);
      const categories = new Set(ordered.map(categoryOf));
      const importance = ordered.some(item => classifyTimelineEvent(item) === "key") ? "key" : "normal";
      const targets = uniqueBy(
        ordered.flatMap(item => {
          if (!item.targetType || !item.targetId) return [];
          const fallback: TimelineTargetRef = { type: item.targetType, id: item.targetId };
          return [targetMap.get(`${item.targetType}:${item.targetId}`) ?? fallback];
        }),
        item => `${item.type}:${item.id}`,
      );
      const sourceIds = uniqueBy(
        ordered.map(sourceIdOf).filter((id): id is number => id != null),
        String,
      );
      const sources = sourceIds.map(id => sourceMap.get(id) ?? { id, title: `资料 #${id}` });
      const requirements = targets.filter(item => item.type === "requirement");
      const decisions = targets.filter(item => item.type === "decision");
      const deliveryIds = new Set(targets.flatMap(item => item.type === "delivery_version" ? [item.id] : item.parent?.type === "delivery_version" ? [item.parent.id] : []));
      const counts = {
        sources: sources.length,
        requirements: requirements.length,
        decisions: decisions.length,
        ...(targets.some(item => ["project_task", "project_phase", "project_plan_item"].includes(item.type)) ? { tasks: targets.filter(item => ["project_task", "project_phase", "project_plan_item"].includes(item.type)).length } : {}),
        ...(deliveryIds.size ? { deliveries: deliveryIds.size } : {}),
        details: ordered.length,
      };
      const pendingRequirements = requirements.filter(item => item.status === "proposed").length;
      const pendingDecisions = decisions.filter(item => item.status === "proposed").length;
      const detailOnly = ordered.every(item => classifyTimelineEvent(item) === "detail");
      const oldest = ordered.at(-1)!;
      return {
        groupId,
        category: categories.size === 1 ? [...categories][0] : "mixed",
        importance,
        title: groupTitle(ordered, importance, counts),
        summary: groupSummary(ordered, importance, counts, pendingRequirements, pendingDecisions),
        occurredAt: ordered[0].occurredAt,
        actor:
          ordered[0].createdBy == null
            ? null
            : { id: ordered[0].createdBy, name: ordered[0].actorName || "团队成员" },
        origin: ordered.every(item => item.actionType?.endsWith(".ai_candidate_accepted")) ? "ai_confirmed" : ordered.every(item => item.targetType === "project_progress") ? "manual" : "system",
        statusLabel:
          pendingRequirements || pendingDecisions
            ? "待确认"
            : importance === "key"
              ? "关键进展"
              : undefined,
        detailOnly,
        counts,
        targetRefs: targets,
        sourceRefs: sources,
        details: ordered.map(item => ({
          id: item.id,
          title: item.title,
          summary: item.summary,
          occurredAt: item.occurredAt,
        })),
        cursor: { occurredAt: oldest.occurredAt, eventId: oldest.id },
      } satisfies ProgressTimelineGroup;
    })
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || b.cursor.eventId - a.cursor.eventId);
}
