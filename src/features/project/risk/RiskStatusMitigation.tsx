import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { FocusEvent } from "react";
import { useRiskEditorLeave } from "./useRiskTabLeave";
import { RiskDraftMark, RiskTextLimit } from "./RiskEditorFeedback";
import { trpc } from "@/providers/trpc";
import type { RouterOutputs } from "@/providers/trpc";
import { createBusinessId } from "@/lib/businessId";
import { RISK_TEXT_LIMIT } from "../../../../contracts/riskEditing";
import { RISK_STATUS_NOTE_LIMIT } from "../../../../contracts/riskStatus";
import { isRiskStatus, riskClosureError } from "../../../../domain/project/riskStatus";
import type { RiskStatus } from "../../../../domain/project/riskStatus";

type Risk = Pick<RouterOutputs["projectRisk"]["list"][number], "id" | "code" | "status" | "mitigation" | "version">;
const labels: Record<string, string> = { open: "待处理", mitigating: "跟进中", closed: "已关闭" };
type Submission = { riskId: number; expectedVersion: number; operationId: string;
  mitigation: string; includeNote: boolean } &
  ({ kind: "status"; status: RiskStatus } | { kind: "measure"; status: string });

export function RiskStatusMitigation({ projectId, risk, canManage, canEdit, refresh }: {
  projectId: number; risk: Risk; canManage: boolean; canEdit: boolean;
  refresh: () => Promise<unknown>;
}) {
  const utils = trpc.useUtils();
  const options = { trpc: { context: { fusionProjectId: projectId } } };
  const statusMutation = trpc.projectRisk.changeStatus.useMutation(options);
  const update = trpc.projectRisk.update.useMutation(options);
  const [editing, setEditing] = useState<"measure" | "status" | false>(false);
  const [snapshot, setSnapshot] = useState(risk);
  const [status, setStatus] = useState(risk.status);
  const [measure, setMeasure] = useState(risk.mitigation ?? "");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const request = useRef<Submission | null>(null);
  const saving = useRef<Promise<boolean> | null>(null);
  const statusCell = useRef<HTMLDivElement>(null);
  const measureCell = useRef<HTMLDivElement>(null);
  const changingStatus = status !== snapshot.status;
  const limit = changingStatus && measure.trim() !== (snapshot.mitigation ?? "")
    ? RISK_STATUS_NOTE_LIMIT : RISK_TEXT_LIMIT;

  const mouseDown = useRef(false);
  const composing = useRef(false);

  function begin(field: "measure" | "status") {
    composing.current = false;
    setSnapshot(risk); setStatus(risk.status); setMeasure(risk.mitigation ?? "");
    setEditing(field); setError(""); setNotice(""); setConflict(false);
  }
  function finishEditing() {
    if (saving.current) return saving.current;
    if (composing.current || pending || error || conflict || notice || busy) return false;
    return commit();
  }
  useRiskEditorLeave(!!editing, finishEditing);

  function leaveEditor(target: EventTarget | null) {
    if (!editing) return;
    if (!(target instanceof Node) || statusCell.current?.contains(target) || measureCell.current?.contains(target)) return;
    void finishEditing();
  }
  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    // Let the click land before collapsing a row above the next button.
    if (!mouseDown.current) leaveEditor(event.relatedTarget);
  }
  const outsideClick = useEffectEvent((event: MouseEvent) => leaveEditor(event.target));
  useEffect(() => {
    if (!editing) return;
    // Clicking a non-focusable part of the editor can leave focus on the document.
    const down = () => { mouseDown.current = true; };
    const up = () => { mouseDown.current = false; };
    const click = (event: MouseEvent) => outsideClick(event);
    document.addEventListener("mousedown", down, true);
    document.addEventListener("mouseup", up, true);
    document.addEventListener("click", click, true);
    return () => {
      up();
      document.removeEventListener("mousedown", down, true);
      document.removeEventListener("mouseup", up, true);
      document.removeEventListener("click", click, true);
    };
  }, [editing]);

  function commit(nextStatus = status) {
    if (saving.current) return saving.current;
    if (busy || conflict) return false;
    saving.current = save(nextStatus).finally(() => { saving.current = null; });
    return saving.current;
  }
  async function save(nextStatus: string): Promise<boolean> {
    const changing = nextStatus !== snapshot.status;
    const normalized = measure.trim();
    const saved = snapshot.mitigation ?? "";
    const includeNote = normalized !== saved;
    if (!request.current && !changing && (measure === saved || !includeNote)) {
      setEditing(false); return true;
    }
    if (!canEdit || (changing && !canManage)) {
      setError("当前权限不足，草稿已保留"); return false;
    }
    const validStatus = isRiskStatus(nextStatus) ? nextStatus : null;
    if (changing && !validStatus) { setError("风险状态无效，请核对；草稿已保留"); return false; }
    const max = changing && includeNote ? RISK_STATUS_NOTE_LIMIT : RISK_TEXT_LIMIT;
    if (!request.current && normalized.length > max) {
      setError(`本次最多 ${max} 字，完整草稿已保留`); return false;
    }
    const invalid = riskClosureError(nextStatus, normalized);
    if (!request.current && invalid) { setError(invalid + "，草稿已保留"); return false; }
    setBusy(true); setError("");
    try {
      if (!request.current) {
        const base = { riskId: risk.id, expectedVersion: snapshot.version,
          operationId: createBusinessId(), mitigation: normalized, includeNote };
        request.current = changing && validStatus
          ? { ...base, kind: "status", status: validStatus }
          : { ...base, kind: "measure", status: nextStatus };
      }
      setPending(true);
      const input = request.current;
      const result = input.kind === "status"
        ? await statusMutation.mutateAsync({ riskId: input.riskId, expectedVersion: input.expectedVersion,
          operationId: input.operationId, status: input.status, ...(input.includeNote ? { note: input.mitigation } : {}) })
        : await update.mutateAsync({ riskId: input.riskId, expectedVersion: input.expectedVersion,
          operationId: input.operationId, mitigation: input.mitigation });
      // Replaying the exact operation confirms its receipt, never a matching field guess.
      const current = result.risk;
      request.current = null; setPending(false); setSnapshot(current);
      if (input.kind === "measure") setStatus(current.status);
      utils.projectRisk.list.setData({ projectId }, rows => rows?.map(row => row.id === current.id ? current : row));
      const matches = current.status === input.status && (current.mitigation ?? "") === input.mitigation;
      if (!matches) {
        setConflict(true);
        setError("原提交已确认，之后已有其他修改；当前保存值已更新，草稿保留，请重新核对");
      } else { setEditing(false); setNotice("已保存"); }
      await refresh().catch(() => setNotice("原提交已确认，列表刷新失败，请重新读取"));
      return matches;
    } catch (e) {
      const code = (e as { data?: { code?: string } }).data?.code;
      const definite = ["CONFLICT", "BAD_REQUEST", "FORBIDDEN", "NOT_FOUND"].includes(code ?? "");
      if (definite) { request.current = null; setPending(false); }
      setConflict(code === "CONFLICT");
      setError(definite
        ? `${e instanceof Error ? e.message : "保存失败"}；草稿已保留`
        : "保存结果待确认，完整草稿已保留；请核对原提交");
      return false;
    } finally { setBusy(false); }
  }
  async function reconcile() {
    if (saving.current || busy) return;
    setBusy(true);
    try {
      const rows = await utils.projectRisk.list.fetch({ projectId }, { staleTime: 0 });
      const current = rows.find(row => row.id === risk.id);
      if (!current) throw new Error("风险已不存在，草稿已保留");
      if (!changingStatus) setStatus(current.status);
      setSnapshot(current); setConflict(false); setError("");
      setNotice("已读取最新保存值，请比较草稿后显式保存");
    } catch (e) { setError(e instanceof Error ? e.message : "核对失败，草稿已保留"); }
    finally { setBusy(false); }
  }
  return <>
    <div data-field="状态" ref={statusCell} onBlur={handleBlur}>
      {editing && canManage ? <select autoFocus={editing === "status"} className="fr-select" aria-label={"风险状态 " + risk.code}
        value={status} disabled={busy || pending}
        onChange={e => { const next = e.target.value as RiskStatus; setStatus(next); void commit(next); }}>
        {!isRiskStatus(status) && <option value={status} disabled>状态待核对</option>}
        {Object.entries(labels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select> : canManage ? <button className="fr-choice" aria-label={"编辑风险状态 " + risk.code} onClick={() => begin("status")}>
        <span className={"fr-pill fr-" + risk.status}>{labels[risk.status] ?? "状态待核对"}</span>
      </button> : <span className={"fr-pill fr-" + risk.status}>{labels[risk.status] ?? "状态待核对"}</span>}
    </div>
    <div data-field="应对" className="min-w-0 space-y-1" ref={measureCell} onBlur={handleBlur}>
      {editing ? <>
        <textarea autoFocus={editing === "measure"} aria-label={"风险应对 " + risk.code} rows={2} className="w-full min-w-0"
          value={measure} readOnly={busy || pending || !canEdit}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => { composing.current = false; }}
          onChange={e => {
            setMeasure(e.target.value);
            if (!pending && !conflict) setError("");
          }}
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !composing.current && !e.nativeEvent.isComposing && !pending) {
            e.preventDefault(); void commit();
          } }} />
        <RiskTextLimit value={measure} limit={limit} />
        {(error || notice) && <p className="break-all text-xs text-slate-500">
          上次核对：{labels[snapshot.status] ?? "状态待核对"} · {snapshot.mitigation || "未填写"}
        </p>}
        {error && <p role="alert" className="break-all text-xs text-red-600">{error}</p>}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button disabled={busy || conflict || !canEdit} onClick={() => void commit()}>
            {busy ? "处理中…" : pending ? "核对原提交" : "保存应对及状态"}</button>
          {conflict && <button disabled={busy} onClick={() => void reconcile()}>重新核对</button>}
          <button disabled={busy || pending} onClick={() => { setEditing(false); setError(""); setConflict(false); }}>取消</button>
          {!busy && !pending && (changingStatus || measure.trim() !== (snapshot.mitigation ?? "")) && <RiskDraftMark />}
        </div>
      </> : canEdit ? <button className={"fr-text" + (risk.mitigation ? "" : " is-empty")}
        aria-label={"风险应对 " + risk.code} onClick={() => begin("measure")}>{risk.mitigation || "点击填写应对"}</button>
        : <span className="fr-text">{risk.mitigation || "—"}</span>}
      {notice && <small role="status" className={notice === "已保存" ? "sr-only" : undefined}>{notice}</small>}
    </div>
  </>;
}
