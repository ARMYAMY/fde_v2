import { useEffect, useRef, useState } from "react";
import { trpc, type RouterOutputs } from "@/providers/trpc";
import { useNotify } from "@/components/common/AppNotifications";
import { Button } from "@/components/ui/button";
import { RiskDraftMark } from "@/features/project/risk/RiskEditorFeedback";
import "./RiskPeople.css";

type People = RouterOutputs["projectRisk"]["people"];
type Roster = People["risks"][number];
type Draft = { ownerUserId: number | null; collaboratorIds: number[]; expectedVersion: number };
const samePeople = (roster: Roster, draft: Draft) => roster.ownerUserId === draft.ownerUserId &&
  [...roster.collaborators.map(p => p.userId)].sort((a, b) => a - b).join(",") ===
  [...draft.collaboratorIds].sort((a, b) => a - b).join(",");

export function RiskPeople({ projectId, riskId, code, roster, eligible, canManage,
  hasLegacySelection, refresh }: {
  projectId: number; riskId: number; code: string; roster?: Roster;
  eligible: People["eligible"]; canManage: boolean; hasLegacySelection: boolean;
  refresh: () => Promise<void>;
}) {
  const utils = trpc.useUtils();
  const notify = useNotify();
  const mutation = trpc.projectRisk.assignPeople.useMutation({ trpc: { context: { fusionProjectId: projectId } } });
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    // Capture before the target handles the click. Leave focus and the action to that target.
    function dismissOutside(event: Event) {
      const target = event.target;
      if (target instanceof Node && !trigger.current?.contains(target) && !panel.current?.contains(target)) {
        setOpen(false);
      }
    }
    document.addEventListener("click", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    return () => {
      document.removeEventListener("click", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
    };
  }, [open]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState("");
  const [review, setReview] = useState<Roster | null>(null);
  const [needsCheck, setNeedsCheck] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const confirmReadback = useRef(true);
  const names = new Map(eligible.map(p => [p.userId, p.displayName || p.username]));
  for (const person of roster?.collaborators ?? []) names.set(person.userId, person.displayName || person.username);
  if (roster?.ownerUserId) names.set(roster.ownerUserId, roster.displayName || roster.username || "原项目成员");
  const name = (id: number | null) => id === null ? "待指定" : names.get(id) || "原项目成员";
  const summary = (people: Roster) => `主负责人：${name(people.ownerUserId)}；协作人：${people.collaborators.map(p => name(p.userId)).join("、") || "无"}`;
  const complete = async () => {
    setDraft(null); setReview(null); setNeedsCheck(false); setMessage(""); setOpen(false);
    notify.success("风险人员已保存");
    try { await refresh(); } catch { notify.error("人员已保存，列表刷新失败，请刷新页面核对"); }
  };
  async function check(submitted: Draft, failure = "") {
    try {
      // Recovery must reach the server even while the normal 30-second cache is fresh.
      const fresh = await utils.projectRisk.people.fetch({ projectId }, { staleTime: 0, retry: false });
      const actual = fresh.risks.find(risk => risk.riskId === riskId);
      if (!actual) throw Error("风险不可用或已无权访问");
      if (confirmReadback.current && actual.version > submitted.expectedVersion && samePeople(actual, submitted)) {
        await complete();
      } else {
        setReview(actual); setNeedsCheck(false);
        setMessage(`${failure ? failure + "。" : ""}选择已保留，请核对服务端人员，再确认重试。`);
      }
    } catch {
      setNeedsCheck(true);
      setMessage("未能核对保存结果，选择已保留。请重新核对后再提交。");
    }
  }
  function changeSelection(next: Draft) {
    const unchanged = roster && roster.version === next.expectedVersion && samePeople(roster, next);
    setDraft(unchanged && !review && !needsCheck && !message ? null : next);
  }
  async function save(selection: Draft) {
    if (!canManage || !roster || lock.current || review || needsCheck) return;
    lock.current = true; setBusy(true);
    const submitted = { ...selection, collaboratorIds: [...selection.collaboratorIds] };
    setDraft(submitted);
    try {
      await mutation.mutateAsync({ riskId, ...submitted });
      await complete();
    } catch (error) {
      const code = (error as { data?: { code?: string } } | null)?.data?.code;
      confirmReadback.current = !["FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND", "BAD_REQUEST"].includes(code ?? "");
      await check(submitted, error instanceof Error ? error.message : "保存失败");
    } finally { lock.current = false; setBusy(false); }
  }
  const selected = draft ?? (roster ? { ownerUserId: roster.ownerUserId,
    collaboratorIds: roster.collaborators.map(p => p.userId), expectedVersion: roster.version } : null);
  const choices = new Set([...eligible.map(p => p.userId), ...(selected?.collaboratorIds ?? [])]);
  const active = new Set(eligible.map(p => p.userId));
  return <div data-field="成员" className="risk-people">
    <button ref={trigger} className="fr-members" disabled={!roster || !canManage}
      aria-label={"编辑风险成员 " + code} aria-expanded={open}
      aria-description={draft && !busy ? "人员选择尚未保存" : undefined}
      onClick={() => setOpen(value => !value)}>
      <span>{roster ? name(roster.ownerUserId) : "人员读取中…"}<small>主负责人</small>
        {draft && !busy && <RiskDraftMark />}
      </span>
      {!!roster?.collaborators.length && <span>{roster.collaborators.map(p => name(p.userId)).join("、")}<small>协作</small></span>}
    </button>
    {open && selected && <div ref={panel} role="group" aria-label="选择风险成员" className="fr-popover risk-people-editor">
      {hasLegacySelection && <p>此浏览器有旧协作名单，尚未同步。请按实际分工重新选择并保存。</p>}
      <label>主负责人<select className="fr-select" aria-label={"风险主负责人 " + code}
        value={selected.ownerUserId ?? ""} disabled={busy}
        onChange={event => {
          const id = event.target.value ? Number(event.target.value) : null;
          changeSelection({ ...selected, ownerUserId: id, collaboratorIds: selected.collaboratorIds.filter(p => p !== id) });
        }}>
        <option value="">待指定</option>
        {selected.ownerUserId !== null && !active.has(selected.ownerUserId) &&
          <option value={selected.ownerUserId}>{name(selected.ownerUserId)}（历史人员）</option>}
        {eligible.map(p => <option key={p.userId} value={p.userId}>{name(p.userId)}</option>)}
      </select></label>
      <span>协作人</span>
      {[...choices].filter(id => id !== selected.ownerUserId).map(id => <label key={id} className="risk-person-choice">
        <input type="checkbox" aria-label={"风险协作人 " + name(id)} disabled={busy || (!active.has(id) && !selected.collaboratorIds.includes(id))}
          checked={selected.collaboratorIds.includes(id)} onChange={event => changeSelection({ ...selected,
            collaboratorIds: event.target.checked ? [...selected.collaboratorIds, id] : selected.collaboratorIds.filter(p => p !== id) })} />
        {name(id)}{!active.has(id) && "（已失效，可移除）"}
      </label>)}
      {message && <p role="alert">{message}</p>}
      {review && <><p>服务端当前：{summary(review)}</p><Button size="sm" variant="outline" disabled={busy}
        onClick={() => { setDraft({ ...selected, expectedVersion: review.version }); setReview(null); setMessage("已核对最新版本，待保存选择仍保留。"); }}>
        已核对，保留选择重试</Button></>}
      {needsCheck && <Button size="sm" variant="outline" disabled={busy} onClick={async () => {
        if (lock.current) return;
        lock.current = true; setBusy(true);
        try { await check(selected); } finally { lock.current = false; setBusy(false); }
      }}>重新核对</Button>}
      <div className="risk-people-actions"><Button size="sm" disabled={busy || !!review || needsCheck} onClick={() => void save(selected)}>
        {busy ? "保存核对中…" : "保存人员"}</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => {
        setDraft(null); setReview(null); setNeedsCheck(false); setMessage(""); setOpen(false);
      }}>取消选择</Button></div>
    </div>}
  </div>;
}
