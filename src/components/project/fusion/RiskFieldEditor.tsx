import { useRef, useState } from "react";
import { RiskDraftMark, RiskTextLimit } from "@/features/project/risk/RiskEditorFeedback";
import { createBusinessId } from "@/lib/businessId";
import {
  riskDescription,
  riskLevel,
  RISK_TEXT_LIMIT,
} from "../../../../contracts/riskEditing";

export function RiskFieldEditor({
  label,
  value,
  version,
  editable,
  levels,
  initiallyEditing,
  save,
  reload,
}: {
  label: string;
  value: string;
  version: number;
  editable: boolean;
  levels?: Record<string, string>;
  initiallyEditing?: boolean;
  save: (value: string, version: number, operationId: string) => Promise<void>;
  reload: () => Promise<{ value: string; version: number }>;
}) {
  const [editing, setEditing] = useState(!!initiallyEditing);
  const [draft, setDraft] = useState(value);
  const [snapshot, setSnapshot] = useState({ value, version });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [compared, setCompared] = useState(false);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const lock = useRef(false);
  const request = useRef<{
    value: string;
    version: number;
    operationId: string;
  } | null>(null);
  async function commit(next = draft) {
    if (lock.current || conflict) return;
    const parsed = (levels ? riskLevel : riskDescription).safeParse(next);
    if (!parsed.success) {
      setError(
        next.trim()
          ? `最多 ${RISK_TEXT_LIMIT} 字，草稿已保留`
          : "风险内容不能为空，草稿已保留"
      );
      return;
    }
    if (!request.current && parsed.data === snapshot.value) {
      setEditing(false);
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      request.current ??= {
        value: parsed.data,
        version: snapshot.version,
        operationId: createBusinessId(),
      };
      setPending(true);
      const input = request.current;
      await save(input.value, input.version, input.operationId);
      request.current = null;
      setPending(false);
      setEditing(false);
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存结果未确认，请重试原提交");
      const code = (e as { data?: { code?: string } }).data?.code;
      if (code === "CONFLICT") setConflict(true);
      if (
        ["CONFLICT", "BAD_REQUEST", "FORBIDDEN", "NOT_FOUND"].includes(
          code ?? ""
        )
      ) {
        request.current = null;
        setPending(false);
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function reconcile() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      setSnapshot(await reload());
      setCompared(true);
      setConflict(false);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "重新核对失败");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const display = levels ? <span className={"fr-pill fr-" + value}>{levels[value]}</span> : value;
  if (!editing)
    return (
      <div className="min-w-0">
        {editable ? (
          <button
            className={levels ? "fr-choice" : "fr-text"}
            aria-label={label}
            onClick={() => {
              setSnapshot({ value, version });
              setDraft(value);
              setEditing(true);
              setSaved(false);
              setCompared(false);
              setError("");
            }}
          >
            {display}
          </button>
        ) : (
          <span className="fr-text">{display}</span>
        )}
        {saved && <span role="status" className="sr-only">已保存</span>}
      </div>
    );
  return (
    <div className="min-w-0 space-y-1">
      {levels ? (
        <select
          className="fr-select"
          aria-label={label}
          value={draft}
          disabled={busy || pending || !editable}
          onChange={e => {
            setDraft(e.target.value);
            void commit(e.target.value);
          }}
        >
          {Object.entries(levels).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </select>
      ) : (
        <textarea
          aria-label={label}
          autoFocus
          rows={2}
          value={draft}
          disabled={busy || pending || !editable}
          className="w-full min-w-0"
          onChange={e => setDraft(e.target.value)}
          onBlur={() => {
            if (!error && !conflict) void commit();
          }}
          onKeyDown={e => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              void commit();
            }
          }}
        />
      )}
      {!levels && <RiskTextLimit value={draft} limit={RISK_TEXT_LIMIT} />}
      {(error || compared) && (
        <p className="break-all text-xs text-slate-500">
          上次核对：{levels ? levels[snapshot.value] : snapshot.value}
        </p>
      )}
      {error && (
        <p role="alert" className="break-all text-xs text-red-600">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          disabled={busy || conflict || !editable}
          onClick={() => void commit()}
        >
          {busy ? "处理中…" : pending ? "重试原提交" : "保存"}
        </button>
        {conflict && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void reconcile()}
          >
            重新核对
          </button>
        )}
        <button
          type="button"
          disabled={busy || pending}
          onClick={() => {
            setEditing(false);
            setConflict(false);
            setError("");
          }}
        >
          取消
        </button>
        {!busy && !pending && draft.trim() !== snapshot.value && <RiskDraftMark />}
      </div>
    </div>
  );
}
