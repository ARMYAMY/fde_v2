import type { ActionItemCandidatePayload } from "../../contracts/visitAnalysis";
import type { CommitmentReviewDraft } from "../../contracts/customerConfirmedCommitments";
import { archiveDecisionOptions } from "./archivePreview";
import { validCommitmentDate } from "./commitmentAcceptance";
import type { ArchiveDecisions, ArchiveEvidenceAddition, ArchiveReviewCandidate } from "./archivePreview";

type CommitmentDetails = Pick<ActionItemCandidatePayload, "dueDate"> & { owner: string };
type ComparisonValue = Readonly<{ category: string; content: string; person?: string } & Partial<CommitmentDetails>>;

const groupLabels = {
  commitment: "承诺",
  need: "需求",
  risk: "风险",
  attitude: "人员态度",
};

// The preview consumes only these fields of #224's comparison result.
type ComparisonItem = Readonly<{
  candidateId: string;
  candidateVersion: number;
  groupKey: keyof typeof groupLabels;
  status: string;
  reason: string;
  targetKey: string | null;
  oldValues: readonly Readonly<{
    targetKey: string;
    targetId?: number;
    version: number;
    sourceVisitId: number;
    value: ComparisonValue;
  }>[];
  newValue: ComparisonValue;
}>;

type ComparisonResult<Item extends ComparisonItem> = {
  customerGroupId: number;
  visitId: number;
  summaryId: number;
  items: readonly Item[];
};

type ComparedCandidate<Item extends ComparisonItem> = ArchiveReviewCandidate & { source: Item };

export type ArchiveComparisonOptions = {
  commitmentMode?: boolean;
  previewOwnerChanges?: boolean;
  reviewKey?: string;
  newEvidenceByCandidateId?: ReadonlyMap<string, ArchiveEvidenceAddition>;
};

function ownerLabel(owner: CommitmentDetails["owner"]): string {
  return owner === "customer" ? "客户方" : owner === "us" ? "我方" : "承诺方待核实";
}

function previewText(value: ComparisonValue): string {
  if (value.category === "commitment" && value.owner) {
    return `${value.content}\n承诺方：${ownerLabel(value.owner)}\n到期日：${value.dueDate?.trim() || "未记录"}`;
  }
  return value.person ? `${value.person} · ${value.content}` : value.content;
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function ownerPreviewCandidates(item: ComparisonItem): ArchiveReviewCandidate[] | undefined {
  const [old] = item.oldValues;
  const knownOwner = (owner: string | undefined) => owner === "customer" || owner === "us";
  if (item.groupKey !== "commitment" || item.status !== "conflict" || item.reason !== "different_owners"
    || item.newValue.category !== "commitment" || !knownOwner(item.newValue.owner)
    || item.oldValues.length !== 1 || !old || old.value.category !== "commitment" || !knownOwner(old.value.owner)
    || item.newValue.owner === old.value.owner
    || !item.targetKey || old.targetKey !== item.targetKey
    || !Number.isSafeInteger(old.targetId) || !old.targetId || old.targetId <= 0
    || !Number.isSafeInteger(old.version) || old.version < 0
    || item.newValue.dueDate === undefined || old.value.dueDate === undefined
    || !validCommitmentDate(item.newValue.dueDate) || !validCommitmentDate(old.value.dueDate)) return;
  const fields: { field: string; label: string; before: string | null; incoming: string }[] = [
    { field: "owner", label: "承诺方", before: ownerLabel(old.value.owner!), incoming: ownerLabel(item.newValue.owner!) },
  ];
  if (item.newValue.dueDate != null && item.newValue.dueDate !== old.value.dueDate) {
    fields.push({ field: "dueDate", label: "到期日", before: old.value.dueDate ?? null, incoming: item.newValue.dueDate });
  }
  return fields.map<ArchiveReviewCandidate>(({ field, label, before, incoming }) => ({
    id: JSON.stringify([item.candidateId, item.candidateVersion, field]),
    fieldKey: `${item.targetKey}:${field}`, label: `${old.value.content} · ${label}`,
    kind: "single", before, incoming, previewOnly: true,
    notice: "此候选包含承诺方变更，当前仅支持预览；暂缓该候选后可采用其他项。",
  }));
}

function toReviewCandidate(item: ComparisonItem, options?: ArchiveComparisonOptions): ArchiveReviewCandidate | undefined {
  const { candidateId, candidateVersion, status, reason, targetKey, oldValues, newValue } = item;
  if (status === "duplicate" && !options?.commitmentMode) return;

  const id = JSON.stringify([candidateId, candidateVersion]);
  const unresolved: ArchiveReviewCandidate = {
    id, fieldKey: `unresolved:${id}`, label: "待核对候选", kind: "unresolved", before: null, incoming: previewText(newValue),
  };
  const incomingDate = newValue.dueDate?.trim();
  if (newValue.category === "commitment" && newValue.owner && (!incomingDate || isCalendarDate(incomingDate))) {
    if (status === "supplement" && reason === "no_old_value" && targetKey === null && oldValues.length === 0) {
      return { id, fieldKey: `new:${id}`, label: "新增承诺", kind: "new", before: null, incoming: previewText(newValue) };
    }

    const [old] = oldValues;
    if (old?.value.owner && old.value.owner !== "customer" && old.value.owner !== "us") {
      return { ...unresolved, notice: "旧承诺方尚未核实，本轮可暂缓。" };
    }
    if (targetKey && oldValues.length === 1 && old.targetKey === targetKey
        && old.value.category === "commitment" && old.value.owner) {
      if (options?.commitmentMode) {
        if (newValue.owner !== old.value.owner) {
          return { ...unresolved, notice: "承诺方差异待确认，本轮可暂缓。" };
        }
        if (typeof old.targetId !== "number" || !Number.isSafeInteger(old.targetId) || old.targetId <= 0
            || !Number.isSafeInteger(old.version) || old.version < 0) {
          return { ...unresolved, notice: "档案目标或行版本尚待核实，可暂缓后重新读取。" };
        }
        if (status === "duplicate") {
          const evidence = options.newEvidenceByCandidateId?.get(candidateId);
          if (!evidence?.source.trim()) {
            return { ...unresolved, notice: "当前承诺的新增来源尚待核实，可暂缓后补充依据。" };
          }
          const value = previewText(old.value);
          return {
            id, fieldKey: `${targetKey}:evidence:${id}`, label: `${old.value.content} · 补充证据`,
            kind: "evidence", before: value, incoming: value, evidence,
          };
        }
      }
      const oldDate = old.value.dueDate?.trim();
      if (newValue.owner === old.value.owner && incomingDate
          && ((status === "supplement" && reason === "additional_due_date")
            || (status === "conflict" && reason === "different_due_dates"))) {
        return {
          id, fieldKey: `${targetKey}:dueDate`, label: `${old.value.content} · 到期日`, kind: "single",
          before: old.value.dueDate ?? null, incoming: incomingDate,
        };
      }
      if (!options?.commitmentMode && status === "conflict" && reason === "different_owners" && (!incomingDate || incomingDate === oldDate)) {
        return {
          id, fieldKey: `${targetKey}:owner`, label: `${old.value.content} · 承诺方`, kind: "single",
          before: ownerLabel(old.value.owner), incoming: ownerLabel(newValue.owner),
        };
      }
    }
  }

  return status === "duplicate"
    ? { ...unresolved, notice: "档案目标或新增来源尚待核实，可暂缓后重新读取。" }
    : unresolved;
}

export function adaptArchiveComparison<Item extends ComparisonItem>(
  result: ComparisonResult<Item>,
  archiveSnapshotVersion: string,
  options?: ArchiveComparisonOptions,
) {
  const groups = new Map<string, { id: string; label: string; candidates: ComparedCandidate<Item>[] }>();
  for (const item of result.items) {
    const ownerFields = options?.commitmentMode && options.previewOwnerChanges ? ownerPreviewCandidates(item) : undefined;
    const candidate = ownerFields ? undefined : toReviewCandidate(item, options);
    const candidates = ownerFields ?? (candidate ? [candidate] : []);
    if (!candidates.length) continue;
    let group = groups.get(item.groupKey);
    if (!group) {
      group = { id: item.groupKey, label: groupLabels[item.groupKey], candidates: [] };
      groups.set(item.groupKey, group);
    }
    group.candidates.push(...candidates.map(candidate => ({ ...candidate, source: item })));
  }
  return {
    reviewKey: options?.reviewKey ?? JSON.stringify([result.customerGroupId, result.visitId, result.summaryId, archiveSnapshotVersion]),
    groups: [...groups.values()],
  };
}

export function hasPreviewOnlyChanges(
  groups: readonly { candidates: readonly ArchiveReviewCandidate[] }[],
  decisions: ArchiveDecisions,
): boolean {
  return groups.some(group => group.candidates.some(candidate => {
    const decision = decisions.get(candidate.id);
    return candidate.previewOnly && decision !== undefined && decision !== "defer"
      && archiveDecisionOptions(candidate).includes(decision);
  }));
}

export function commitmentReviewDrafts<Item extends ComparisonItem>(
  groups: readonly { candidates: readonly ComparedCandidate<Item>[] }[],
  decisions: ArchiveDecisions,
): CommitmentReviewDraft[] {
  if (hasPreviewOnlyChanges(groups, decisions)) return [];
  const drafts: CommitmentReviewDraft[] = [];
  for (const group of groups) {
    for (const candidate of group.candidates) {
      const decision = decisions.get(candidate.id);
      if (!decision || !archiveDecisionOptions(candidate).includes(decision)) continue;
      const { source } = candidate;
      const identity = { candidateId: source.candidateId, candidateVersion: source.candidateVersion };
      if (decision === "defer") {
        drafts.push({ ...identity, operation: "defer" });
        continue;
      }
      if (candidate.kind === "new" && decision === "append") {
        drafts.push({ ...identity, operation: "create" });
        continue;
      }
      const [old] = source.oldValues;
      if (!old?.targetId || !Number.isSafeInteger(old.targetId) || old.targetId <= 0
        || !Number.isSafeInteger(old.version) || old.version < 0) continue;
      const target = { targetId: old.targetId, targetVersion: old.version };
      if (candidate.kind === "evidence" && decision === "attach_evidence") {
        drafts.push({ ...identity, ...target, operation: "attach_evidence" });
      }
      if (candidate.kind === "single" && decision === "replace" && source.newValue.category === "commitment"
        && (source.reason === "additional_due_date" || source.reason === "different_due_dates")
        && source.newValue.dueDate !== undefined) {
        drafts.push({ ...identity, ...target, operation: "update", fields: { dueDate: source.newValue.dueDate } });
      }
    }
  }
  return [...new Map(drafts.map(draft => [JSON.stringify([draft.candidateId, draft.candidateVersion]), draft])).values()];
}
