type Person = { displayName: string | null; username: string | null };
type Link = { id: number; title: string; archivedAt: Date | null };
type Batch = Person & {
  id: number; createdAt: Date | null; startedAt: Date | null; completedAt: Date | null;
};
type Review = Person & {
  id: number; type: string; operation: string; status: string; payload: Record<string, unknown>;
  reason: string | null; reviewedAt: Date | null; mode: string | null;
  entityType: string | null; entityId: number | null; targetType: string | null; targetId: number | null;
};

const missing = "未保存";
const kinds = new Map<string, [string, string[]]>([
  ["project_profile", ["项目总览", ["background", "objective", "scope", "currentSituation"]]],
  ["requirement", ["需求", ["title", "customerStatement", "businessValue", "priority"]]],
  ["decision", ["决策", ["title", "problem", "finalChoice", "rationale"]]],
  ["action_item", ["任务", ["title", "description", "suggestedOwnerName", "phaseId", "plannedStartDate",
    "dueDate", "priority", "expectedOutcome", "dependencyNote"]]],
  ["plan_phase", ["项目阶段", ["title", "description", "plannedStartDate", "plannedEndDate", "expectedOutcome"]]],
  ["progress_update", ["进展", ["title", "completedItems", "inProgressItems", "blockers", "nextSteps", "occurredAt"]]],
  ["risk", ["风险", ["description", "impact", "likelihood", "mitigation"]]],
  ["stakeholder", ["关键人", ["name", "title", "projectRole", "concerns", "influence", "attitude"]]],
  ["delivery_draft", ["交付", ["versionNo", "name", "scope", "plannedReleaseDate", "knownIssues"]]],
]);
const labels: Record<string, string> = {
  background: "背景", objective: "目标", scope: "范围", currentSituation: "现状", title: "标题",
  customerStatement: "客户原话", businessValue: "业务价值", priority: "优先级", problem: "问题",
  finalChoice: "最终选择", rationale: "理由", description: "描述", suggestedOwnerName: "建议负责人",
  phaseId: "阶段编号", plannedStartDate: "计划开始", dueDate: "截止日期", plannedEndDate: "计划结束",
  expectedOutcome: "预期成果", dependencyNote: "依赖说明", completedItems: "已完成", inProgressItems: "进行中",
  blockers: "阻碍", nextSteps: "下一步", occurredAt: "发生时间", impact: "影响", likelihood: "可能性",
  mitigation: "应对措施", name: "名称", projectRole: "项目角色", concerns: "关注点", influence: "影响力",
  attitude: "态度", versionNo: "版本号", plannedReleaseDate: "计划发布", knownIssues: "已知问题",
  pros: "优点", cons: "缺点", rejectionReason: "未选原因", artifactType: "交付类型",
};
const operations = new Map([
  ["create", "新增"], ["update", "更新"], ["complete", "补全"],
  ["conflict", "冲突"], ["possible_duplicate", "可能重复"],
]);
const modes = new Map([["confirm", "正式确认"], ["draft", "采纳为草稿"], ["attach_evidence", "仅关联证据"]]);
const entities = new Map([
  ["project", "项目"], ["requirement", "需求"], ["decision", "决策"], ["project_phase", "阶段"],
  ["project_task", "任务"], ["project_progress", "进展"], ["risk", "风险"],
  ["stakeholder", "关键人"], ["delivery_version", "交付版本"],
]);

function fields(record: Record<string, unknown>, keys: string[]) {
  return keys.flatMap(key => {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return [labels[key] + "：" + value];
    if (key === "phaseId" && Number.isSafeInteger(value)) return [labels[key] + "：" + value];
    return [];
  });
}

// payloadJson also contains evidence and internal keys. Only read business fields for this kind.
function content({ type, payload }: Review) {
  const kind = kinds.get(type);
  if (!kind || !payload || typeof payload !== "object") return missing;
  const lines = fields(payload, kind[1]);
  if ((type === "action_item" || type === "delivery_draft") && Array.isArray(payload.requirementIds)) {
    const ids = payload.requirementIds.filter(Number.isSafeInteger);
    if (ids.length) lines.push("关联需求编号：" + ids.join("、"));
  }
  const nested = type === "decision" ? payload.options : type === "delivery_draft" ? payload.artifacts : null;
  if (Array.isArray(nested)) {
    for (const item of nested) {
      if (!item || typeof item !== "object") continue;
      const values = type === "decision"
        ? fields(item, ["title", "pros", "cons", "rejectionReason"])
        : fields(item, ["artifactType", "name", "description"]);
      if (values.length) lines.push((type === "decision" ? "选项" : "交付物") + " · " + values.join("，"));
    }
  }
  return lines.join("\n") || missing;
}

function date(value: Date | null) {
  return value && Number.isFinite(value.getTime()) ? value.toISOString() : missing;
}
function person(value: Person) {
  return value.displayName?.trim() || value.username || missing;
}
function sourceName(source: Link) {
  return "#" + source.id + " " + (source.title || missing) + (source.archivedAt ? "（来源已归档）" : "");
}
function association(type: string | null, id: number | null) {
  return type && entities.has(type) && id ? entities.get(type) + " #" + id : missing;
}

// Keep every line of stored user/model text inside a Markdown indented code block.
function literal(lines: string[]) {
  return lines.join("\n").split(/\r\n?|\n/).map(line => "    " + line).join("\n");
}

export function historyBatch(batch: Batch, sources: Link[]) {
  return "### 整理批次 #" + batch.id + "\n\n" + literal([
    "创建时间：" + date(batch.createdAt), "整理发起人：" + person(batch),
    "开始时间：" + date(batch.startedAt), "完成时间：" + date(batch.completedAt),
    "批次来源（当前登记名）：" + (sources.map(sourceName).join("、") || missing),
  ]);
}

export function historyReview(row: Review, source: Link) {
  const accepted = row.status === "accepted";
  const title = "#### 建议 #" + row.id + " · " + (kinds.get(row.type)?.[0] ?? "未知类型");
  const payload = content(row);
  return [
    title,
    literal(["来源资料（当前登记名）：" + sourceName(source),
      "建议操作：" + (operations.get(row.operation) ?? missing),
      "建议目标：" + association(row.targetType, row.targetId)]),
    "**AI 原始建议**",
    literal([accepted ? "未单独保存" : payload]),
    "**人工确认结果**",
    literal([
      "确认状态：" + (accepted ? "已采用" : "未采用"),
      "处理方式：" + (modes.get(row.mode ?? "") ?? missing),
      "确认人员：" + person(row), "确认时间：" + date(row.reviewedAt),
      "确认说明：" + (row.reason?.trim() ? row.reason : missing), "独立备注：未保存",
      "采用关联：" + association(row.entityType, row.entityId),
      "确认后的内容：" + (accepted ? "\n" + payload : "不适用"),
    ]),
  ].join("\n\n");
}
