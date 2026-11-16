import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { CONFIRMATION_REPLY_MODE_LABELS, type ConfirmationItem, type ConfirmationReplyMode } from "@contracts/quoteConfirmation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type Props = {
  items: ConfirmationItem[];
  onChange: (items: ConfirmationItem[]) => void;
  disabled?: boolean;
};

const fieldClass =
  "w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[13px] leading-6 text-zinc-800 outline-none transition-colors placeholder:text-zinc-400 focus:border-red-600 focus:ring-2 focus:ring-red-600/10 disabled:bg-zinc-50 disabled:text-zinc-500";

function newItem(index: number): ConfirmationItem {
  return {
    id: `ci-manual-${Date.now().toString(36)}-${index}`,
    ruleKey: `manual-${index}`,
    topic: "补充事项",
    question: "请填写需要客户确认的问题",
    assumption: "",
    replyMode: "yes_no_note",
    source: "manual",
  };
}

export function ConfirmationItemsEditor({ items, onChange, disabled }: Props) {
  const [expanded, setExpanded] = useState<string | null>(null);

  const patch = (id: string, changes: Partial<ConfirmationItem>) => {
    onChange(items.map(item => (item.id === id ? { ...item, ...changes } : item)));
  };
  const move = (index: number, delta: number) => {
    const next = [...items];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };
  const remove = (id: string) => onChange(items.filter(item => item.id !== id));

  return (
    <div className="space-y-3">
      {items.map((item, index) => {
        const open = expanded === item.id;
        return (
          <article
            key={item.id}
            className="rounded-xl border border-zinc-200 bg-white p-3 shadow-[0_1px_2px_rgba(24,24,27,0.03)] sm:p-4"
          >
            <div className="flex items-start gap-3">
              <span className="mt-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-zinc-100 text-[11px] font-semibold tabular-nums text-zinc-500">
                {String(index + 1).padStart(2, "0")}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-700">{item.topic}</span>
                  <span className="text-[11px] text-zinc-400">{CONFIRMATION_REPLY_MODE_LABELS[item.replyMode]}</span>
                  {item.source === "manual" && <span className="text-[11px] text-zinc-400">人工新增</span>}
                </div>
                <p className={cn("mt-1.5 text-[13px] leading-6 text-zinc-800", !open && "line-clamp-3")}>{item.question}</p>
                {item.assumption && !open && (
                  <p className="mt-1 line-clamp-2 text-[12px] leading-5 text-zinc-500">我方默认假设：{item.assumption}</p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  aria-label="上移"
                  disabled={disabled || index === 0}
                  onClick={() => move(index, -1)}
                  className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-30"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="下移"
                  disabled={disabled || index === items.length - 1}
                  onClick={() => move(index, 1)}
                  className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-30"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="删除"
                  disabled={disabled}
                  onClick={() => remove(item.id)}
                  className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-red-50 hover:text-red-700 disabled:opacity-30"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
                <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => setExpanded(open ? null : item.id)}>
                  {open ? "收起" : "编辑"}
                </Button>
              </div>
            </div>

            {open && (
              <div className="mt-3 space-y-2.5 border-t border-zinc-100 pt-3">
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium tracking-[0.08em] text-zinc-500">主题</span>
                  <Input
                    value={item.topic}
                    maxLength={40}
                    disabled={disabled}
                    onChange={event => patch(item.id, { topic: event.target.value })}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium tracking-[0.08em] text-zinc-500">客户化问题</span>
                  <Textarea
                    value={item.question}
                    rows={3}
                    maxLength={500}
                    disabled={disabled}
                    onChange={event => patch(item.id, { question: event.target.value })}
                    className={fieldClass}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium tracking-[0.08em] text-zinc-500">我方默认假设</span>
                  <Textarea
                    value={item.assumption}
                    rows={2}
                    maxLength={500}
                    placeholder="留空表示暂未给出默认口径"
                    disabled={disabled}
                    onChange={event => patch(item.id, { assumption: event.target.value })}
                    className={fieldClass}
                  />
                </label>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium tracking-[0.08em] text-zinc-500">客户回复形式</span>
                    <select
                      value={item.replyMode}
                      disabled={disabled}
                      onChange={event => patch(item.id, { replyMode: event.target.value as ConfirmationReplyMode })}
                      className={fieldClass}
                    >
                      <option value="yes_no_note">同意 / 修改（补充说明）</option>
                      <option value="fill_blank">客户填写</option>
                    </select>
                  </label>
                  {item.replyMode === "fill_blank" && (
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium tracking-[0.08em] text-zinc-500">填写提示</span>
                      <Input
                        value={item.placeholder ?? ""}
                        maxLength={120}
                        placeholder="例：文档 200 份，约 3000 页"
                        disabled={disabled}
                        onChange={event => patch(item.id, { placeholder: event.target.value })}
                      />
                    </label>
                  )}
                </div>
              </div>
            )}
          </article>
        );
      })}

      <Button
        type="button"
        variant="outline"
        disabled={disabled}
        onClick={() => {
          const item = newItem(items.length);
          onChange([...items, item]);
          setExpanded(item.id);
        }}
        className="w-full border-dashed"
      >
        <Plus />
        添加确认事项
      </Button>
    </div>
  );
}
