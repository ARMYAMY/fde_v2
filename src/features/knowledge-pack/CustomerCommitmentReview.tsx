import { useEffect, useRef, useState, type ComponentProps } from "react";
import { trpc } from "@/providers/trpc";
import type { VisitMaterialResultReference } from "@contracts/visitMaterialOrganization";
import type { CustomerCommitmentValue } from "@contracts/customerProfileComparison";
import type { CommitmentReviewDraft, CustomerCommitmentRecord } from "@contracts/customerConfirmedCommitments";
import type { VisitSummary } from "@contracts/visitAnalysis";
import { compareProfileCandidates } from "../../../domain/customer/compareProfileCandidates";
import { matchesCommitmentUpdateTarget, validCommitmentDate } from "../../../domain/customer/commitmentAcceptance";
import { adaptArchiveComparison, commitmentReviewDrafts } from "../../../domain/customer/archiveComparisonPreview";
import type { ArchiveDecisions, ArchiveEvidenceAddition } from "../../../domain/customer/archivePreview";
import { CustomerProfileComparison } from "@/components/customer/CustomerProfileComparison";
import CustomerArchiveReview from "@/components/customer/CustomerArchiveReview";
import { FixedAnalysisCandidates } from "./FixedAnalysisCandidates";
import type { CandidateReviewRow } from "./candidateRows";

function comparableValue(item: CustomerCommitmentRecord): CustomerCommitmentValue | null {
  const { owner } = item.value;
  return owner === "customer" || owner === "us" ? { ...item.value, owner } : null;
}

export type CommitmentReviewContext = { archiveSnapshotVersion: string; reviewKey: string };

export function CustomerCommitmentReview({ refValue, rows, readSource, summary, onReviewChange,
  processedCandidateIds = [], unavailableCandidateIds = [], candidateBindings = [], disabled = false }: {
  refValue: VisitMaterialResultReference;
  rows: readonly CandidateReviewRow[];
  readSource: ComponentProps<typeof FixedAnalysisCandidates>["readSource"];
  summary?: VisitSummary | null;
  onReviewChange?: (drafts: readonly CommitmentReviewDraft[], context: CommitmentReviewContext | null) => void;
  processedCandidateIds?: readonly string[];
  unavailableCandidateIds?: readonly string[];
  candidateBindings?: readonly { candidateId: string; operation: string | null; targetEntityId: number | null }[];
  disabled?: boolean;
}) {
  const [selection, setSelection] = useState<{ key: string; decisions: ArchiveDecisions }>(() => ({ key: "", decisions: new Map() }));
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const notifiedDrafts = useRef<string | null>(null);
  const currentCandidates = rows.flatMap(row => row.current.status === "available" && row.current.value.category === "commitment"
    ? [{ candidateId: row.candidate.id, candidateVersion: row.analysisVersion, value: row.current.value }] : []);
  const query = trpc.visitAnalysis.confirmedCommitments.useQuery({ ...refValue, currentCandidates }, {
    retry: false, staleTime: 0, gcTime: 0,
  });
  const snapshot = query.error || query.isFetching ? undefined : query.data;
  const profile = snapshot?.items.flatMap(item => {
    const value = comparableValue(item);
    return value ? [{ ...item, value, confirmed: item.confirmation === "accepted" }] : [];
  });
  const candidates = rows.flatMap(row => {
    if (row.current.status !== "available") return [];
    const collisions = snapshot?.relatedHistory.find(entry => entry.candidateId === row.candidate.id)?.fingerprintCollisionIds ?? [];
    return [{
      id: row.candidate.id, version: row.analysisVersion,
      customerGroupId: refValue.customerGroupId, sourceVisitId: refValue.visitId, sourceSummaryId: row.summaryId,
      existingItemId: row.existingItemId ?? (collisions.length === 1 ? collisions[0] : null),
      value: row.current.value,
    }];
  });
  const result = compareProfileCandidates(refValue, candidates, profile ?? null,
    profile?.filter(item => item.confirmation === "unverified") ?? []);
  const items = new Map(result.items.map(item => {
    const history = snapshot?.relatedHistory.find(entry => entry.candidateId === item.candidateId);
    const row = rows.find(entry => entry.candidate.id === item.candidateId);
    const explicitAccepted = snapshot?.items.some(old => old.id === row?.existingItemId && old.confirmation === "accepted");
    return [item.candidateId, history?.itemIds.length && !explicitAccepted
      ? { ...item, status: "needs_review" as const, reason: "unverified_old_value" as const, targetKey: null }
      : item] as const;
  }));
  const historical = snapshot?.items.filter(item => item.confirmation !== "accepted") ?? [];
  const newEvidence = new Map<string, ArchiveEvidenceAddition>();
  for (const row of rows) {
    const item = items.get(row.candidate.id);
    const target = snapshot?.items.find(old => old.id === item?.oldValues[0]?.targetId);
    const binding = candidateBindings.find(entry => entry.candidateId === row.candidate.id);
    if (row.current.status !== "available" || !row.candidate.evidence || !target?.evidenceSource
      || target.evidenceSource.sourceSummaryId === refValue.summaryId
      || binding?.operation !== "attach_evidence" || binding.targetEntityId !== target.id) continue;
    const [section, party, index] = row.current.path;
    const entry = summary && section === "commitments" && (party === "byCustomer" || party === "byUs") && typeof index === "number"
      ? summary.commitments[party][index] : undefined;
    newEvidence.set(row.candidate.id, {
      source: `拜访 ${refValue.visitId} · 登记版本 ${refValue.version} · ${row.candidate.evidence.quote}`,
      proposal: entry ? [entry.suggestedRole, entry.suggestedPriority, entry.suggestionReason].filter(Boolean).join(" · ") : undefined,
    });
  }
  const round = adaptArchiveComparison({ ...result, items: [...items.values()].filter(item => item.groupKey === "commitment"
    && !processedCandidateIds.includes(item.candidateId)) }, snapshot?.archiveSnapshotVersion ?? "unavailable", {
    commitmentMode: true,
    reviewKey: JSON.stringify([refValue, rows[0]?.analysisVersion, snapshot?.archiveSnapshotVersion ?? "unavailable",
      snapshot?.canWrite === true, snapshot?.canReview === true, disabled, refreshEpoch]),
    newEvidenceByCandidateId: newEvidence,
  });
  const groups = snapshot ? round.groups.map(group => ({ ...group, candidates: group.candidates.map(candidate => {
    if (unavailableCandidateIds.includes(candidate.source.candidateId)) {
      return { ...candidate, kind: "unresolved" as const, before: null,
        incoming: typeof candidate.incoming === "string" ? candidate.incoming : candidate.incoming.join("\n"),
        notice: "此候选缺少唯一存储映射，本轮可暂缓核实。" };
    }
    const binding = candidateBindings.find(entry => entry.candidateId === candidate.source.candidateId);
    const row = rows.find(entry => entry.candidate.id === candidate.source.candidateId);
    const currentValue = row?.current.status === "available" && row.current.value.category === "commitment" ? row.current.value : null;
    if (currentValue && !validCommitmentDate(currentValue.dueDate)) {
      return { ...candidate, kind: "unresolved" as const, before: null,
        incoming: typeof candidate.incoming === "string" ? candidate.incoming : candidate.incoming.join("\n"),
        notice: "最终承诺日期尚待核实，本轮可暂缓后重新核对。" };
    }
    if (candidate.kind === "new" && (binding?.operation !== "create" || binding.targetEntityId !== null)) {
      return { ...candidate, kind: "unresolved" as const, before: null,
        notice: "此候选尚未核实独立新增资格，本轮可暂缓后重新核对。" };
    }
    const target = snapshot.items.find(item => item.id === candidate.source.oldValues[0]?.targetId);
    const history = snapshot.relatedHistory.find(item => item.candidateId === candidate.source.candidateId);
    if (candidate.kind === "single" && history?.itemIds.length) {
      return { ...candidate, kind: "unresolved" as const, before: null,
        notice: "该候选关联的历史承诺尚待核实，本轮可暂缓后重新核对。" };
    }
    if (candidate.kind === "single" && !target?.canUpdate) {
      return { ...candidate, kind: "unresolved" as const, before: null, notice: "当前账号可以查看该承诺，覆盖操作需要对应修改权限。" };
    }
    if (candidate.kind === "single" && target && currentValue
      && !matchesCommitmentUpdateTarget({ id: target.id, content: target.value.content }, currentValue.content,
        binding?.targetEntityId ?? null, row?.existingItemId)) {
      return { ...candidate, kind: "unresolved" as const, before: null,
        notice: "当前承诺与更新目标的关联尚待核实，本轮可暂缓后重新核对。" };
    }
    return candidate;
  }) })) : [];
  const context = snapshot?.canWrite && snapshot.canReview && !disabled
    ? { archiveSnapshotVersion: snapshot.archiveSnapshotVersion, reviewKey: round.reviewKey } : null;
  const drafts = selection.key === round.reviewKey && context
    ? commitmentReviewDrafts(groups, selection.decisions) : [];
  const draftIdentity = JSON.stringify([drafts, context]);
  useEffect(() => {
    if (onReviewChange && notifiedDrafts.current !== draftIdentity) {
      notifiedDrafts.current = draftIdentity;
      onReviewChange(drafts, context);
    }
  }, [onReviewChange, draftIdentity, drafts, context]);
  function refreshArchive() {
    setRefreshEpoch(previous => previous + 1);
    void query.refetch();
  }
  return <>
    {query.isFetching && <p role="status" className="text-sm text-zinc-500">正在读取授权承诺档案…</p>}
    {query.error && <p role="alert" className="text-sm text-red-700">{query.error.message}
      <button type="button" className="ml-3 underline" onClick={refreshArchive}>重新读取档案</button>
    </p>}
    {snapshot && <button type="button" className="text-sm text-zinc-600 underline" onClick={refreshArchive}>刷新承诺档案并重新比对</button>}
    <FixedAnalysisCandidates rows={rows} readSource={readSource} renderCandidateDetails={row => {
      const item = items.get(row.candidate.id);
      return row.current.status === "available" && item ? <CustomerProfileComparison item={item} /> : null;
    }} />
    {snapshot?.canReview && !snapshot.canWrite && <p className="text-sm text-zinc-500">当前账号可以核对本次分析，档案变更需要客户维护权限。</p>}
    <fieldset aria-label="承诺候选处置" disabled={disabled || !snapshot?.canWrite || !snapshot?.canReview || query.isFetching} className="min-w-0">
      <legend className="sr-only">承诺候选处置</legend>
      <CustomerArchiveReview reviewKey={round.reviewKey} groups={groups}
        onDecisionsChange={decisions => setSelection({ key: round.reviewKey, decisions })} />
    </fieldset>
    {historical.length > 0 && <details className="rounded-lg border border-zinc-200 bg-white p-4">
      <summary className="text-sm text-zinc-600">历史与系统行动项（{historical.length}）</summary>
      <ul className="mt-3 space-y-3 text-sm">
        {historical.map(item => <li key={item.id} className="space-y-1 border-t pt-2 [overflow-wrap:anywhere]">
          <p>{item.value.content}</p>
          <p className="text-xs text-zinc-500">{item.confirmation === "system" ? "系统行动项" : "历史承诺采纳来源待核实"} · 到期日 {item.value.dueDate || "未记录"}</p>
          {item.value.owner !== "customer" && item.value.owner !== "us" && <p className="text-xs text-amber-700">原承诺方 {item.value.owner} 需要人工核对。</p>}
        </li>)}
      </ul>
    </details>}
  </>;
}
