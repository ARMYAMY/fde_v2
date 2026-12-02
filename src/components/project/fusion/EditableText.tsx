import { useRef, useState } from "react";
import { useNotify } from "@/components/common/AppNotifications";

export function EditableText({
  value,
  label,
  limit,
  editable,
  compact = false,
  onSave,
  onEditStart,
}: {
  value: string;
  label: string;
  limit: number;
  editable: boolean;
  compact?: boolean;
  onEditStart?: () => void;
  onSave: (value: string, original: string) => Promise<void> | void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const original = useRef("");
  const saving = useRef(false);
  const notify = useNotify();
  const active = draft !== null && editable;
  async function commit() {
    if (saving.current || draft === null || !editable) return;
    if (draft === original.current) {
      setDraft(null);
      return;
    }
    if (Array.from(draft).length > limit) return;
    saving.current = true;
    setBusy(true);
    try {
      await onSave(draft, original.current);
      setDraft(null);
      notify.success("已保存", undefined, {
        dedupeKey: "project-overview-saved",
      });
    } catch (error) {
      notify.error(
        "保存失败",
        error instanceof Error ? error.message : "请重新尝试"
      );
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  const floor = compact ? null : (
    <span
      aria-hidden
      className="invisible pointer-events-none col-start-1 row-start-1 select-none"
    >
      {"字".repeat(150)}
    </span>
  );
  const base =
    "fo-text w-full whitespace-pre-wrap break-words rounded-md text-left text-sm leading-6";
  if (active)
    return (
      <div>
        <textarea
          autoFocus
          aria-label={label}
          disabled={busy}
          value={draft}
          rows={compact ? 2 : 4}
          className={base + " border bg-zinc-50 p-2 focus:outline-red-400"}
          onBlur={() => void commit()}
          onKeyDown={e => {
            if (e.key === "Escape" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              setDraft(null);
            }
          }}
          onChange={e => setDraft(e.target.value)}
        />
        <div
          className={
            "text-right text-xs " +
            (Array.from(draft).length > limit
              ? "text-red-600"
              : "text-zinc-500")
          }
        >
          {Array.from(draft).length}/{limit}
          {busy && " · 正在保存…"}
          {Array.from(draft).length > limit && " · 超出字数，尚未保存"}
        </div>
      </div>
    );
  if (!editable)
    return (
      <div className={base + " grid"}>
        {floor}
        <p className="col-start-1 row-start-1 self-start">{value || "—"}</p>
      </div>
    );
  return (
    <button
      type="button"
      className={base + " grid focus-visible:ring-2"}
      aria-label={"编辑" + label}
      onClick={() => {
        onEditStart?.();
        original.current = value;
        setDraft(value);
      }}
    >
      {floor}
      <span className="fo-editable-value col-start-1 row-start-1 self-start">
        {value || (
          <span className="text-zinc-400">
            点击填写{compact ? "关键事项" : label}
          </span>
        )}
      </span>
    </button>
  );
}
