import { useState } from "react";
import { AlertCircle, ArrowRight, CalendarClock, Check, ChevronDown, Clock, Loader2, Mail, PartyPopper, TrendingDown, X } from "lucide-react";
import { QUOTE_STATUS_TRANSITIONS, type QuoteStatus } from "@contracts/quote";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDateTime } from "@/lib/quote";
import { cn } from "@/lib/utils";

type StatusEvent = { id: number; createdAt: string | Date | null; actorName?: string | null; actorUsername?: string | null; note?: string | null };

export type QuoteApprovalGate = {
  requiresApproval: boolean;
  costUnknown: boolean;
  belowMarginFloor: boolean;
  reasons: Array<"discount" | "low_margin" | "below_redline" | "cost_unknown">;
  approved: boolean;
  approvedBy: number | null;
  canExport: boolean;
};

type Props = {
  quoteId: number;
  status: QuoteStatus;
  approvalGate: QuoteApprovalGate | null;
  isAdmin: boolean;
  canEdit: boolean;
  isPending: boolean;
  error?: string;
  updatedAt: string | Date | null;
  lastEventAt?: string | Date | null;
  events: StatusEvent[];
  onChange: (input: { status: QuoteStatus; note?: string }) => void;
};

const MAIN_FLOW: QuoteStatus[] = ["draft", "sent", "accepted", "archived"];
const STAGE_LABEL: Record<QuoteStatus, string> = { draft: "草稿", sent: "已发客户", accepted: "已成交", rejected: "未成交", expired: "已过期", archived: "已归档", pending_approval: "待审批" };
const STAGE_ICON: Record<QuoteStatus, typeof Mail> = { draft: Clock, sent: Mail, accepted: PartyPopper, archived: Check, rejected: TrendingDown, expired: CalendarClock, pending_approval: Clock };
const NEXT_HINT: Partial<Record<QuoteStatus, string>> = {
  pending_approval: "提交后由管理员核对本修订，批准后才能发送或导出",
  sent: "发出后点这里，客户跟进就有时间线可查",
  accepted: "客户确认成交时点这里",
  rejected: "客户不做了，点这里并留下原因",
  expired: "有效期过了没下文，点这里",
  archived: "不再需要这份报价",
  draft: "还要改，退回草稿",
};

function daysSince(date: string | Date): number {
  const ms = Date.now() - new Date(date).getTime();
  return Math.max(0, Math.floor(ms / 86_400_000));
}

function staleness(status: QuoteStatus, last: string | Date | null): { days: number; message: string } | null {
  if (!last || status === "accepted" || status === "archived") return null;
  const days = daysSince(last);
  if (status === "sent" && days >= 7) return { days, message: `已发客户 ${days} 天没动静，跟一下？` };
  if (status === "draft" && days >= 14) return { days, message: `草稿放了 ${days} 天，还没发出去` };
  if (status === "rejected" && days >= 7) return { days, message: `丢单 ${days} 天未归档` };
  if (status === "expired" && days >= 7) return { days, message: `已过期 ${days} 天，可以归档了` };
  return null;
}

/** 主行动只展示当前可做的一步，审批只进入有风险报价的主线。 */
export function QuoteStatusTracker({ status, approvalGate, isAdmin, canEdit, isPending, error, updatedAt, lastEventAt, events, onChange }: Props) {
  const [note, setNote] = useState("");
  const [expanded, setExpanded] = useState(false);
  const needsApproval = Boolean(approvalGate?.requiresApproval && !approvalGate.approved);
  const costUnknown = approvalGate?.costUnknown === true;
  const nexts = (QUOTE_STATUS_TRANSITIONS[status] ?? []).filter(next => {
    if (costUnknown) return next === "draft" || next === "pending_approval";
    if (next === "pending_approval") return needsApproval;
    if (next === "sent") {
      if (!approvalGate) return false;
      return status === "pending_approval" ? isAdmin : !needsApproval;
    }
    return true;
  });
  const primary = status === "pending_approval"
    ? nexts.find(next => next === "sent")
    : nexts[0];
  const alternatives = nexts.filter(next => next !== primary);
  const approvalFlow = approvalGate?.requiresApproval || status === "pending_approval";
  const stages: QuoteStatus[] = approvalFlow ? ["draft", "pending_approval", "sent", "accepted", "archived"] : MAIN_FLOW;
  const flow = stages.map(stage => {
    const index = stages.indexOf(stage);
    const currentIndex = stages.indexOf(status);
    const state = status === "rejected" || status === "expired" ? "branch" : currentIndex > index ? "done" : currentIndex === index ? "current" : "todo";
    return { stage, state };
  });
  const stale = staleness(status, lastEventAt ?? updatedAt);
  const Icon = STAGE_ICON[status];
  const approving = status === "pending_approval" && primary === "sent";
  const primaryLabel = primary === "pending_approval" ? "下一步：提交审批" : approving ? "管理员批准并发送" : primary ? `下一步：${STAGE_LABEL[primary]}` : "";
  const primaryHint = approving ? "批准只对当前修订有效；填写的审批说明会一起保存，重新修订后需重新审批。" : primary ? NEXT_HINT[primary] : undefined;
  const activeNote = approving ? "审批说明（可选）" : status === "sent" ? "客户怎么反馈的？比如：正在走流程、压价 5%" : status === "rejected" ? "为什么没成？比如：预算砍了、选了别家" : "备注（可选）";
  const riskReasons = [
    approvalGate?.reasons.includes("below_redline") ? "真实毛利已跌破红线（红线一票否决）" : "",
    approvalGate?.reasons.includes("discount") ? "折扣超过审批阈值" : "",
    approvalGate?.belowMarginFloor || approvalGate?.reasons.includes("low_margin") ? "预计毛利低于红线" : "",
  ].filter(Boolean).join("、");
  const gateHint = costUnknown
    ? "成本待补全：内部成本尚不完整，只能保留草稿或提交待审批，管理员也不能批准或导出。请先在新价目表补全成本，再创建新修订。"
    : !approvalGate
      ? "审批信息暂不可用，请刷新后核对，再发送或导出。"
      : status === "pending_approval"
        ? `${riskReasons ? `${riskReasons}。` : ""}${isAdmin && canEdit ? "请管理员核对后批准当前修订。" : "等待管理员审批，负责人暂不能批准或对外导出。"}`
        : needsApproval
          ? `${riskReasons || "当前修订需要审批"}，请先提交审批，再由管理员批准发送；批准前不能对外导出。`
          : approvalGate.approved
            ? "当前修订已获批准，可以发送或导出；重新修订后审批失效。"
            : null;

  function submit(next: QuoteStatus) {
    if (!canEdit || isPending || !nexts.includes(next)) return;
    onChange({ status: next, note: note.trim() || undefined });
  }

  return (
    <section aria-label="报价进展" className="overflow-hidden rounded-2xl border border-zinc-200/80 bg-white shadow-[0_1px_2px_rgba(24,24,27,0.04)] print:hidden">
      <div className="flex flex-col gap-4 px-5 py-4 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-sm font-medium text-zinc-900">
            <span className="flex size-6 items-center justify-center rounded-md bg-red-50 text-red-600"><Icon className="size-3.5" /></span>
            当前：{STAGE_LABEL[status]}
            <span className="text-xs font-normal text-zinc-500">· 更新于 {updatedAt ? formatDateTime(updatedAt) : "—"}</span>
          </p>
          <ol aria-label="报价状态步骤" className="mt-3 flex flex-wrap items-center gap-x-1 gap-y-2 text-xs">
            {flow.map(({ stage, state }, index) => (
              <li key={stage} className="flex items-center gap-1">
                {index > 0 && <span aria-hidden className={cn("mx-1 h-px w-4", state === "todo" ? "bg-zinc-200" : "bg-zinc-300")} />}
                <span className={cn(
                  "flex items-center gap-1.5 rounded-full px-2.5 py-1",
                  state === "current" && "bg-red-600 font-medium text-white",
                  state === "done" && "bg-emerald-50 text-emerald-700",
                  state === "todo" && "text-zinc-400",
                  state === "branch" && "bg-zinc-100 text-zinc-500",
                )}>
                  {state === "done" ? <Check className="size-3" /> : null}
                  {STAGE_LABEL[stage]}
                </span>
              </li>
            ))}
            {(status === "rejected" || status === "expired") && (
              <li className="flex items-center gap-1">
                <span aria-hidden className="mx-1 h-px w-4 bg-zinc-300" />
                <span className={cn("flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium", status === "rejected" ? "bg-rose-50 text-rose-600" : "bg-amber-50 text-amber-700")}><TrendingDown className="size-3" />{STAGE_LABEL[status]}</span>
              </li>
            )}
          </ol>
        </div>
        {canEdit && (primary || alternatives.length > 0) && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {primary && (
              <Button size="sm" className="h-9 rounded-lg px-4" disabled={isPending} onClick={() => submit(primary)}>
                {isPending ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-4" />}
                {primaryLabel}
              </Button>
            )}
            {alternatives.length > 0 && (
              <Button variant="outline" size="sm" className="h-9" disabled={isPending} onClick={() => setExpanded(value => !value)} aria-expanded={expanded}>
                其他结果<ChevronDown className={cn("size-3.5 transition-transform", expanded && "rotate-180")} />
              </Button>
            )}
          </div>
        )}
      </div>

      {(stale || gateHint || (canEdit && (primary || expanded))) && (
        <div className={cn("space-y-3 border-t px-5 py-4 sm:px-6", stale || (gateHint && !approvalGate?.approved) ? "border-amber-100 bg-amber-50/50" : "border-zinc-100 bg-zinc-50/50")}>
          {gateHint && <p role="status" className="text-xs leading-6 text-amber-900">{gateHint}</p>}
          {stale && (
            <p role="status" className="flex items-center gap-2 text-xs font-medium text-amber-800">
              <AlertCircle className="size-3.5" />
              {stale.message}
              <span className="font-normal text-amber-700">不用现在处理也行，这里会一直提醒。</span>
            </p>
          )}
          {canEdit && (primary || (expanded && alternatives.length > 0)) && (
            <>
              <p className="text-xs leading-5 text-zinc-500">
                {primaryHint ?? "记录一下最新情况"}{note.trim() ? " · 备注会随进展一起保存" : ""}
              </p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input aria-label={activeNote} value={note} disabled={isPending} onChange={event => setNote(event.target.value)} placeholder={activeNote} maxLength={500} className="h-9 flex-1 rounded-lg bg-white" />
                <Button variant="outline" size="sm" className="h-9 shrink-0" disabled={isPending || !note.trim()} onClick={() => setNote("")}>
                  <X className="size-3.5" />清空备注
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {canEdit && expanded && alternatives.length > 0 && (
        <div className="space-y-2 border-t border-zinc-100 bg-white px-5 py-4 sm:px-6">
          {alternatives.map(next => (
            <button key={next} type="button" disabled={isPending} onClick={() => submit(next)} className="flex w-full items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-4 py-3 text-left transition-colors hover:border-zinc-300 hover:bg-zinc-50 disabled:opacity-50">
              <span>
                <span className="block text-sm font-medium text-zinc-800">{STAGE_LABEL[next]}</span>
                <span className="mt-0.5 block text-xs text-zinc-500">{NEXT_HINT[next] ?? "更新报价状态"}</span>
              </span>
              <ArrowRight className="size-4 shrink-0 text-zinc-400" />
            </button>
          ))}
        </div>
      )}

      {events.length > 0 && (
        <details className="border-t border-zinc-100">
          <summary className="cursor-pointer px-5 py-3 text-xs text-zinc-500 hover:text-zinc-800 sm:px-6">进展时间线 · {events.length} 条</summary>
          <ol className="space-y-0 border-t border-zinc-100 py-2">
            {events.map(event => (
              <li key={event.id} className="flex gap-3 px-5 py-2 sm:px-6">
                <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-zinc-300" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-zinc-600">{event.note ?? "状态更新"}
                    <span className="ml-2 text-zinc-400">{event.actorName || event.actorUsername || "系统"}</span>
                  </p>
                  <p className="mt-0.5 text-[11px] text-zinc-500">{event.createdAt ? formatDateTime(event.createdAt) : "—"}</p>
                </div>
              </li>
            ))}
          </ol>
        </details>
      )}

      {error && <p role="alert" className="border-t border-red-100 px-5 py-3 text-sm text-red-600 sm:px-6">{error}</p>}
    </section>
  );
}
