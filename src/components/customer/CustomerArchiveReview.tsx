import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  archiveDecisionOptions,
  previewCustomerArchive,
  setArchiveDecision,
} from "../../../domain/customer/archivePreview";
import type {
  ArchiveDecision,
  ArchiveDecisions,
  ArchiveEvidenceAddition,
  ArchiveReviewCandidate,
  ArchiveReviewGroup,
  ArchiveReviewValue,
} from "../../../domain/customer/archivePreview";

const decisionLabels = {
  replace: "覆盖",
  append: "追加",
  merge: "合并",
  attach_evidence: "补充证据",
  defer: "暂缓",
} satisfies Record<ArchiveDecision, string>;

const decisionsInOrder = ["replace", "append", "merge", "attach_evidence", "defer"] as const;
const valueClass = "whitespace-pre-wrap [overflow-wrap:anywhere]";

function ArchiveValue({ value, empty = "无内容" }: { value: ArchiveReviewValue; empty?: string }) {
  if (!value?.length) return <span className="text-muted-foreground">{empty}</span>;
  if (typeof value === "string") return <span className={valueClass}>{value}</span>;
  return (
    <ul className="list-disc space-y-1 ps-5">
      {value.map((entry, index) => <li key={index} className={valueClass}>{entry}</li>)}
    </ul>
  );
}

function EvidenceAddition({ evidence }: { evidence: ArchiveEvidenceAddition }) {
  return (
    <dl className="space-y-2 text-sm">
      <div>
        <dt className="text-xs text-muted-foreground">新增来源</dt>
        <dd className={valueClass}>{evidence.source}</dd>
      </div>
      {evidence.proposal && <div>
        <dt className="text-xs text-muted-foreground">拟补充分配建议</dt>
        <dd className={valueClass}>{evidence.proposal}</dd>
      </div>}
    </dl>
  );
}

function CandidateDecision({
  candidate,
  decision,
  onChange,
}: {
  candidate: ArchiveReviewCandidate;
  decision: ArchiveDecision | undefined;
  onChange: (decision: ArchiveDecision | undefined) => void;
}) {
  const id = useId();
  const options = archiveDecisionOptions(candidate);
  return (
    <li className="grid min-w-0 gap-2 border-t py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
      <div className="min-w-0 space-y-1">
        <p id={`${id}-field`} className={`text-sm font-medium ${valueClass}`}>{candidate.label}</p>
        <div className="text-sm text-muted-foreground"><ArchiveValue value={candidate.incoming} /></div>
        {candidate.kind === "evidence" && <EvidenceAddition evidence={candidate.evidence} />}
        {candidate.notice && <p className="text-xs text-muted-foreground">{candidate.notice}</p>}
      </div>
      <div className="grid justify-items-start gap-1">
        <label id={`${id}-label`} htmlFor={id} className="text-xs text-muted-foreground">处理方式</label>
        <select
          id={id}
          aria-labelledby={`${id}-field ${id}-label`}
          value={decision ?? ""}
          onChange={(event) => onChange(options.find((option) => option === event.currentTarget.value))}
          className="min-h-12 max-w-full rounded-md border border-input bg-background px-2 text-base focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:min-h-9 sm:text-sm"
        >
          <option value="">未选择</option>
          {options.map((option) => <option key={option} value={option}>{decisionLabels[option]}</option>)}
        </select>
      </div>
    </li>
  );
}

function ArchiveReviewRound({ groups, onDecisionsChange }: {
  groups: readonly ArchiveReviewGroup[];
  onDecisionsChange?: (decisions: ArchiveDecisions) => void;
}) {
  const [decisions, setDecisions] = useState<ArchiveDecisions>(() => new Map());
  const [previousGroups, setPreviousGroups] = useState(groups);
  const [previewOpen, setPreviewOpen] = useState(false);
  const notifiedDecisions = useRef<ArchiveDecisions | null>(null);
  const previewId = useId();
  const { changes, deferred } = previewCustomerArchive(groups, decisions);
  const evidenceCount = changes.filter(change => change.evidence).length;

  if (groups !== previousGroups) {
    setPreviousGroups(groups);
    const allowed = new Map<string, readonly ArchiveDecision[]>();
    for (const group of groups) {
      for (const candidate of group.candidates) allowed.set(candidate.id, archiveDecisionOptions(candidate));
    }
    const next = new Map(decisions);
    for (const [id, decision] of decisions) {
      if (!allowed.get(id)?.includes(decision)) next.delete(id);
    }
    if (next.size !== decisions.size) setDecisions(next);
  }

  useEffect(() => {
    if (onDecisionsChange && notifiedDecisions.current !== decisions) {
      notifiedDecisions.current = decisions;
      onDecisionsChange(decisions);
    }
  }, [decisions, onDecisionsChange]);

  if (groups.length === 0) return null;

  return (
    <section className="min-w-0 space-y-4 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">处理候选</h3>
          <p role="status" className="mt-1 text-xs text-muted-foreground">
            {changes.length - evidenceCount} 项拟变更{evidenceCount > 0 && ` · ${evidenceCount} 项证据补充`} · {deferred.length} 项暂缓
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-12 sm:min-h-8"
          aria-expanded={previewOpen}
          aria-controls={previewId}
          onClick={() => setPreviewOpen(!previewOpen)}
        >
          {previewOpen ? "退出预览" : "预览档案变更"}
        </Button>
      </div>

      <section id={previewId} aria-label="累计档案预览" hidden={!previewOpen}>
        {previewOpen && (
          <div className="space-y-3 rounded-md border bg-muted/40 p-3">
            <h4 className="text-sm font-semibold">累计档案预览</h4>
            <p className="text-xs text-muted-foreground">当前选择仅用于预览。</p>
            {changes.length === 0 ? <p className="text-sm">暂无拟变更</p> : (
              <ul className="space-y-3">
                {changes.map(({ fieldKey, label, before, after, evidence, previewOnly }) => (
                  <li key={fieldKey} className="min-w-0 border-t pt-3">
                    <h5 className={`mb-2 text-sm font-medium ${valueClass}`}>{label}</h5>
                    {previewOnly && <p className="text-xs text-amber-700">仅供预览，当前不支持保存此变更。</p>}
                    <dl className="grid gap-2 text-sm sm:grid-cols-2">
                      <div className="min-w-0 space-y-1">
                        <dt className="text-xs text-muted-foreground">{evidence ? "正式承诺" : "档案原值"}</dt>
                        <dd><ArchiveValue value={before} empty="无旧值" /></dd>
                      </div>
                      <div className="min-w-0 space-y-1">
                        <dt className="text-xs text-muted-foreground">{evidence ? "预览后承诺" : "拟更新为"}</dt>
                        <dd><ArchiveValue value={after} /></dd>
                      </div>
                    </dl>
                    {evidence && <div className="mt-2"><EvidenceAddition evidence={evidence} /></div>}
                  </li>
                ))}
              </ul>
            )}
            {deferred.length > 0 && (
              <div className="space-y-2 border-t pt-3">
                <h5 className="text-sm font-medium">暂缓项</h5>
                <ul className="space-y-2 text-sm">
                  {deferred.map((candidate) => (
                    <li key={candidate.id} className="min-w-0">
                      <p className={`font-medium ${valueClass}`}>{candidate.label}</p>
                      <ArchiveValue value={candidate.incoming} />
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>

      {groups.map(({ id, label, candidates }) => (
        <fieldset key={id} className="min-w-0">
          <legend className={`text-sm font-semibold ${valueClass}`}>{label}</legend>
          <div className="flex flex-wrap gap-2 py-2">
            {decisionsInOrder.map((decision) => {
              const eligibleCount = candidates.filter((candidate) => archiveDecisionOptions(candidate).includes(decision)).length;
              if (!eligibleCount) return null;
              const label = eligibleCount === candidates.length
                ? `全部${decisionLabels[decision]}`
                : `${decisionLabels[decision]}（${eligibleCount} 项）`;
              return (
                <Button
                  key={decision}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-12 sm:min-h-8"
                  onClick={() => setDecisions((previous) => setArchiveDecision(previous, candidates, decision))}
                >
                  {label}
                </Button>
              );
            })}
          </div>
          <ul>
            {candidates.map((candidate) => (
              <CandidateDecision
                key={candidate.id}
                candidate={candidate}
                decision={decisions.get(candidate.id)}
                onChange={(decision) => setDecisions((previous) => setArchiveDecision(previous, [candidate], decision))}
              />
            ))}
          </ul>
        </fieldset>
      ))}
    </section>
  );
}

export default function CustomerArchiveReview({
  reviewKey,
  groups,
  onDecisionsChange,
}: {
  /** Identifies the customer, visit, analysis, and archive snapshot shown by this review. */
  reviewKey: string;
  groups: readonly ArchiveReviewGroup[];
  onDecisionsChange?: (decisions: ArchiveDecisions) => void;
}) {
  return <ArchiveReviewRound key={reviewKey} groups={groups} onDecisionsChange={onDecisionsChange} />;
}
