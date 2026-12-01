import { useRef, useState } from "react";
import { ManualFields } from "./OrganizerFields";
import { Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useNotify } from "@/components/common/AppNotifications";
import { trpc, type RouterOutputs } from "@/providers/trpc";
import { useAuth } from "@/hooks/useAuth";
import {
  useManualTargets,
  plainTarget,
  targetWarning,
  formatManual,
  manualDetails,
  addsRecord,
  commitManual,
} from "./OrganizerTargets";
import { useProjectLocal } from "./localState";
import { emptyOverview, type ReviewSnapshot } from "./OverviewData";
import {
  candidateKinds,
  contentKeys,
  contentText,
  fieldLabel,
  initialOrganizer,
  manualItem,
  targetLabel,
  targetModule,
  type ManualItem,
  type OrganizerSession,
  type ReviewType,
} from "./OrganizerData";

type Candidate =
  RouterOutputs["projectMemory"]["aiReviewQueue"]["items"][number];
const box = "w-full rounded-md border bg-white px-3 py-2 text-sm";
function Evidence({ id }: { id: number }) {
  const evidence = trpc.projectMemory.aiCandidateEvidence.useQuery(
    { candidateId: id },
    { retry: false }
  );
  return (
    <blockquote className="mt-2 whitespace-pre-wrap border-l-2 pl-3 text-sm">
      {evidence.data?.evidenceQuote ||
        evidence.error?.message ||
        (evidence.isLoading ? "读取中…" : "暂无原文")}
    </blockquote>
  );
}
function keyOf(item: Candidate) {
  return item.candidateType as ReviewType;
}
function ErrorScroll(id: string) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() =>
      document.getElementById("review-" + id)?.scrollIntoView({
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
        block: "center",
      })
    )
  );
}
export function OrganizerReview({
  projectId,
  canEdit,
  canManage,
}: {
  projectId: number;
  canEdit: boolean;
  canManage: boolean;
}) {
  const [session, save] = useProjectLocal(
    projectId,
    "organizer",
    initialOrganizer
  );
  const [overview, saveOverview] = useProjectLocal(
    projectId,
    "overview",
    emptyOverview
  );
  const online = session.mode === "server" && session.runId !== null;
  const { user } = useAuth();
  const targets = useManualTargets(projectId, !online);
  const [reveal, setReveal] = useState<string | null>(null);
  const queue = trpc.projectMemory.aiReviewQueue.useQuery(
    {
      projectId,
      view: "pending",
      scope: "all",
      aiRunId: session.runId ?? undefined,
      limit: 200,
    },
    { enabled: online, retry: false }
  );
  const plan = trpc.projectPlan.list.useQuery(
    { projectId },
    { enabled: online, retry: false }
  );
  const requirements = trpc.requirement.list.useQuery(
    { projectId },
    { enabled: online, retry: false }
  );
  const preview = trpc.projectMemory.previewAiReviewBatch.useMutation();
  const commit = trpc.projectMemory.commitAiReviewBatch.useMutation();
  const reject = trpc.projectMemory.rejectAiCandidate.useMutation();
  const utils = trpc.useUtils();
  const notify = useNotify();
  const [filter, setFilter] = useState("全部");
  const [evidence, setEvidence] = useState<number | null>(null);
  const [draft, setDraft] = useState<{
    id: string;
    online: boolean;
    newItem?: ManualItem;
    payload: Record<string, unknown>;
    note: string;
    accepted: boolean;
    owner: number;
    phase: number;
  } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const canApply = canEdit && (!online || canManage);
  const remote = queue.data?.items ?? [];
  const reqs = requirements.data?.filter(r => r.status === "confirmed") ?? [];
  const rows = online
    ? remote.map(item => {
        const type = keyOf(item);
        const payload = {
          ...item.payloadJson,
          ...session.edits[item.id],
        } as Record<string, unknown>;
        const accepted = !session.skipped.includes(item.id);
        const refs = Array.isArray(payload.requirementCandidateKeys)
          ? payload.requirementCandidateKeys
          : [];
        const ids = Array.isArray(payload.requirementIds)
          ? payload.requirementIds
          : [];
        let warning = "";
        const sameName = (value: unknown) =>
          String(value ?? "").trim() === String(payload.title ?? "").trim();
        const inBatch = remote.some(
          r =>
            r.id !== item.id &&
            r.candidateType === type &&
            !session.skipped.includes(r.id) &&
            sameName(session.edits[r.id]?.title ?? r.payloadJson.title)
        );
        const sameRecord =
          item.operationType === "create" &&
          ((type === "requirement" && reqs.some(r => sameName(r.title))) ||
            (type === "action_item" &&
              [
                ...(plan.data?.unassignedTasks ?? []),
                ...(plan.data?.phases.flatMap(p => p.tasks) ?? []),
              ].some(t => sameName(t.title))));
        if (
          accepted &&
          (type === "requirement" || type === "action_item") &&
          (inBatch || sameRecord)
        )
          warning = "存在同名需求或任务，请改名或取消采用。";
        else if (
          accepted &&
          (item.duplicateOfId ||
            ["conflict", "possible_duplicate"].includes(item.operationType))
        )
          warning = "建议存在冲突或可能重复，请核对后移出本次采用。";
        else if (accepted && !contentText(type, payload))
          warning = "请填写建议内容。";
        else if (
          accepted &&
          type === "action_item" &&
          refs.length + ids.length !== 1
        )
          warning = "任务必须关联一条需求，请在编辑窗口选择。";
        else if (
          accepted &&
          type === "action_item" &&
          ids.some(id => !reqs.some(r => r.id === Number(id)))
        )
          warning = "关联的需求已失效，请选择其他需求。";
        else if (
          accepted &&
          type === "action_item" &&
          refs.some(
            key =>
              !remote.some(
                r =>
                  keyOf(r) === "requirement" &&
                  !session.skipped.includes(r.id) &&
                  (r.payloadJson as Record<string, unknown>).candidateKey ===
                    key
              )
          )
        )
          warning =
            "关联的本批需求尚未采用，请改关联其他需求或取消采用此任务。";
        return {
          id: String(item.id),
          title: contentText(type, payload),
          module: candidateKinds[type][0],
          label: candidateKinds[type][1],
          accepted,
          warning,
          item,
          manual: undefined as ManualItem | undefined,
        };
      })
    : session.manual.map(item => {
        let warning = targetWarning(item, session.manual, targets);
        if (item.accepted && plainTarget(item.target)) {
          const limit = [
            "background",
            "objective",
            "scope",
            "acceptance",
          ].includes(item.target)
            ? 500
            : 200;
          if (!item.content.trim()) warning = "请填写整理内容。";
          else if (Array.from(item.content).length > limit)
            warning = "内容超过" + limit + "字，请精简。";
          else if (
            item.target === "acceptance" &&
            session.manual.filter(i => i.accepted && i.target === "acceptance")
              .length > 1
          )
            warning = "同一批只可采用一项完成标准。";
          else if (
            item.target === "keyItem" &&
            (overview.keyItems.some(
              i =>
                i.text.trim() === item.content.trim() &&
                (item.recordMode !== "edit" || i.id !== item.entityId)
            ) ||
              session.manual.some(
                i =>
                  i.id !== item.id &&
                  i.accepted &&
                  i.target === "keyItem" &&
                  i.content.trim() === item.content.trim()
              ))
          )
            warning = "关键事项内容重复，请核对。";
        }
        return {
          id: item.id,
          title: formatManual(item, targets),
          module: targetModule[item.target],
          label: targetLabel[item.target],
          accepted: item.accepted,
          warning,
          item: undefined as Candidate | undefined,
          manual: item,
        };
      });
  const filterOptions = [
    "全部",
    "项目概览",
    "需求与任务",
    "风险",
    "资料库",
    ...new Set(
      rows
        .map(r => r.module)
        .filter(m => !["项目概览", "需求与任务", "风险", "资料库"].includes(m))
    ),
  ];
  const visible = filterOptions.includes(filter) ? filter : "全部";
  const patch = (set: (old: OrganizerSession) => OrganizerSession) => {
    save(set);
    setError("");
  };
  function toggle(id: string, checked: boolean) {
    if (!canApply || lock.current) return;
    patch(old =>
      online
        ? {
            ...old,
            skipped: checked
              ? old.skipped.filter(n => n !== Number(id))
              : [...new Set([...old.skipped, Number(id)])],
          }
        : {
            ...old,
            manual: old.manual.map(i =>
              i.id === id ? { ...i, accepted: checked } : i
            ),
          }
    );
  }
  const editorRow =
    rows.find(r => r.id === draft?.id) ??
    (draft?.newItem ? { manual: draft.newItem, item: undefined } : undefined);
  async function confirmBatch() {
    if (lock.current || !canApply) return;
    const bad = rows.find(row => row.warning);
    if (bad) {
      setReveal(bad.id);
      ErrorScroll(bad.id);
      return;
    }
    if (!rows.length) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const id = online ? "server-" + session.runId : session.batchId!;
      const accepted = rows.filter(row => row.accepted);
      if (online && (queue.data?.nextCursor || accepted.length > 100))
        throw Error("本批超过服务器单次核对上限，当前页面无法整批提交。");
      if (online || !overview.reviews?.some(h => h.id === id)) {
        let snapshots: ReviewSnapshot["items"] = rows.map(r => ({
          candidateId: r.item?.id,
          label: r.label,
          content: r.title,
          note: r.manual?.note ?? session.notes[r.id] ?? "",
          accepted: r.accepted,
          sourceName: r.manual?.sourceName ?? r.item?.sourceTitle ?? "",
          excerpt: r.manual?.excerpt,
          fields: r.manual ? manualDetails(r.manual, targets) : undefined,
        }));
        const rec: ReviewSnapshot = {
          id,
          time: new Date().toISOString(),
          mode: session.mode,
          sources: session.names,
          uploads: [
            ...(session.uploads ?? []),
            ...(session.archivedUploads ?? []).filter(f =>
              session.sourceIds.includes(f.sourceId)
            ),
          ],
          items: snapshots,
        };
        if (online) {
          const confirmed = new Set<number>();
          const sources = await Promise.all(
            rows.map(r =>
              utils.projectMemory.aiCandidateEvidence.fetch({
                candidateId: r.item!.id,
              })
            )
          );
          snapshots = snapshots.map((r, i) => ({
            ...r,
            sourceName: sources[i].sourceTitle,
            excerpt: sources[i].evidenceQuote,
          }));
          try {
            if (accepted.length) {
              const project = await utils.project.get.fetch(
                { projectId },
                { staleTime: 0 }
              );
              const input = {
                projectId,
                aiRunId: session.runId!,
                expectedMemoryRevision: project.project.memoryRevision,
                items: accepted.map(r => ({
                  candidateId: r.item!.id,
                  expectedVersion: r.item!.version,
                  editedPayload: session.edits[r.id],
                  targetMode:
                    keyOf(r.item!) === "requirement" ||
                    keyOf(r.item!) === "decision"
                      ? ("confirm" as const)
                      : undefined,
                  phaseId: session.phases[r.id] || undefined,
                  ownerUserId: session.owners[r.id] || undefined,
                })),
              };
              await preview.mutateAsync(input);
              await commit.mutateAsync(input);
              for (const row of accepted) confirmed.add(row.item!.id);
            }
            for (const row of rows.filter(r => !r.accepted)) {
              await reject.mutateAsync({
                candidateId: row.item!.id,
                expectedVersion: row.item!.version,
                reason: (session.notes[row.id]?.trim() || "本次不采用").slice(
                  0,
                  1000
                ),
              });
              confirmed.add(row.item!.id);
            }
          } finally {
            // A later rejection can fail after an earlier decision has reached the server.
            // Keep only acknowledged outcomes; the shared pending queue supplies retries.
            if (confirmed.size)
              saveOverview(prev => {
                const previous = prev.reviews?.find(h => h.id === id);
                const retained =
                  previous?.items.filter(item =>
                    item.candidateId === undefined
                      ? item.accepted
                      : !confirmed.has(item.candidateId)
                  ) ?? [];
                const items = [
                  ...retained,
                  ...snapshots.filter(item => confirmed.has(item.candidateId!)),
                ];
                return {
                  ...prev,
                  reviews: [
                    { ...rec, items },
                    ...(prev.reviews ?? []).filter(h => h.id !== id),
                  ],
                };
              });
          }
        } else {
          await commitManual(user?.id ?? 0, projectId, rec, session.manual);
          if (targets.sample)
            await Promise.all([
              utils.project.get.invalidate({ projectId }),
              utils.project.getOverview.invalidate({ projectId }),
              utils.projectPlan.list.invalidate({ projectId }),
              utils.projectRisk.list.invalidate({ projectId }),
              utils.requirement.list.invalidate({ projectId }),
              utils.projectMemory.listSources.invalidate({ projectId }),
              utils.project.list.invalidate(),
            ]);
          notify.success("核对已完成");
          return;
        }
      }
      save({ ...initialOrganizer, step: 3, mode: session.mode, lastId: id });
      notify.success("核对已完成");
    } catch (e) {
      setError(e instanceof Error ? e.message : "未完成核对");
    } finally {
      if (online)
        await Promise.allSettled([
          utils.project.getOverview.invalidate({ projectId }),
          utils.project.get.invalidate({ projectId }),
          utils.projectPlan.list.invalidate({ projectId }),
          utils.requirement.list.invalidate({ projectId }),
          utils.projectRisk.list.invalidate({ projectId }),
          utils.projectMemory.aiReviewQueue.invalidate({ projectId }),
        ]);
      lock.current = false;
      setBusy(false);
    }
  }
  function editRow(row: (typeof rows)[number]) {
    setDraft({
      id: row.id,
      online,
      payload: row.manual
        ? { ...row.manual }
        : { ...row.item!.payloadJson, ...session.edits[row.id] },
      note: row.manual?.note ?? session.notes[row.id] ?? "",
      accepted: row.accepted,
      owner: session.owners[row.id] ?? 0,
      phase: session.phases[row.id] ?? 0,
    });
  }
  function applyEdit() {
    if (!draft || !canApply || busy) return;
    const d = draft;
    patch(old =>
      online
        ? {
            ...old,
            skipped: d.accepted
              ? old.skipped.filter(n => n !== Number(d.id))
              : [...new Set([...old.skipped, Number(d.id)])],
            edits: { ...old.edits, [d.id]: d.payload },
            notes: { ...old.notes, [d.id]: d.note },
            owners: { ...old.owners, [d.id]: d.owner },
            phases: { ...old.phases, [d.id]: d.phase },
          }
        : {
            ...old,
            manual: (d.newItem ? [...old.manual, d.newItem] : old.manual).map(
              item =>
                item.id === d.id
                  ? {
                      ...item,
                      ...(d.payload as Partial<ManualItem>),
                      note: d.note,
                      accepted: d.accepted,
                    }
                  : item
            ),
          }
    );
    setDraft(null);
  }
  return (
    <section className="fo-review space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {filterOptions.map(f => (
            <Button
              key={f}
              size="sm"
              variant={visible === f ? "secondary" : "outline"}
              onClick={() => {
                setFilter(f);
                setReveal(null);
              }}
            >
              {f}
            </Button>
          ))}
        </div>
        {!online && canApply && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const item = manualItem({ name: "人工补充", text: "" });
              if (visible === "需求与任务") item.target = "requirementStage";
              if (visible === "风险") item.target = "riskCollaborators";
              if (visible === "资料库") item.target = "fileStage";
              setDraft({
                id: item.id,
                online: false,
                newItem: item,
                payload: { ...item },
                accepted: true,
                note: "",
                owner: 0,
                phase: 0,
              });
            }}
          >
            <Plus />
            添加整理项
          </Button>
        )}
      </div>
      {online && queue.isLoading && <p>正在读取整理建议…</p>}
      {queue.error && online && <p role="alert">{queue.error.message}</p>}
      {rows
        .filter(
          r =>
            visible === "全部" ||
            visible === r.module ||
            (reveal === r.id && !!r.warning)
        )
        .map(row => (
          <article
            key={row.id}
            id={"review-" + row.id}
            className={
              "flex items-start gap-3 rounded-lg border p-4 " +
              (row.warning ? "border-red-300" : "")
            }
          >
            <input
              type="checkbox"
              checked={row.accepted}
              disabled={busy || !canApply}
              onChange={e => toggle(row.id, e.target.checked)}
              aria-label={"采用" + row.title}
              className="mt-1 accent-red-600"
            />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="text-xs text-zinc-500">
                {row.module} · {row.label} ·{" "}
                {row.manual
                  ? (addsRecord(row.manual.target) ||
                      [
                        "taskRecord",
                        "requirementRecord",
                        "riskRecord",
                        "materialRecord",
                      ].includes(row.manual.target)) &&
                    row.manual.recordMode !== "edit"
                    ? "新增"
                    : "修改"
                  : row.item?.operationType === "create"
                    ? "新增"
                    : "调整"}
              </div>
              <p className="whitespace-pre-wrap break-words text-sm">
                {row.title || "待填写内容"}
              </p>
              {row.manual && (
                <dl className="fo-card-fields">
                  {manualDetails(row.manual, targets).map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {row.warning && (
                <p className="text-sm text-red-600">{row.warning}</p>
              )}
            </div>
            <Button
              disabled={busy || !canApply}
              variant="ghost"
              size="icon"
              aria-label={"编辑" + row.label}
              onClick={() => editRow(row)}
            >
              <Pencil />
            </Button>
          </article>
        ))}
      {online && !queue.isLoading && !rows.length && !queue.error && (
        <p className="text-sm text-zinc-500">当前批次没有待核对建议</p>
      )}
      {!canApply && (
        <p className="text-sm text-zinc-500">
          本批建议由项目负责人或管理员确认。
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => save(prev => ({ ...prev, step: 1 }))}
        >
          返回资料
        </Button>
        <Button
          disabled={busy || !canApply || !rows.length}
          onClick={() => void confirmBatch()}
        >
          {busy ? "确认中…" : "确认采用"}
        </Button>
      </div>
      <Dialog
        open={!!draft}
        onOpenChange={open => {
          if (!open) {
            setDraft(null);
            setEvidence(null);
          }
        }}
      >
        <DialogContent aria-describedby={undefined} className="fo-ai-dialog">
          <DialogHeader>
            <DialogTitle>编辑整理项</DialogTitle>
          </DialogHeader>
          {draft && editorRow && (
            <div className="space-y-3">
              <label className="grid gap-1 text-sm">
                处理方式
                <select
                  className={box}
                  value={draft.accepted ? "yes" : "no"}
                  onChange={e =>
                    setDraft({ ...draft, accepted: e.target.value === "yes" })
                  }
                >
                  <option value="yes">采用</option>
                  <option value="no">不采用</option>
                </select>
              </label>
              {!online && (
                <ManualFields
                  targets={targets}
                  value={draft.payload}
                  onChange={payload => setDraft({ ...draft, payload })}
                />
              )}
              {(online
                ? contentKeys[keyOf(editorRow.item!)]
                : plainTarget(draft.payload.target as ManualItem["target"])
                  ? ["content"]
                  : []
              ).map(k => (
                <label key={k} className="grid gap-1 text-sm">
                  {fieldLabel[k] ?? "内容"}
                  <textarea
                    className={box}
                    aria-label={fieldLabel[k] ?? "内容"}
                    rows={3}
                    value={String(draft.payload[k] ?? "")}
                    onChange={e =>
                      setDraft({
                        ...draft,
                        payload: { ...draft.payload, [k]: e.target.value },
                      })
                    }
                  />
                </label>
              ))}
              {online && editorRow.item?.candidateType === "action_item" && (
                <>
                  <fieldset className="rounded border p-3 text-sm">
                    <legend>关联需求</legend>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {[
                        ...reqs.map(r => ({
                          id: "id:" + r.id,
                          label: r.title,
                        })),
                        ...remote
                          .filter(
                            r =>
                              r.candidateType === "requirement" &&
                              r.payloadJson.candidateKey
                          )
                          .map(r => ({
                            id: "key:" + r.payloadJson.candidateKey,
                            label:
                              "本批 · " +
                              String(
                                session.edits[r.id]?.title ??
                                  r.payloadJson.title
                              ),
                          })),
                      ].map(choice => {
                        const selected = choice.id.startsWith("id:")
                          ? Array.isArray(draft.payload.requirementIds) &&
                            draft.payload.requirementIds
                              .map(String)
                              .includes(choice.id.slice(3))
                          : Array.isArray(
                              draft.payload.requirementCandidateKeys
                            ) &&
                            draft.payload.requirementCandidateKeys.includes(
                              choice.id.slice(4)
                            );
                        return (
                          <label key={choice.id} className="flex gap-2">
                            <input
                              type="radio"
                              name="organizer-requirement"
                              checked={selected}
                              className="accent-red-600"
                              onChange={() =>
                                setDraft({
                                  ...draft,
                                  payload: {
                                    ...draft.payload,
                                    requirementIds: choice.id.startsWith("id:")
                                      ? [Number(choice.id.slice(3))]
                                      : [],
                                    requirementCandidateKeys:
                                      choice.id.startsWith("key:")
                                        ? [choice.id.slice(4)]
                                        : [],
                                  },
                                })
                              }
                            />
                            {choice.label}
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                  <label className="grid gap-1 text-sm">
                    任务阶段
                    <select
                      className={box}
                      value={draft.phase}
                      onChange={e =>
                        setDraft({ ...draft, phase: Number(e.target.value) })
                      }
                    >
                      <option value={0}>使用建议中的阶段</option>
                      {plan.data?.phases.map(p => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              {online &&
                (editorRow.item?.candidateType === "action_item" ||
                  editorRow.item?.candidateType === "risk") && (
                  <label className="grid gap-1 text-sm">
                    负责人
                    <select
                      className={box}
                      value={draft.owner}
                      onChange={e =>
                        setDraft({ ...draft, owner: Number(e.target.value) })
                      }
                    >
                      <option value={0}>使用默认负责人</option>
                      {plan.data?.members.map(m => (
                        <option key={m.userId} value={m.userId}>
                          {m.displayName || m.username}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              <label className="grid gap-1 text-sm">
                说明（仅历史记录可见）
                <textarea
                  className={box}
                  rows={2}
                  value={draft.note}
                  onChange={e => setDraft({ ...draft, note: e.target.value })}
                />
              </label>
              <details
                className="rounded border bg-zinc-50 p-3 text-sm"
                onToggle={e => {
                  if (online)
                    setEvidence(e.currentTarget.open ? Number(draft.id) : null);
                }}
              >
                <summary className="cursor-pointer">来源资料</summary>
                <p className="mt-2">
                  {editorRow.manual?.sourceName ?? editorRow.item?.sourceTitle}
                </p>
                {editorRow.manual ? (
                  <p className="whitespace-pre-wrap">
                    {editorRow.manual.excerpt}
                  </p>
                ) : (
                  evidence === Number(draft.id) && (
                    <Evidence id={Number(draft.id)} />
                  )
                )}
              </details>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDraft(null)}>
              取消
            </Button>
            <Button onClick={applyEdit}>保存</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
